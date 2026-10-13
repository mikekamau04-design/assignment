'use strict';

/**
 * Location-based advertisements (Sections 29-31, business rules 14-16).
 *
 * Two placements:
 *   SPLASH   shown while the customer app opens: configurable duration, optionally dismissible
 *   IN_APP   shown in a screen slot: HOME, FEED or CATEGORY. There is deliberately no
 *            slot in checkout, payment or any rider screen, so ads never interrupt them.
 *
 * Targeting is NATIONWIDE or a list of COUNTIES. The county is worked out from the
 * customer's location for this request only; it is never stored with ad events,
 * which are anonymous (event, county, time).
 *
 * An ad is served only while it is ACTIVE and now() is between its start and end,
 * so expired ads stop displaying automatically, with no job to run.
 *
 * Status:  DRAFT -> ACTIVE <-> INACTIVE -> ARCHIVED (final). Every admin change is audited.
 */

const db = require('../config/database');
const settings = require('./settings.service');
const audit = require('./audit.service');
const location = require('./location.service');
const uploads = require('./upload.service');
const { storeFiles, discardFiles } = require('./fileStore.service');
const AppError = require('../utils/AppError');
const { publicUrl } = require('../utils/media');

// -----------------------------------------------------------------------------
// Views
// -----------------------------------------------------------------------------

function stateOf(ad, now = new Date()) {
  if (ad.status !== 'ACTIVE') return ad.status; // DRAFT, INACTIVE, ARCHIVED
  if (new Date(ad.ends_at) <= now) return 'EXPIRED';
  if (new Date(ad.starts_at) > now) return 'SCHEDULED';
  return 'LIVE';
}

function adminView(ad, counties = [], subCounties = []) {
  return {
    id: ad.id,
    title: ad.title,
    description: ad.description,
    imageUrl: publicUrl(ad.image_key),
    placement: ad.placement,
    inAppSlot: ad.in_app_slot,
    targeting: ad.targeting,
    counties: counties.map((c) => ({ id: c.id, name: c.name })),
    subCounties: subCounties.map((c) => ({ id: c.id, name: c.name, county: { id: c.county_id, name: c.county_name } })),
    action: { type: ad.action_type, value: ad.action_value },
    startsAt: ad.starts_at,
    endsAt: ad.ends_at,
    displaySeconds: ad.display_seconds,
    isDismissible: ad.is_dismissible,
    priority: ad.priority,
    status: ad.status,
    state: stateOf(ad),
    stats: ad.impressions !== undefined ? { impressions: ad.impressions, clicks: ad.clicks } : undefined,
    createdAt: ad.created_at,
    updatedAt: ad.updated_at,
    activatedAt: ad.activated_at,
    archivedAt: ad.archived_at,
  };
}

/** What gets recorded in the audit log as the previous / new value. */
function auditSnapshot(ad, { countyIds, subCountyIds }) {
  return {
    title: ad.title,
    description: ad.description,
    imageKey: ad.image_key,
    placement: ad.placement,
    inAppSlot: ad.in_app_slot,
    targeting: ad.targeting,
    countyIds: [...countyIds].sort((a, b) => a - b),
    subCountyIds: [...subCountyIds].sort((a, b) => a - b),
    actionType: ad.action_type,
    actionValue: ad.action_value,
    startsAt: new Date(ad.starts_at).toISOString(),
    endsAt: new Date(ad.ends_at).toISOString(),
    displaySeconds: ad.display_seconds,
    isDismissible: ad.is_dismissible,
    priority: ad.priority,
    status: ad.status,
  };
}

async function countiesOf(q, adId) {
  const { rows } = await q.query(
    `SELECT c.id, c.name FROM advertisement_counties ac JOIN counties c ON c.id = ac.county_id
      WHERE ac.advertisement_id = $1 ORDER BY c.name`,
    [adId],
  );
  return rows;
}

async function subCountiesOf(q, adId) {
  const { rows } = await q.query(
    `SELECT sc.id, sc.name, c.id AS county_id, c.name AS county_name
       FROM advertisement_sub_counties a JOIN sub_counties sc ON sc.id = a.sub_county_id JOIN counties c ON c.id = sc.county_id
      WHERE a.advertisement_id = $1 ORDER BY c.name, sc.name`,
    [adId],
  );
  return rows;
}

