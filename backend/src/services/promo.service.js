'use strict';

/**
 * Promo codes (UPDATE-7). Two kinds (owner's decision 2026-10-15):
 *   AFRICART  made by admins; AfriCart pays the discount (spread over the shop parts as
 *             platform_discount_cents); vendors' payouts are unchanged.
 *   SHOP      made by a vendor for one shop; only that shop's items are discounted and the
 *             shop pays (shop_discount_cents): its payout and AfriCart's commission are
 *             worked out on the discounted price (same commission rate).
 * Discounts are whole shillings, on items only (never delivery or service fees).
 */

const db = require('../config/database');
const audit = require('./audit.service');
const AppError = require('../utils/AppError');

/** An order that ended without being delivered gives the code's use back. */
const LIVE_ORDER = `o.status NOT IN ('CANCELLED', 'FAILED')`;

const normalise = (code) =>
  String(code || '')
    .trim()
    .toUpperCase();
const invalid = (message) => new AppError('PROMO_INVALID', message);
const kes = (cents) => `KES ${(cents / 100).toLocaleString('en-KE')}`;

function view(p, stats = null) {
  return {
    id: p.id,
    code: p.code,
    fundedBy: p.funded_by,
    shop: p.shop_id ? { id: p.shop_id, name: p.shop_name ?? null } : null,
    kind: p.kind,
    percent: p.percent_bps === null ? null : p.percent_bps / 100,
    amountCents: p.amount_cents,
    maxDiscountCents: p.max_discount_cents,
    minOrderCents: p.min_order_cents,
    startsAt: p.starts_at,
    endsAt: p.ends_at,
    maxUses: p.max_uses,
    maxUsesPerCustomer: p.max_uses_per_customer,
    firstOrderOnly: p.first_order_only,
    isActive: p.is_active,
    description: p.description,
    // What the customer sees: "10% off (up to KES 200)" / "KES 100 off".
    summary: summary(p),
    ...(stats ? { uses: Number(stats.uses), discountGivenCents: Number(stats.discount) } : {}),
    createdAt: p.created_at,
  };
}

function summary(p) {
  const off = p.kind === 'PERCENT' ? `${p.percent_bps / 100}% off` : `${kes(p.amount_cents)} off`;
  const cap = p.kind === 'PERCENT' && p.max_discount_cents ? ` (up to ${kes(p.max_discount_cents)})` : '';
  const min = p.min_order_cents > 0 ? `, on ${kes(p.min_order_cents)} or more` : '';
  return `${off}${cap}${min}`;
}

/**
 * Checks a code for this customer and order and works out the discount.
 * @param parts [{ shopId, subtotalCents }] the order's shop parts
 * @returns { promo, discountCents, allocation: Map<shopId, { shop, platform }> }
 */
async function evaluate(q, { code, customerId, parts, lock = false }) {
  const { rows } = await q.query(
    `SELECT pc.*, s.name::text AS shop_name FROM promo_codes pc LEFT JOIN shops s ON s.id = pc.shop_id
      WHERE pc.code = $1 ${lock ? 'FOR UPDATE OF pc' : ''}`,
    [normalise(code)],
  );
  const p = rows[0];
  if (!p || !p.is_active) throw invalid('That code does not exist or has been stopped.');
  const now = Date.now();
  if (new Date(p.starts_at).getTime() > now) throw invalid('That code is not active yet.');
  if (p.ends_at && new Date(p.ends_at).getTime() <= now) throw invalid('That code has expired.');

  const { rows: used } = await q.query(
    `SELECT count(*) FILTER (WHERE TRUE) AS total, count(*) FILTER (WHERE r.customer_id = $2) AS mine
       FROM promo_redemptions r JOIN orders o ON o.id = r.order_id
      WHERE r.promo_id = $1 AND ${LIVE_ORDER}`,
    [p.id, customerId],
  );
  if (p.max_uses !== null && Number(used[0].total) >= p.max_uses) throw invalid('That code has been used up.');
  if (Number(used[0].mine) >= p.max_uses_per_customer) {
    throw invalid(
      p.max_uses_per_customer === 1
        ? 'You have already used that code.'
        : 'You have used that code as many times as allowed.',
    );
  }
  if (p.first_order_only) {
    const { rows: before } = await q.query(
      `SELECT 1 FROM orders o WHERE o.customer_id = $1 AND o.status NOT IN ('PENDING_PAYMENT', 'CANCELLED', 'FAILED') LIMIT 1`,
      [customerId],
    );
    if (before.length) throw invalid('That code is for your first order only.');
  }

  const eligibleParts = p.funded_by === 'SHOP' ? parts.filter((x) => x.shopId === p.shop_id) : parts;
  if (!eligibleParts.length)
    throw invalid(`That code is only for ${p.shop_name || 'another shop'}. Add something from there to use it.`);
  const eligible = eligibleParts.reduce((n, x) => n + x.subtotalCents, 0);
  if (eligible < p.min_order_cents) {
    throw invalid(
      p.funded_by === 'SHOP'
        ? `Spend at least ${kes(p.min_order_cents)} at ${p.shop_name} to use that code.`
        : `Spend at least ${kes(p.min_order_cents)} on items to use that code.`,
    );
  }

  // Whole shillings, never more than the items it applies to.
  let discount = p.kind === 'PERCENT' ? Math.floor((eligible * p.percent_bps) / 10_000 / 100) * 100 : p.amount_cents;
  if (p.max_discount_cents) discount = Math.min(discount, p.max_discount_cents);
  discount = Math.min(discount, eligible);
  if (discount <= 0) throw invalid('That code gives no discount on this order.');

  return { promo: p, discountCents: discount, allocation: allocate(p, eligibleParts, discount) };
}

