'use strict';

/**
 * Vendors: registration (with ID documents) and managing their own shop.
 *
 * Registration creates the account in PENDING_APPROVAL: the vendor can sign in,
 * see their status and prepare the shop (hours, theme, logo), but the shop is
 * invisible to customers and cannot open until an admin approves it.
 */

const db = require('../config/database');
const users = require('../models/user.model');
const vendors = require('../models/vendor.model');
const locations = require('../models/location.model');
const tokens = require('./token.service');
const verification = require('./verification.service');
const locationService = require('./location.service');
const uploads = require('./upload.service');
const { storeFiles, discardFiles } = require('./fileStore.service');
const notifications = require('./notification.service');
const themeService = require('./theme.service');
const { publicUser } = require('./auth.service');
const AppError = require('../utils/AppError');
const { hashPassword } = require('../utils/password');
const { encryptField, blindIndex } = require('../utils/crypto');
const { publicUrl } = require('../utils/media');

const TERMS_VERSION = '2026-09';

/** Collapse repeated spaces so "Mama  Mboga " and "mama mboga" count as the same name. */
function normalizeShopName(name) {
  return name.trim().replace(/\s+/g, ' ');
}

const nationalIdHash = (id) => blindIndex('national_id', id);

async function assertShopLocation(q, { lat, lng, countyId, subCountyId }) {
  const resolved = await locationService.assertInServiceArea(lat, lng, q);
  let county = countyId ?? resolved.county.id;
  if (!resolved.approximate) {
    if (countyId && countyId !== resolved.county.id) {
      throw new AppError(
        'INVALID_LOCATION',
        `This location is in ${resolved.county.name} County, not the county selected.`,
      );
    }
    county = resolved.county.id;
  }
  if (!(await locations.countyExists(q, county))) throw new AppError('INVALID_LOCATION');
  const sub = subCountyId ?? (resolved.subCounty ? resolved.subCounty.id : null);
  if (sub !== null && !(await locations.subCountyInCounty(q, sub, county))) {
    throw new AppError('INVALID_LOCATION', 'The selected sub-county is not in the selected county.');
  }
  return { countyId: county, subCountyId: sub };
}

// -----------------------------------------------------------------------------
// Registration
// -----------------------------------------------------------------------------

async function isShopNameAvailable(name) {
  return !(await vendors.shopNameTaken(db, normalizeShopName(name)));
}

/**
 * @param input  validated fields
 * @param files  { nationalIdFront, nationalIdBack, businessPermit?, logo? } multer files
 */