/** The ad's target area: counties and sub-counties (ids). */
async function areaOf(q, adId) {
  return {
    countyIds: (await countiesOf(q, adId)).map((x) => x.id),
    subCountyIds: (await subCountiesOf(q, adId)).map((x) => x.id),
  };
}

async function viewOf(q, ad) {
  return adminView(ad, await countiesOf(q, ad.id), await subCountiesOf(q, ad.id));
}

async function load(q, adId, { forUpdate = false } = {}) {
  const { rows } = await q.query(`SELECT * FROM advertisements WHERE id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`, [adId]);
  if (!rows.length) throw new AppError('NOT_FOUND', 'Advertisement not found.');
  return rows[0];
}

// -----------------------------------------------------------------------------
// Validation of a complete advertisement (after merging an edit)
// -----------------------------------------------------------------------------

async function validateAd(q, ad, { countyIds, subCountyIds }) {
  if (new Date(ad.ends_at) <= new Date(ad.starts_at)) {
    throw new AppError('VALIDATION_ERROR', 'The end date must be after the start date.');
  }
  if (ad.placement === 'IN_APP' && !ad.in_app_slot) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Choose where in the app the advertisement appears (HOME, FEED or CATEGORY).',
    );
  }
  if (ad.placement === 'SPLASH') {
    const max = Number(await settings.get('ads.splash_max_seconds', q));
    if (ad.display_seconds > max) {
      throw new AppError('VALIDATION_ERROR', `A splash advertisement can be shown for at most ${max} seconds.`);
    }
  }
  if (ad.targeting === 'COUNTY' && !countyIds.length) {
    throw new AppError('VALIDATION_ERROR', 'Choose at least one county, or make the advertisement nationwide.');
  }
  if (ad.targeting === 'NATIONWIDE' && (countyIds.length || subCountyIds.length)) {
    throw new AppError('VALIDATION_ERROR', 'A nationwide advertisement cannot also list counties or sub-counties.');
  }
  if (ad.targeting === 'COUNTY' && subCountyIds.length) {
    throw new AppError('VALIDATION_ERROR', 'Choose counties or sub-counties, not both.');
  }
  if (ad.targeting === 'SUB_COUNTY') {
    if (!subCountyIds.length) {
      throw new AppError('VALIDATION_ERROR', 'Choose at least one sub-county, or target counties instead.');
    }
    if (countyIds.length) throw new AppError('VALIDATION_ERROR', 'Choose counties or sub-counties, not both.');
    const { rows } = await q.query(
      `SELECT count(*)::int AS n FROM sub_counties sc JOIN counties c ON c.id = sc.county_id
        WHERE sc.id = ANY($1::int[]) AND sc.is_active AND c.is_active`,
      [subCountyIds],
    );
    if (rows[0].n !== subCountyIds.length) {
      throw new AppError('INVALID_LOCATION', 'One of the selected sub-counties is not valid.');
    }
  }
  if (countyIds.length) {
    const { rows } = await q.query(
      'SELECT count(*)::int AS n FROM counties WHERE id = ANY($1::smallint[]) AND is_active',
      [countyIds],
    );
    if (rows[0].n !== countyIds.length)
      throw new AppError('INVALID_LOCATION', 'One of the selected counties is not valid.');
  }
  await validateAction(q, ad.action_type, ad.action_value);
}

const ACTION_CHECKS = {
  SHOP: [`SELECT 1 FROM shops WHERE id::text = $1 AND deleted_at IS NULL`, 'shop'],
  PRODUCT: [`SELECT 1 FROM products WHERE id::text = $1 AND deleted_at IS NULL`, 'product'],
  CATEGORY: [`SELECT 1 FROM categories WHERE id::text = $1 AND is_active`, 'category'],
};