/** Who pays which part of the discount, per shop part (whole shillings; the rest goes to the biggest part). */
function allocate(p, parts, discount) {
  const out = new Map(parts.map((x) => [x.shopId, { shop: 0, platform: 0 }]));
  if (p.funded_by === 'SHOP') {
    out.get(p.shop_id).shop = discount;
    return out;
  }
  const total = parts.reduce((n, x) => n + x.subtotalCents, 0);
  let given = 0;
  for (const x of parts) {
    const share = Math.floor((x.subtotalCents * discount) / total / 100) * 100;
    out.get(x.shopId).platform = share;
    given += share;
  }
  const biggest = [...parts].sort((a, b) => b.subtotalCents - a.subtotalCents)[0];
  out.get(biggest.shopId).platform += discount - given;
  return out;
}

/**
 * Applies an evaluated code to a priced order (pricing.priceOrder result), in place:
 * the total, and per shop part its discounts, commission and payout.
 */
function applyToPrice(priced, evaluated) {
  const { promo, discountCents, allocation } = evaluated;
  for (const part of priced.perShop) {
    const a = allocation.get(part.shopId) || { shop: 0, platform: 0 };
    part.shopDiscountCents = a.shop;
    part.platformDiscountCents = a.platform;
    if (a.shop > 0) {
      // The shop sold for less: commission at the same rate on what it actually charged.
      const base = part.subtotalCents - a.shop;
      part.commissionCents = Math.round((part.commissionCents * base) / part.subtotalCents);
      part.vendorPayoutCents = base - part.commissionCents;
    }
  }
  priced.discountCents = discountCents;
  priced.totalCents -= discountCents;
  priced.snapshot.promo = { code: promo.code, fundedBy: promo.funded_by, discountCents };
  return priced;
}

/** Records the use (inside the checkout transaction). */
async function redeem(q, { promoId, orderId, customerId, discountCents }) {
  await q.query(
    `INSERT INTO promo_redemptions (promo_id, order_id, customer_id, discount_cents) VALUES ($1, $2, $3, $4)`,
    [promoId, orderId, customerId, discountCents],
  );
}

// -----------------------------------------------------------------------------
// Managing codes (admins: AfriCart codes; vendors: their shop's codes)
// -----------------------------------------------------------------------------

const STATS = `(SELECT json_build_object('uses', count(*), 'discount', coalesce(sum(r.discount_cents), 0))
                  FROM promo_redemptions r JOIN orders o ON o.id = r.order_id WHERE r.promo_id = pc.id AND ${LIVE_ORDER}) AS stats`;