async function register(input, files, ctx) {
  if (!files.nationalIdFront || !files.nationalIdBack) {
    throw new AppError('FILE_REQUIRED', 'Upload clear photos of the front and back of your National ID.');
  }
  const shopName = normalizeShopName(input.shopName);

  // Validate and process files first (slow work outside the transaction).
  const docSpecs = [
    ['nationalIdFront', 'NATIONAL_ID_FRONT'],
    ['nationalIdBack', 'NATIONAL_ID_BACK'],
    ['businessPermit', 'BUSINESS_PERMIT'],
  ].filter(([field]) => files[field]);
  const prepared = [];
  for (const [field, type] of docSpecs) {
    prepared.push({
      type,
      visibility: 'private',
      folder: 'vendor-documents',
      file: await uploads.prepare(files[field], { kind: 'document', ctx }),
    });
  }
  if (files.logo) {
    prepared.push({
      type: 'LOGO',
      visibility: 'public',
      folder: 'shop-logos',
      file: await uploads.prepare(files.logo, { kind: 'image', preset: 'logo', ctx }),
    });
  }
  const passwordHash = await hashPassword(input.password);

  let stored = [];
  let result;
  try {
    result = await db.withTransaction(async (c) => {
      if (await users.findByEmail(c, input.email)) throw new AppError('EMAIL_TAKEN');
      if (await users.findByPhone(c, input.phone)) throw new AppError('PHONE_TAKEN');
      if (await vendors.shopNameTaken(c, shopName)) throw new AppError('SHOP_NAME_TAKEN');
      if (await vendors.nationalIdTaken(c, nationalIdHash(input.nationalId))) throw new AppError('NATIONAL_ID_TAKEN');
      if (!(await vendors.categoryIsActive(c, input.categoryId))) throw new AppError('INVALID_CATEGORY');
      const place = await assertShopLocation(c, input);

      stored = await storeFiles(prepared);

      const user = await users.create(c, {
        fullName: input.fullName,
        email: input.email,
        phone: input.phone,
        passwordHash,
      });
      await users.addRole(c, user.id, 'VENDOR');
      await users.addConsents(
        c,
        user.id,
        [
          { type: 'TERMS', version: TERMS_VERSION },
          { type: 'PRIVACY', version: TERMS_VERSION },
          { type: 'LOCATION', version: TERMS_VERSION },
        ],
        ctx.ip,
      );
      c.afterCommit(() => require('./security/detector.service').evaluate({ trigger: 'REGISTERED', ip: ctx.ip }));
      await c.query(
        `INSERT INTO vendors (user_id, national_id_encrypted, national_id_hash, national_id_last4, kra_pin, business_reg_no)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          user.id,
          encryptField(input.nationalId),
          nationalIdHash(input.nationalId),
          input.nationalId.slice(-4),
          input.kraPin ?? null,
          input.businessRegNo ?? null,
        ],
      );
      const logo = stored.find((s) => s.type === 'LOGO');
      const { rows: shopRows } = await c.query(
        `INSERT INTO shops (vendor_id, name, slug, description, primary_category_id, phone_e164, location, county_id,
                            sub_county_id, address_text, logo_key)
         VALUES ($1, $2, $3, $4, $5, $6, ST_SetSRID(ST_MakePoint($8, $7), 4326)::geography, $9, $10, $11, $12)
         RETURNING id`,
        [
          user.id,
          shopName,
          await vendors.uniqueSlug(c, shopName),
          input.shopDescription ?? null,
          input.categoryId,
          input.shopPhone ?? input.phone,
          input.lat,
          input.lng,
          place.countyId,
          place.subCountyId,
          input.addressText,
          logo ? logo.key : null,
        ],
      );
      for (const doc of stored.filter((s) => s.type !== 'LOGO')) {
        await vendors.insertDocument(c, user.id, {
          type: doc.type,
          key: doc.key,
          mime: doc.file.mime,
          size: doc.file.size,
          sha256: doc.file.sha256,
        });
      }
      await c.query(`INSERT INTO wallets (owner_type, owner_id) VALUES ('VENDOR', $1)`, [user.id]);

      await notifications.notifyPermissionHolders(c, 'vendors.approve', {
        type: 'VENDOR_REGISTERED',
        title: 'New vendor registration',
        body: `${shopName} is waiting for approval.`,
        data: { vendorId: user.id, shopId: shopRows[0].id },
      });

      const emailCode = await verification.issue(c, user, 'EMAIL_VERIFY');
      const issued = await tokens.issueTokens(c, { userId: user.id, app: 'VENDOR', ctx, deviceId: input.deviceId });
      return { user, emailCode, tokens: issued.tokens };
    });
  } catch (err) {
    await discardFiles(stored);
    if (err && err.code === '23505') {
      if (err.constraint === 'shops_name_key') throw new AppError('SHOP_NAME_TAKEN');
      if (err.constraint === 'users_email_key') throw new AppError('EMAIL_TAKEN');
      if (err.constraint === 'users_phone_key') throw new AppError('PHONE_TAKEN');
      if (err.constraint === 'vendors_national_id_hash_key') throw new AppError('NATIONAL_ID_TAKEN');
    }
    throw err;
  }

  const emailSent = await verification.deliver(result.user, 'EMAIL_VERIFY', result.emailCode);
  return {
    user: publicUser(result.user, ['VENDOR']),
    tokens: result.tokens,
    vendor: await getMe(result.user.id),
    verification: { emailSent },
  };
}

// -----------------------------------------------------------------------------
// The vendor's own account and shop
// -----------------------------------------------------------------------------

async function load(q, userId, opts) {
  const v = await vendors.findByUserId(q, userId, opts);
  if (!v) throw new AppError('FORBIDDEN', 'This account does not have a shop.');
  return v;
}

function requireActive(v) {
  if (v.account_status !== 'ACTIVE') {
    throw new AppError(
      'VENDOR_NOT_ACTIVE',
      v.account_status === 'SUSPENDED'
        ? 'Your shop is suspended. Contact support.'
        : 'Your shop must be approved by AfriCart before you can do this.',
    );
  }
}

async function getMe(userId) {
  const v = await load(db, userId);
  const docs = await vendors.listDocuments(db, userId);
  const { rows: hours } = await db.query(
    `SELECT day_of_week, to_char(opens_at, 'HH24:MI') AS opens, to_char(closes_at, 'HH24:MI') AS closes, is_closed
       FROM shop_operating_hours WHERE shop_id = $1 ORDER BY day_of_week`,
    [v.shop_id],
  );
  const { rows: open } = await db.query('SELECT shop_is_accepting_orders($1) AS open', [v.shop_id]);
  const { rows: pending } = await db.query(
    `SELECT id, new_address_text, reason, created_at FROM shop_location_change_requests
      WHERE shop_id = $1 AND status = 'PENDING'`,
    [v.shop_id],
  );
  return {
    status: v.account_status,
    rejectionReason: v.rejection_reason,
    approvedAt: v.approved_at,
    nationalIdLast4: v.national_id_last4,
    kraPin: v.kra_pin,
    businessRegNo: v.business_reg_no,
    shop: {
      id: v.shop_id,
      name: v.shop_name,
      slug: v.slug,
      description: v.description,
      category: { id: v.primary_category_id, name: v.category_name },
      phone: v.shop_phone,
      isOpen: v.is_open,
      acceptingOrders: open[0].open,
      logoUrl: publicUrl(v.logo_key),
      bannerUrl: publicUrl(v.banner_key),
      rating: { average: v.rating_avg, count: v.rating_count },
      location: { lat: v.lat, lng: v.lng },
      locationLocked: Boolean(v.location_locked_at),
      county: { id: v.county_id, name: v.county_name },
      subCounty: v.sub_county_id ? { id: v.sub_county_id, name: v.sub_county_name } : null,
      address: v.address_text,
      // This branch's approval (the vendor's first shop is approved with the account).
      approvalStatus: v.approval_status,
      approvalNote: v.approval_note,
      operatingHours: hours.map((h) => ({
        dayOfWeek: h.day_of_week,
        opens: h.opens,
        closes: h.closes,
        closed: h.is_closed,
      })),
      pendingLocationChange: pending[0]
        ? {
            id: pending[0].id,
            address: pending[0].new_address_text,
            reason: pending[0].reason,
            requestedAt: pending[0].created_at,
          }
        : null,
    },
    branches: (await vendors.listShops(db, userId)).map(branchView),
    documents: docs.map((d) => ({
      id: d.id,
      type: d.type,
      reviewStatus: d.review_status,
      reviewNote: d.review_note,
      uploadedAt: d.created_at,
    })),
  };
}

// -----------------------------------------------------------------------------
// Branches (one vendor, several shops)
// -----------------------------------------------------------------------------

const branchView = (s) => ({
  id: s.id,
  name: s.name,
  slug: s.slug,
  approvalStatus: s.approval_status,
  approvalNote: s.approval_note,
  isOpen: s.is_open,
  openNow: s.open_now,
  logoUrl: publicUrl(s.logo_key),
  rating: { average: Number(s.rating_avg), count: s.rating_count },
  county: s.county_name,
  subCounty: s.sub_county_name,
  category: s.category_name,
  address: s.address_text,
  location: { lat: s.lat, lng: s.lng },
  createdAt: s.created_at,
});

async function listBranches(userId) {
  await load(db, userId);
  return (await vendors.listShops(db, userId)).map(branchView);
}

/**
 * Asks for a new branch (its own name, location, products and ratings; the
 * account and wallet are shared). It waits for admin approval and customers
 * cannot see it until then.
 */
async function requestBranch(userId, input, ctx) {
  const name = normalizeShopName(input.name);
  return db.withTransaction(async (c) => {
    const v = await load(c, userId, { forUpdate: true });
    requireActive(v);
    const { rows: waiting } = await c.query(
      `SELECT count(*)::int AS n FROM shops WHERE vendor_id = $1 AND approval_status = 'PENDING' AND deleted_at IS NULL`,
      [userId],
    );
    if (waiting[0].n >= 3) throw new AppError('INVALID_STATE', 'You already have 3 branches waiting for approval.');
    if (await vendors.shopNameTaken(c, name)) throw new AppError('SHOP_NAME_TAKEN');
    if (!(await vendors.categoryIsActive(c, input.categoryId))) throw new AppError('INVALID_CATEGORY');
    const place = await assertShopLocation(c, input);
    const { rows } = await c.query(
      `INSERT INTO shops (vendor_id, name, slug, description, primary_category_id, phone_e164, location, county_id,
                          sub_county_id, address_text, logo_key, approval_status, branch_requested_at)
       VALUES ($1, $2, $3, $4, $5, $6, ST_SetSRID(ST_MakePoint($8, $7), 4326)::geography, $9, $10, $11, $12, 'PENDING', now())
       RETURNING id`,
      [
        userId,
        name,
        await vendors.uniqueSlug(c, name),
        input.description ?? null,
        input.categoryId,
        input.phone ?? v.shop_phone ?? v.phone_e164,
        input.lat,
        input.lng,
        place.countyId,
        place.subCountyId,
        input.addressText,
        v.logo_key, // starts with the brand's logo; can be changed per branch
      ],
    );
    await notifications.notifyPermissionHolders(c, 'vendors.approve', {
      type: 'BRANCH_TO_APPROVE',
      title: 'New branch to approve',
      body: `${v.full_name} asked to open ${name}.`,
      data: { vendorId: userId, shopId: rows[0].id },
    });
    const audit = require('./audit.service');
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, { userId, roles: ['VENDOR'] }),
      action: 'BRANCH_REQUESTED',
      targetType: 'SHOP',
      targetId: rows[0].id,
      targetLabel: name,
      next: { name, countyId: place.countyId, subCountyId: place.subCountyId, addressText: input.addressText },
      ctx,
    });
    return (await vendors.listShops(c, userId)).map(branchView).find((b) => b.id === rows[0].id);
  });
}

async function updateShop(userId, patch) {
  await db.withTransaction(async (c) => {
    const v = await load(c, userId, { forUpdate: true });
    const sets = [];
    const params = [v.shop_id];
    const add = (sql, value) => {
      params.push(value);
      sets.push(`${sql} = $${params.length}`);
    };

    if (patch.name !== undefined) {
      const name = normalizeShopName(patch.name);
      if (await vendors.shopNameTaken(c, name, v.shop_id)) throw new AppError('SHOP_NAME_TAKEN');
      add('name', name);
    }
    if (patch.description !== undefined) add('description', patch.description);
    if (patch.phone !== undefined) add('phone_e164', patch.phone);
    if (patch.categoryId !== undefined) {
      if (!(await vendors.categoryIsActive(c, patch.categoryId))) throw new AppError('INVALID_CATEGORY');
      add('primary_category_id', patch.categoryId);
    }
    if (patch.lat !== undefined) {
      if (v.location_locked_at) throw new AppError('SHOP_LOCATION_LOCKED');
      const place = await assertShopLocation(c, patch);
      params.push(patch.lng, patch.lat);
      sets.push(`location = ST_SetSRID(ST_MakePoint($${params.length - 1}, $${params.length}), 4326)::geography`);
      add('county_id', place.countyId);
      add('sub_county_id', place.subCountyId);
      if (patch.addressText !== undefined) add('address_text', patch.addressText);
    } else if (patch.addressText !== undefined) {
      if (v.location_locked_at) throw new AppError('SHOP_LOCATION_LOCKED');
      add('address_text', patch.addressText);
    }

    if (sets.length) await c.query(`UPDATE shops SET ${sets.join(', ')} WHERE id = $1`, params);
  });
  return getMe(userId);
}

/** The vendor's ACTIVE / INACTIVE button (Section 18). */
async function setOpen(userId, isOpen) {
  const v = await load(db, userId);
  if (isOpen) requireActive(v);
  if (isOpen && v.approval_status !== 'APPROVED') {
    throw new AppError('VENDOR_NOT_ACTIVE', 'This branch opens for orders once AfriCart approves it.');
  }
  await db.query('UPDATE shops SET is_open = $2 WHERE id = $1', [v.shop_id, isOpen]);
  return getMe(userId);
}

/** Replaces the weekly schedule. An empty list means "open whenever the toggle is on". */
async function setHours(userId, hours) {
  await db.withTransaction(async (c) => {
    const v = await load(c, userId, { forUpdate: true });
    await c.query('DELETE FROM shop_operating_hours WHERE shop_id = $1', [v.shop_id]);
    for (const h of hours) {
      await c.query(
        `INSERT INTO shop_operating_hours (shop_id, day_of_week, opens_at, closes_at, is_closed)
         VALUES ($1, $2, $3, $4, $5)`,
        [v.shop_id, h.dayOfWeek, h.opens, h.closes, h.closed],
      );
    }
  });
  return getMe(userId);
}

/** Logo or banner. The old file is removed after the new one is saved. */
async function setMedia(userId, kind, file, ctx) {
  if (!file) throw new AppError('FILE_REQUIRED', `Upload an image in the "${kind}" field.`);
  const prepared = await uploads.prepare(file, { kind: 'image', preset: kind, ctx, userId });
  const [stored] = await storeFiles([
    { visibility: 'public', folder: kind === 'logo' ? 'shop-logos' : 'shop-banners', file: prepared },
  ]);
  const column = kind === 'logo' ? 'logo_key' : 'banner_key';

  let oldKey;
  try {
    oldKey = await db.withTransaction(async (c) => {
      const v = await load(c, userId, { forUpdate: true });
      await c.query(`UPDATE shops SET ${column} = $2 WHERE id = $1`, [v.shop_id, stored.key]);
      return v[column];
    });
  } catch (err) {
    await discardFiles([stored]);
    throw err;
  }
  if (oldKey) await discardFiles([{ visibility: 'public', key: oldKey }]);
  return getMe(userId);
}

/** Upload replacement documents (e.g. after a rejection). A rejected application goes back for review. */
async function addDocuments(userId, files, ctx) {
  const specs = [
    ['nationalIdFront', 'NATIONAL_ID_FRONT'],
    ['nationalIdBack', 'NATIONAL_ID_BACK'],
    ['businessPermit', 'BUSINESS_PERMIT'],
  ].filter(([field]) => files[field]);
  if (!specs.length) throw new AppError('FILE_REQUIRED', 'Attach at least one document.');

  const prepared = [];
  for (const [field, type] of specs) {
    prepared.push({
      type,
      visibility: 'private',
      folder: 'vendor-documents',
      file: await uploads.prepare(files[field], { kind: 'document', ctx, userId }),
    });
  }
  const stored = await storeFiles(prepared);
  try {
    await db.withTransaction(async (c) => {
      const v = await load(c, userId, { forUpdate: true });
      if (v.account_status === 'SUSPENDED')
        throw new AppError('VENDOR_NOT_ACTIVE', 'Your shop is suspended. Contact support.');
      for (const doc of stored) {
        await vendors.insertDocument(c, userId, {
          type: doc.type,
          key: doc.key,
          mime: doc.file.mime,
          size: doc.file.size,
          sha256: doc.file.sha256,
        });
      }
      if (v.account_status === 'REJECTED') {
        await c.query(
          `UPDATE vendors SET account_status = 'PENDING_APPROVAL', rejection_reason = NULL WHERE user_id = $1`,
          [userId],
        );
        await notifications.notifyPermissionHolders(c, 'vendors.approve', {
          type: 'VENDOR_RESUBMITTED',
          title: 'Vendor resubmitted documents',
          body: `${v.shop_name} uploaded new documents for review.`,
          data: { vendorId: userId },
        });
      }
    });
  } catch (err) {
    await discardFiles(stored);
    throw err;
  }
  return getMe(userId);
}

/** After approval the shop location is locked; moving needs an admin-approved request (Section 8). */
async function requestLocationChange(userId, input) {
  return db.withTransaction(async (c) => {
    const v = await load(c, userId, { forUpdate: true });
    const place = await assertShopLocation(c, input);
    const { rows: pending } = await c.query(
      `SELECT 1 FROM shop_location_change_requests WHERE shop_id = $1 AND status = 'PENDING'`,
      [v.shop_id],
    );
    if (pending.length) throw new AppError('INVALID_STATE', 'You already have a location change waiting for review.');
    const { rows } = await c.query(
      `INSERT INTO shop_location_change_requests
         (shop_id, new_location, new_county_id, new_sub_county_id, new_address_text, reason)
       VALUES ($1, ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography, $4, $5, $6, $7)
       RETURNING id, status, created_at`,
      [v.shop_id, input.lat, input.lng, place.countyId, place.subCountyId, input.addressText, input.reason],
    );
    await notifications.notifyPermissionHolders(c, 'vendors.edit', {
      type: 'SHOP_LOCATION_CHANGE_REQUESTED',
      title: 'Shop location change requested',
      body: `${v.shop_name} asked to move to: ${input.addressText}`,
      data: { requestId: rows[0].id, shopId: v.shop_id },
    });
    return { id: rows[0].id, status: rows[0].status, requestedAt: rows[0].created_at };
  });
}

// ---- Themes -----------------------------------------------------------------
async function getTheme(userId) {
  const v = await load(db, userId);
  return {
    ...(await themeService.current(v.shop_id)),
    policy: await themeService.policy(),
    presets: await themeService.listPresets(),
  };
}

async function saveTheme(userId, input) {
  const v = await load(db, userId);
  return themeService.save(v.shop_id, userId, input);
}

async function resetTheme(userId) {
  const v = await load(db, userId);
  return themeService.reset(v.shop_id);
}

module.exports = {
  listBranches,
  requestBranch,
  branchView,
  normalizeShopName,
  isShopNameAvailable,
  register,
  getMe,
  updateShop,
  setOpen,
  setHours,
  setMedia,
  addDocuments,
  requestLocationChange,
  getTheme,
  saveTheme,
  resetTheme,
  requireActive,
  load,
};