async function validateAction(q, type, value) {
  if (type === 'NONE') return;
  if (type === 'URL') {
    let url;
    try {
      url = new URL(value);
    } catch {
      url = null;
    }
    if (!url || url.protocol !== 'https:' || /[\s<>"]/.test(value)) {
      throw new AppError('VALIDATION_ERROR', 'Links must be full https:// addresses.');
    }
    return;
  }
  const [sql, label] = ACTION_CHECKS[type];
  const { rows } = await q.query(sql, [String(value)]);
  if (!rows.length) throw new AppError('VALIDATION_ERROR', `The ${label} this advertisement links to does not exist.`);
}

// -----------------------------------------------------------------------------
// Admin: create, edit, status changes (audited)
// -----------------------------------------------------------------------------

const presetFor = (placement) => (placement === 'SPLASH' ? 'adSplash' : 'adBanner');

async function storeImage(file, placement, ctx, userId) {
  if (!file) return null;
  const prepared = await uploads.prepare(file, { kind: 'image', preset: presetFor(placement), ctx, userId });
  const [stored] = await storeFiles([{ visibility: 'public', folder: 'advertisements', file: prepared }]);
  return stored;
}

async function setArea(c, adId, { countyIds, subCountyIds }) {
  await c.query('DELETE FROM advertisement_sub_counties WHERE advertisement_id = $1', [adId]);
  if (subCountyIds.length) {
    await c.query(
      `INSERT INTO advertisement_sub_counties (advertisement_id, sub_county_id) SELECT $1, unnest($2::int[])`,
      [adId, subCountyIds],
    );
  }
  await c.query('DELETE FROM advertisement_counties WHERE advertisement_id = $1', [adId]);
  if (countyIds.length) {
    await c.query(
      `INSERT INTO advertisement_counties (advertisement_id, county_id) SELECT $1, unnest($2::smallint[])`,
      [adId, countyIds],
    );
  }
}

/** Fills the fields a placement implies (splash time, no slot for splash, etc.). */
async function normalise(q, ad) {
  if (ad.placement === 'SPLASH') {
    ad.in_app_slot = null;
    if (ad.display_seconds === null || ad.display_seconds === undefined) {
      ad.display_seconds = Number(await settings.get('ads.splash_default_seconds', q));
    }
  } else {
    ad.display_seconds = null;
  }
  if (ad.action_type === 'NONE') ad.action_value = null;
  return ad;
}

async function create(auth, body, file, ctx) {
  if (!file) throw new AppError('FILE_REQUIRED', 'Upload the advertisement image in the "image" field.');
  const area = { countyIds: [...new Set(body.countyIds ?? [])], subCountyIds: [...new Set(body.subCountyIds ?? [])] };
  const draft = await normalise(db, {
    title: body.title,
    description: body.description ?? null,
    placement: body.placement,
    in_app_slot: body.inAppSlot ?? null,
    targeting: body.targeting,
    action_type: body.actionType ?? 'NONE',
    action_value: body.actionValue ?? null,
    starts_at: body.startsAt,
    ends_at: body.endsAt,
    display_seconds: body.displaySeconds ?? null,
    is_dismissible: body.isDismissible ?? true,
    priority: body.priority ?? 0,
    status: 'DRAFT',
  });
  await validateAd(db, draft, area);

  const stored = await storeImage(file, draft.placement, ctx, auth.userId);
  try {
    return await db.withTransaction(async (c) => {
      const { rows } = await c.query(
        `INSERT INTO advertisements (title, description, image_key, action_type, action_value, placement, in_app_slot,
                                     targeting, starts_at, ends_at, display_seconds, is_dismissible, priority, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
        [
          draft.title,
          draft.description,
          stored.key,
          draft.action_type,
          draft.action_value,
          draft.placement,
          draft.in_app_slot,
          draft.targeting,
          draft.starts_at,
          draft.ends_at,
          draft.display_seconds,
          draft.is_dismissible,
          draft.priority,
          auth.userId,
        ],
      );
      const ad = rows[0];
      await setArea(c, ad.id, area);
      await audit.record(c, {
        actor: await audit.actorFromAuth(c, auth),
        action: 'ADVERTISEMENT_CREATED',
        targetType: 'ADVERTISEMENT',
        targetId: ad.id,
        targetLabel: ad.title,
        next: auditSnapshot(ad, area),
        ctx,
      });
      return viewOf(c, ad);
    });
  } catch (err) {
    await discardFiles([stored]);
    throw err;
  }
}

const EDITABLE = {
  title: 'title',
  description: 'description',
  placement: 'placement',
  inAppSlot: 'in_app_slot',
  targeting: 'targeting',
  actionType: 'action_type',
  actionValue: 'action_value',
  startsAt: 'starts_at',
  endsAt: 'ends_at',
  displaySeconds: 'display_seconds',
  isDismissible: 'is_dismissible',
  priority: 'priority',
};

async function update(adId, auth, body, file, ctx) {
  let stored = null;
  let oldKey = null;
  try {
    const result = await db.withTransaction(async (c) => {
      const current = await load(c, adId, { forUpdate: true });
      if (current.status === 'ARCHIVED')
        throw new AppError('INVALID_STATE', 'An archived advertisement cannot be edited.');
      const currentArea = await areaOf(c, adId);

      const next = { ...current };
      for (const [field, column] of Object.entries(EDITABLE)) {
        if (body[field] !== undefined) next[column] = body[field];
      }
      // Changing to NONE clears the value; changing the type needs a new value.
      if (body.actionType && body.actionType !== 'NONE' && body.actionValue === undefined) {
        throw new AppError('VALIDATION_ERROR', 'Give the link or target for the new action.');
      }
      if (body.placement === 'SPLASH' && current.placement !== 'SPLASH' && body.displaySeconds === undefined) {
        next.display_seconds = null; // takes the default
      }
      // Switching targeting clears the lists that no longer apply, unless new ones are sent.
      if (body.targeting && body.targeting !== 'COUNTY' && body.countyIds === undefined) body.countyIds = [];
      if (body.targeting && body.targeting !== 'SUB_COUNTY' && body.subCountyIds === undefined) body.subCountyIds = [];
      const area = {
        countyIds: body.countyIds !== undefined ? [...new Set(body.countyIds)] : currentArea.countyIds,
        subCountyIds: body.subCountyIds !== undefined ? [...new Set(body.subCountyIds)] : currentArea.subCountyIds,
      };
      await normalise(c, next);
      await validateAd(c, next, area);

      if (file) {
        stored = await storeImage(file, next.placement, ctx, auth.userId);
        oldKey = current.image_key;
        next.image_key = stored.key;
      }
      const { rows } = await c.query(
        `UPDATE advertisements SET title = $2, description = $3, image_key = $4, action_type = $5, action_value = $6,
                placement = $7, in_app_slot = $8, targeting = $9, starts_at = $10, ends_at = $11, display_seconds = $12,
                is_dismissible = $13, priority = $14, updated_by = $15
          WHERE id = $1 RETURNING *`,
        [
          adId,
          next.title,
          next.description,
          next.image_key,
          next.action_type,
          next.action_value,
          next.placement,
          next.in_app_slot,
          next.targeting,
          next.starts_at,
          next.ends_at,
          next.display_seconds,
          next.is_dismissible,
          next.priority,
          auth.userId,
        ],
      );
      await setArea(c, adId, area);
      const before = auditSnapshot(current, currentArea);
      const after = auditSnapshot(rows[0], area);
      const changed = Object.keys(after).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
      if (!changed.length) return viewOf(c, rows[0]);
      await audit.record(c, {
        actor: await audit.actorFromAuth(c, auth),
        action: 'ADVERTISEMENT_UPDATED',
        targetType: 'ADVERTISEMENT',
        targetId: adId,
        targetLabel: rows[0].title,
        previous: Object.fromEntries(changed.map((k) => [k, before[k]])),
        next: Object.fromEntries(changed.map((k) => [k, after[k]])),
        reason: body.reason ?? null,
        ctx,
      });
      return viewOf(c, rows[0]);
    });
    if (oldKey) await discardFiles([{ visibility: 'public', key: oldKey }]);
    return result;
  } catch (err) {
    if (stored) await discardFiles([stored]);
    throw err;
  }
}

const TRANSITIONS = {
  activate: {
    from: ['DRAFT', 'INACTIVE'],
    to: 'ACTIVE',
    action: 'ADVERTISEMENT_ACTIVATED',
    set: 'activated_at = now()',
  },
  deactivate: { from: ['ACTIVE'], to: 'INACTIVE', action: 'ADVERTISEMENT_DEACTIVATED', set: '' },
  archive: {
    from: ['DRAFT', 'ACTIVE', 'INACTIVE'],
    to: 'ARCHIVED',
    action: 'ADVERTISEMENT_ARCHIVED',
    set: 'archived_at = now()',
  },
};

async function changeStatus(adId, action, auth, { reason }, ctx) {
  const t = TRANSITIONS[action];
  return db.withTransaction(async (c) => {
    const ad = await load(c, adId, { forUpdate: true });
    if (!t.from.includes(ad.status)) {
      throw new AppError('INVALID_STATE', `A ${ad.status} advertisement cannot be ${t.to.toLowerCase()}.`);
    }
    if (action === 'activate' && new Date(ad.ends_at) <= new Date()) {
      throw new AppError('INVALID_STATE', 'This advertisement has already ended. Change its end date first.');
    }
    const { rows } = await c.query(
      `UPDATE advertisements SET status = $2, updated_by = $3 ${t.set ? `, ${t.set}` : ''} WHERE id = $1 RETURNING *`,
      [adId, t.to, auth.userId],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: t.action,
      targetType: 'ADVERTISEMENT',
      targetId: adId,
      targetLabel: ad.title,
      previous: { status: ad.status },
      next: { status: t.to },
      reason: reason ?? null,
      ctx,
    });
    return viewOf(c, rows[0]);
  });
}

/** Only a draft that was never shown can be deleted; anything else is archived (history kept). */
async function remove(adId, auth, { reason }, ctx) {
  const key = await db.withTransaction(async (c) => {
    const ad = await load(c, adId, { forUpdate: true });
    const { rows } = await c.query('SELECT 1 FROM advertisement_events WHERE advertisement_id = $1 LIMIT 1', [adId]);
    if (ad.status !== 'DRAFT' || ad.activated_at || rows.length) {
      throw new AppError('INVALID_STATE', 'Only a draft that was never shown can be deleted. Archive it instead.');
    }
    const area = await areaOf(c, adId);
    await c.query('DELETE FROM advertisements WHERE id = $1', [adId]);
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'ADVERTISEMENT_DELETED',
      targetType: 'ADVERTISEMENT',
      targetId: adId,
      targetLabel: ad.title,
      previous: auditSnapshot(ad, area),
      reason: reason ?? null,
      ctx,
    });
    return ad.image_key;
  });
  await discardFiles([{ visibility: 'public', key }]);
}

// -----------------------------------------------------------------------------
// Admin: lists and statistics
// -----------------------------------------------------------------------------

const STATE_SQL = {
  LIVE: `a.status = 'ACTIVE' AND a.starts_at <= now() AND a.ends_at > now()`,
  SCHEDULED: `a.status = 'ACTIVE' AND a.starts_at > now()`,
  EXPIRED: `a.status = 'ACTIVE' AND a.ends_at <= now()`,
};

async function list({ status, state, placement, countyId, q, page, limit }) {
  const { rows } = await db.query(
    `SELECT a.*,
            (SELECT count(*) FROM advertisement_events e WHERE e.advertisement_id = a.id AND e.event = 'IMPRESSION')::int AS impressions,
            (SELECT count(*) FROM advertisement_events e WHERE e.advertisement_id = a.id AND e.event = 'CLICK')::int AS clicks,
            count(*) OVER () AS total
       FROM advertisements a
      WHERE ($1::ad_status IS NULL OR a.status = $1)
        AND ($2::ad_placement IS NULL OR a.placement = $2)
        AND ($3::smallint IS NULL OR a.targeting = 'NATIONWIDE'
             OR EXISTS (SELECT 1 FROM advertisement_counties ac WHERE ac.advertisement_id = a.id AND ac.county_id = $3)
             OR EXISTS (SELECT 1 FROM advertisement_sub_counties asc2 JOIN sub_counties sc ON sc.id = asc2.sub_county_id
                         WHERE asc2.advertisement_id = a.id AND sc.county_id = $3))
        AND ($4::text IS NULL OR a.title ILIKE '%' || $4 || '%')
        ${state ? `AND ${STATE_SQL[state]}` : ''}
      ORDER BY a.created_at DESC LIMIT $5 OFFSET $6`,
    [status ?? null, placement ?? null, countyId ?? null, q ?? null, limit, (page - 1) * limit],
  );
  const items = [];
  for (const ad of rows) items.push(await viewOf(db, ad));
  return { items, meta: { page, limit, total: rows[0] ? Number(rows[0].total) : 0 } };
}

async function get(adId) {
  const ad = await load(db, adId);
  return viewOf(db, ad);
}

/** Basic statistics (Section 31): totals, click-through rate, by county and by day. */
async function stats(adId, { from, to }) {
  const ad = await load(db, adId);
  const range = [adId, from ?? null, to ?? null];
  const where = `advertisement_id = $1 AND ($2::timestamptz IS NULL OR created_at >= $2) AND ($3::timestamptz IS NULL OR created_at < $3)`;
  const { rows: totals } = await db.query(
    `SELECT event::text, count(*)::int AS n FROM advertisement_events WHERE ${where} GROUP BY event`,
    range,
  );
  const t = Object.fromEntries(totals.map((r) => [r.event, r.n]));
  const impressions = t.IMPRESSION || 0;
  const clicks = t.CLICK || 0;
  const { rows: byCounty } = await db.query(
    `SELECT e.county_id, c.name,
            count(*) FILTER (WHERE event = 'IMPRESSION')::int AS impressions,
            count(*) FILTER (WHERE event = 'CLICK')::int AS clicks
       FROM advertisement_events e LEFT JOIN counties c ON c.id = e.county_id
      WHERE ${where.replace(/created_at/g, 'e.created_at')}
      GROUP BY e.county_id, c.name ORDER BY impressions DESC LIMIT 47`,
    range,
  );
  const { rows: byDay } = await db.query(
    `SELECT to_char(created_at AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD') AS day,
            count(*) FILTER (WHERE event = 'IMPRESSION')::int AS impressions,
            count(*) FILTER (WHERE event = 'CLICK')::int AS clicks,
            count(*) FILTER (WHERE event = 'DISMISS')::int AS dismissals
       FROM advertisement_events WHERE ${where}
      GROUP BY day ORDER BY day`,
    range,
  );
  return {
    advertisementId: adId,
    title: ad.title,
    state: stateOf(ad),
    // Aggregated counts of anonymous events; no individual users are tracked.
    totals: {
      impressions,
      clicks,
      dismissals: t.DISMISS || 0,
      clickThroughRate: impressions ? Math.round((clicks / impressions) * 10_000) / 100 : null,
    },
    byCounty: byCounty.map((r) => ({
      countyId: r.county_id,
      county: r.name ?? 'Unknown',
      impressions: r.impressions,
      clicks: r.clicks,
    })),
    byDay,
  };
}

// -----------------------------------------------------------------------------
// Serving (customer app)
// -----------------------------------------------------------------------------

/**
 * The county used for targeting, from (in order): the device location sent with
 * this request, a saved address, a county the customer picked, or their profile.
 * The location is used for this lookup only and is not stored.
 */
async function areaFor({ lat, lng, addressId, countyId, subCountyId }, auth) {
  if (lat !== undefined && lng !== undefined) {
    const r = await location.resolve(lat, lng);
    if (!r.inServiceArea || !r.county) return { countyId: null, subCountyId: null };
    return { countyId: r.county.id, subCountyId: r.subCounty ? r.subCounty.id : null };
  }
  const customerId = auth && auth.app === 'CUSTOMER' ? auth.userId : null;
  if (addressId && customerId) {
    const { rows } = await db.query(
      'SELECT county_id, sub_county_id FROM addresses WHERE id = $1 AND customer_id = $2 AND deleted_at IS NULL',
      [addressId, customerId],
    );
    if (rows.length) return { countyId: rows[0].county_id, subCountyId: rows[0].sub_county_id };
  }
  if (subCountyId) {
    const { rows } = await db.query('SELECT county_id FROM sub_counties WHERE id = $1', [subCountyId]);
    if (rows.length) return { countyId: rows[0].county_id, subCountyId };
  }
  if (countyId) return { countyId, subCountyId: null };
  if (customerId) {
    const { rows } = await db.query('SELECT county_id, sub_county_id FROM customers WHERE user_id = $1', [customerId]);
    if (rows.length && rows[0].county_id) return { countyId: rows[0].county_id, subCountyId: rows[0].sub_county_id };
  }
  return { countyId: null, subCountyId: null };
}

async function resolveAction(ad) {
  const none = { type: 'NONE' };
  switch (ad.action_type) {
    case 'URL':
      return { type: 'URL', url: ad.action_value };
    case 'SHOP': {
      const { rows } = await db.query(
        `SELECT s.id, s.slug FROM shops s JOIN vendors v ON v.user_id = s.vendor_id AND v.account_status = 'ACTIVE' AND s.approval_status = 'APPROVED'
          WHERE s.id::text = $1 AND s.deleted_at IS NULL`,
        [ad.action_value],
      );
      return rows.length ? { type: 'SHOP', shopId: rows[0].id, shopSlug: rows[0].slug } : none;
    }
    case 'PRODUCT': {
      const { rows } = await db.query(
        `SELECT id FROM products WHERE id::text = $1 AND status = 'ACTIVE' AND deleted_at IS NULL`,
        [ad.action_value],
      );
      return rows.length ? { type: 'PRODUCT', productId: rows[0].id } : none;
    }
    case 'CATEGORY': {
      const { rows } = await db.query('SELECT id, slug FROM categories WHERE id::text = $1 AND is_active', [
        ad.action_value,
      ]);
      return rows.length ? { type: 'CATEGORY', categoryId: rows[0].id, categorySlug: rows[0].slug } : none;
    }
    default:
      return none;
  }
}

/**
 * Ads to show now. County ads for the customer's county come before nationwide
 * ones of the same priority; ties rotate randomly so equal ads share the space.
 */
async function serve({ placement, slot, ...where }, auth) {
  const { countyId, subCountyId } = await areaFor(where, auth);
  const max = placement === 'SPLASH' ? 1 : Number(await settings.get('ads.in_app_max_results'));
  const { rows } = await db.query(
    `SELECT a.* FROM advertisements a
      WHERE a.status = 'ACTIVE' AND a.placement = $1 AND a.starts_at <= now() AND a.ends_at > now()
        AND ($2::ad_slot IS NULL OR a.in_app_slot = $2)
        AND (a.targeting = 'NATIONWIDE'
             OR ($3::smallint IS NOT NULL AND a.targeting = 'COUNTY' AND EXISTS (
                   SELECT 1 FROM advertisement_counties ac WHERE ac.advertisement_id = a.id AND ac.county_id = $3))
             OR ($5::int IS NOT NULL AND a.targeting = 'SUB_COUNTY' AND EXISTS (
                   SELECT 1 FROM advertisement_sub_counties asc2
                    WHERE asc2.advertisement_id = a.id AND asc2.sub_county_id = $5)))
      -- The most local first: sub-county, then county, then nationwide.
      ORDER BY a.priority DESC,
               CASE a.targeting WHEN 'SUB_COUNTY' THEN 2 WHEN 'COUNTY' THEN 1 ELSE 0 END DESC,
               random()
      LIMIT $4`,
    [placement, placement === 'IN_APP' ? slot : null, countyId, max, subCountyId],
  );
  const items = [];
  for (const ad of rows) {
    items.push({
      id: ad.id,
      title: ad.title,
      description: ad.description,
      imageUrl: publicUrl(ad.image_key),
      placement: ad.placement,
      slot: ad.in_app_slot,
      displaySeconds: ad.display_seconds,
      isDismissible: ad.is_dismissible,
      action: await resolveAction(ad),
      endsAt: ad.ends_at,
    });
  }
  return { countyId, subCountyId, items };
}

/** Anonymous impression / click / dismissal. Only for ads that can currently be shown. */
async function recordEvent(adId, { event, countyId, subCountyId }, app) {
  const { rows } = await db.query(
    `INSERT INTO advertisement_events (advertisement_id, event, county_id, app, sub_county_id)
     SELECT a.id, $2, c.id, $4, sc.id
       FROM advertisements a LEFT JOIN counties c ON c.id = $3 LEFT JOIN sub_counties sc ON sc.id = $5
      WHERE a.id = $1 AND a.status = 'ACTIVE' AND a.starts_at <= now()
        AND a.ends_at > now() - interval '1 hour'   -- events queued offline just before the end still count
     RETURNING id`,
    [adId, event, countyId ?? null, app, subCountyId ?? null],
  );
  if (!rows.length) throw new AppError('NOT_FOUND', 'Advertisement not found.');
}

module.exports = {
  create,
  update,
  changeStatus,
  remove,
  list,
  get,
  stats,
  serve,
  recordEvent,
  areaFor,
  stateOf,
};