async function list(q, { fundedBy = null, shopId = null, search = null, active = null, page = 1, limit = 50 }) {
  const { rows } = await q.query(
    `SELECT pc.*, s.name::text AS shop_name, ${STATS}, count(*) OVER () AS total
       FROM promo_codes pc LEFT JOIN shops s ON s.id = pc.shop_id
      WHERE ($1::text IS NULL OR pc.funded_by = $1)
        AND ($2::uuid IS NULL OR pc.shop_id = $2)
        AND ($3::text IS NULL OR pc.code LIKE '%' || $3 || '%' OR s.name::text ILIKE '%' || $3 || '%')
        AND ($4::boolean IS NULL OR pc.is_active = $4)
      ORDER BY pc.created_at DESC LIMIT $5 OFFSET $6`,
    [fundedBy, shopId, search ? normalise(search) : null, active, limit, (page - 1) * limit],
  );
  return {
    items: rows.map((r) => view(r, r.stats)),
    meta: { page, limit, total: rows[0] ? Number(rows[0].total) : 0 },
  };
}

async function create(q, input, { fundedBy, shopId = null, actorId }) {
  const values = {
    code: normalise(input.code),
    kind: input.percent !== undefined ? 'PERCENT' : 'FIXED',
  };
  try {
    const { rows } = await q.query(
      `INSERT INTO promo_codes (code, funded_by, shop_id, kind, percent_bps, amount_cents, max_discount_cents,
                                min_order_cents, starts_at, ends_at, max_uses, max_uses_per_customer, first_order_only,
                                description, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, coalesce($9, now()), $10, $11, $12, $13, $14, $15) RETURNING *`,
      [
        values.code,
        fundedBy,
        shopId,
        values.kind,
        input.percent !== undefined ? Math.round(input.percent * 100) : null,
        input.amountCents ?? null,
        input.maxDiscountCents ?? null,
        input.minOrderCents ?? 0,
        input.startsAt ?? null,
        input.endsAt ?? null,
        input.maxUses ?? null,
        input.maxUsesPerCustomer ?? 1,
        input.firstOrderOnly ?? false,
        input.description ?? null,
        actorId,
      ],
    );
    return rows[0];
  } catch (err) {
    if (err.code === '23505')
      throw new AppError('CONFLICT', `The code ${values.code} is already taken. Choose another.`);
    throw err;
  }
}

/** Stop or restart a code, or change its end, limits or description (not its discount: make a new code). */
async function update(q, id, patch, { shopId = null } = {}) {
  const { rows } = await q.query(
    `UPDATE promo_codes SET is_active = coalesce($3, is_active),
            ends_at = CASE WHEN $4::boolean THEN $5::timestamptz ELSE ends_at END,
            max_uses = CASE WHEN $6::boolean THEN $7::int ELSE max_uses END,
            description = CASE WHEN $8::boolean THEN $9 ELSE description END
      WHERE id = $1 AND ($2::uuid IS NULL OR shop_id = $2) RETURNING *`,
    [
      id,
      shopId,
      patch.isActive ?? null,
      patch.endsAt !== undefined,
      patch.endsAt ?? null,
      patch.maxUses !== undefined,
      patch.maxUses ?? null,
      patch.description !== undefined,
      patch.description ?? null,
    ],
  );
  if (!rows.length) throw new AppError('NOT_FOUND', 'Promo code not found.');
  return rows[0];
}

// ---- Admin --------------------------------------------------------------------------

async function adminList(f) {
  return list(db, f);
}

async function adminCreate(auth, input, ctx) {
  return db.withTransaction(async (c) => {
    const p = await create(c, input, { fundedBy: 'AFRICART', actorId: auth.userId });
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'PROMO_CODE_CREATED',
      targetType: 'PROMO_CODE',
      targetId: p.id,
      targetLabel: p.code,
      next: view(p),
      ctx,
    });
    return view(p);
  });
}

async function adminUpdate(auth, id, patch, ctx) {
  return db.withTransaction(async (c) => {
    const before = (await c.query('SELECT * FROM promo_codes WHERE id = $1', [id])).rows[0];
    if (!before) throw new AppError('NOT_FOUND', 'Promo code not found.');
    const p = await update(c, id, patch);
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'PROMO_CODE_UPDATED',
      targetType: 'PROMO_CODE',
      targetId: id,
      targetLabel: p.code,
      previous: { isActive: before.is_active, endsAt: before.ends_at, maxUses: before.max_uses },
      next: { isActive: p.is_active, endsAt: p.ends_at, maxUses: p.max_uses },
      ctx,
    });
    return view(p);
  });
}

module.exports = {
  evaluate,
  applyToPrice,
  redeem,
  list,
  create,
  update,
  view,
  adminList,
  adminCreate,
  adminUpdate,
  normalise,
};
