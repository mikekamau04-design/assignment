'use strict';

/**
 * Pricing rules: vendor commission brackets, the rider's share of the delivery
 * fee, the delivery fee formula and the service fee, as VERSIONS with an
 * effective date (table pricing_rule_versions).
 *
 *   - Checkout uses the version in force at that moment and stores it on the
 *     order (orders.pricing_version + the full rules in settings_snapshot).
 *   - A new version applies only to orders priced from its effective date.
 *     Past orders are never recalculated.
 *   - Versions are never edited or deleted. A version that has not started can
 *     be cancelled. "Restore" creates a new version with an older version's rules.
 *
 * Money is in cents. Rates are basis points (1000 = 10%).
 */

const { z } = require('zod');
const db = require('../../config/database');
const audit = require('../audit.service');
const AppError = require('../../utils/AppError');

// ---- Validation ----------------------------------------------------------------------------
const cents = (max) => z.number().int('Use whole cents').min(0, 'Cannot be negative').max(max);
const bps = z.number().int('Use whole basis points').min(0, 'Cannot be negative').max(10_000, 'At most 100%');

const configSchema = z
  .strictObject({
    vendorCommission: z.strictObject({
      // Ascending upper limits (inclusive, per shop part subtotal); the last has no limit.
      brackets: z
        .array(z.strictObject({ upToCents: cents(1_000_000_000).nullable(), bps: bps.max(5000, 'At most 50%') }))
        .min(1)
        .max(6),
      categoryOverrides: z.boolean(),
    }),
    riderShareBps: bps,
    delivery: z.strictObject({
      baseCents: cents(10_000_000),
      includedKm: z.number().min(0).max(50),
      perKmCents: cents(1_000_000),
      extraStopEnabled: z.boolean(),
      perExtraStopCents: cents(1_000_000),
      limitsEnabled: z.boolean(),
      minCents: cents(10_000_000),
      maxCents: cents(100_000_000),
      roundToCents: z.union([z.literal(100), z.literal(500), z.literal(1000), z.literal(5000)]),
      rounding: z.enum(['NEAREST', 'UP']),
    }),
    serviceFee: z.strictObject({
      enabled: z.boolean(),
      bps: bps.max(2000, 'At most 20%'),
      flatCents: cents(1_000_000),
    }),
  })
  .superRefine((c, ctx) => {
    const b = c.vendorCommission.brackets;
    b.forEach((x, i) => {
      const last = i === b.length - 1;
      if (last && x.upToCents !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['vendorCommission', 'brackets', i, 'upToCents'],
          message: 'The last bracket has no upper limit',
        });
      }
      if (!last && x.upToCents === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['vendorCommission', 'brackets', i, 'upToCents'],
          message: 'Only the last bracket can be open-ended',
        });
      }
      if (i > 0 && !last && b[i - 1].upToCents !== null && x.upToCents <= b[i - 1].upToCents) {
        ctx.addIssue({
          code: 'custom',
          path: ['vendorCommission', 'brackets', i, 'upToCents'],
          message: 'Limits must go up',
        });
      }
      if (x.upToCents !== null && x.upToCents % 100 !== 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['vendorCommission', 'brackets', i, 'upToCents'],
          message: 'Use whole shillings',
        });
      }
    });
    const d = c.delivery;
    if (d.limitsEnabled && d.minCents > d.maxCents) {
      ctx.addIssue({
        code: 'custom',
        path: ['delivery', 'minCents'],
        message: 'The minimum cannot be above the maximum',
      });
    }
    if (d.baseCents % 100 || d.perKmCents % 100 || d.perExtraStopCents % 100 || d.minCents % 100 || d.maxCents % 100) {
      ctx.addIssue({ code: 'custom', path: ['delivery'], message: 'Delivery amounts must be whole shillings' });
    }
    if (c.serviceFee.flatCents % 100) {
      ctx.addIssue({ code: 'custom', path: ['serviceFee', 'flatCents'], message: 'Use whole shillings' });
    }
  });

// ---- The formulas (used by checkout, the preview and the dashboard examples) --------------
const applyBps = (amount, rate) => Math.round((amount * rate) / 10_000);

function roundFee(c, step, mode) {
  return mode === 'UP' ? Math.ceil(c / step) * step : Math.round(c / step) * step;
}

/** The bracket rate for a shop part's subtotal. */
function bracketBps(cfg, subtotalCents) {
  const b = cfg.vendorCommission.brackets.find((x) => x.upToCents === null || subtotalCents <= x.upToCents);
  return b.bps;
}

/**
 * Commission on one shop part. Items in a category with its own rate use it
 * (when category overrides are on); the rest use the bracket for the subtotal.
 */
function vendorCommission(cfg, items, overrides = {}) {
  const subtotalCents = items.reduce((n, i) => n + i.lineTotalCents, 0);
  const rate = bracketBps(cfg, subtotalCents);
  const useOverrides = cfg.vendorCommission.categoryOverrides;
  const commissionCents = items.reduce(
    (n, i) => n + applyBps(i.lineTotalCents, useOverrides ? (overrides[i.categoryId] ?? rate) : rate),
    0,
  );
  return {
    subtotalCents,
    bracketBps: rate,
    commissionCents,
    commissionBps: subtotalCents ? Math.round((commissionCents * 10_000) / subtotalCents) : rate,
    vendorPayoutCents: subtotalCents - commissionCents,
  };
}

/** Delivery fee: base covers the first `includedKm`, then per km; extra shops; limits; rounding. */
function deliveryFee(cfg, routeKm, stops) {
  const d = cfg.delivery;
  let fee = d.baseCents + d.perKmCents * Math.max(0, routeKm - d.includedKm);
  if (d.extraStopEnabled) fee += d.perExtraStopCents * Math.max(0, stops - 1);
  if (d.limitsEnabled) fee = Math.min(d.maxCents, Math.max(d.minCents, fee));
  fee = roundFee(fee, d.roundToCents, d.rounding);
  if (d.limitsEnabled) fee = Math.min(fee, d.maxCents);
  return Math.max(0, fee);
}

function serviceFee(cfg, itemsSubtotalCents) {
  const s = cfg.serviceFee;
  if (!s.enabled) return 0;
  return Math.round((applyBps(itemsSubtotalCents, s.bps) + s.flatCents) / 100) * 100; // whole shillings (M-Pesa)
}

const riderEarning = (cfg, deliveryFeeCents) => applyBps(deliveryFeeCents, cfg.riderShareBps);

// ---- Versions ------------------------------------------------------------------------------
function statusOf(v, inForceVersion, now = new Date()) {
  if (v.cancelled_at) return 'CANCELLED';
  if (new Date(v.effective_from) > now) return 'SCHEDULED';
  return v.version === inForceVersion ? 'IN_FORCE' : 'SUPERSEDED';
}

const versionView = (v, inForceVersion) => ({
  version: v.version,
  status: statusOf(v, inForceVersion),
  config: v.config,
  effectiveFrom: v.effective_from,
  reason: v.reason,
  reference: v.reference,
  restoredFrom: v.restored_from,
  createdBy: v.created_by ? { id: v.created_by, fullName: v.created_by_name } : null,
  createdAt: v.created_at,
  cancelledAt: v.cancelled_at,
  cancelReason: v.cancel_reason,
  ordersPriced: v.orders_priced === undefined ? undefined : Number(v.orders_priced),
});

/** The version in force at `at` (default now). */
async function inForce(q = db, at = new Date()) {
  const { rows } = await q.query(
    `SELECT version, config, effective_from FROM pricing_rule_versions
      WHERE cancelled_at IS NULL AND effective_from <= $1 ORDER BY effective_from DESC, version DESC LIMIT 1`,
    [at],
  );
  if (!rows.length) throw new Error('No pricing rules in force. Run the database migrations.');
  return rows[0];
}

async function list() {
  const current = await inForce();
  const { rows } = await db.query(
    `SELECT v.*, u.full_name AS created_by_name,
            (SELECT count(*) FROM orders o WHERE o.pricing_version = v.version) AS orders_priced
       FROM pricing_rule_versions v LEFT JOIN users u ON u.id = v.created_by
      ORDER BY v.version DESC`,
  );
  return { inForce: current.version, versions: rows.map((v) => versionView(v, current.version)) };
}

function parseConfig(config) {
  const r = configSchema.safeParse(config);
  if (!r.success) {
    const details = r.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    throw new AppError('VALIDATION_ERROR', details[0].message, { details });
  }
  return r.data;
}

/** Changes in plain words, for the audit log and the confirmation screen. */
function describeChanges(before, after) {
  const changes = [];
  const walk = (a, b, path) => {
    if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[k], b[k], [...path, k]);
    } else if (JSON.stringify(a) !== JSON.stringify(b)) {
      changes.push({ field: path.join('.'), from: a ?? null, to: b ?? null });
    }
  };
  walk(before, after, []);
  return changes;
}

async function schedule(auth, { config, effectiveFrom, reason, reference, restoredFrom = null }, ctx) {
  const cfg = parseConfig(config);
  const at = effectiveFrom ? new Date(effectiveFrom) : new Date();
  // No back-dating: a version can only start now or later (past orders keep their rules).
  if (at.getTime() < Date.now() - 60_000) {
    throw new AppError('VALIDATION_ERROR', 'The effective date cannot be in the past.', {
      details: [{ field: 'effectiveFrom', message: 'Choose now or a future date' }],
    });
  }
  return db.withTransaction(async (c) => {
    await c.query('LOCK TABLE pricing_rule_versions IN SHARE ROW EXCLUSIVE MODE'); // one change at a time
    const current = await inForce(c, at);
    const changes = describeChanges(current.config, cfg);
    if (!changes.length)
      throw new AppError('VALIDATION_ERROR', 'Nothing changed compared with the rules in force on that date.');
    const { rows: next } = await c.query('SELECT coalesce(max(version), 0) + 1 AS v FROM pricing_rule_versions');
    const { rows } = await c.query(
      `INSERT INTO pricing_rule_versions (version, config, effective_from, reason, reference, restored_from, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [next[0].v, cfg, at, reason.trim(), reference || null, restoredFrom, auth.userId],
    );
    const v = rows[0];
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: restoredFrom ? 'PRICING_RULES_RESTORED' : 'PRICING_RULES_SCHEDULED',
      targetType: 'PRICING_RULES',
      targetId: String(v.version),
      targetLabel: `Pricing rules v${v.version}`,
      previous: { version: current.version, config: current.config },
      next: { version: v.version, config: cfg, effectiveFrom: v.effective_from, reference: v.reference, changes },
      reason: v.reason,
      ctx,
    });
    return versionView(v, at <= new Date() ? v.version : current.version);
  });
}

async function cancel(auth, version, { reason }, ctx) {
  return db.withTransaction(async (c) => {
    const { rows } = await c.query('SELECT * FROM pricing_rule_versions WHERE version = $1 FOR UPDATE', [version]);
    const v = rows[0];
    if (!v) throw new AppError('NOT_FOUND', 'Pricing version not found.');
    if (v.cancelled_at || new Date(v.effective_from) <= new Date()) {
      throw new AppError('INVALID_STATE', 'Only a version that has not started yet can be cancelled.');
    }
    const { rows: done } = await c.query(
      `UPDATE pricing_rule_versions SET cancelled_at = now(), cancelled_by = $2, cancel_reason = $3 WHERE version = $1 RETURNING *`,
      [version, auth.userId, reason.trim()],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'PRICING_RULES_CANCELLED',
      targetType: 'PRICING_RULES',
      targetId: String(version),
      targetLabel: `Pricing rules v${version}`,
      previous: { status: 'SCHEDULED', effectiveFrom: v.effective_from },
      next: { status: 'CANCELLED' },
      reason,
      ctx,
    });
    return versionView(done[0], (await inForce(c)).version);
  });
}

async function restore(auth, version, { effectiveFrom, reason, reference }, ctx) {
  const { rows } = await db.query('SELECT config FROM pricing_rule_versions WHERE version = $1', [version]);
  if (!rows.length) throw new AppError('NOT_FOUND', 'Pricing version not found.');
  return schedule(auth, { config: rows[0].config, effectiveFrom, reason, reference, restoredFrom: version }, ctx);
}

// ---- Impact preview ------------------------------------------------------------------------
/**
 * What the proposed rules would have produced for the paid orders of the last
 * `days` days, compared with what those orders were actually charged. Nothing is
 * changed. Uses each order's stored route distance, shop count and item totals;
 * category overrides use the categories' current rates and the products'
 * current categories (order lines do not store a category).
 */
async function preview(config, { days = 30 } = {}) {
  const cfg = parseConfig(config);
  const current = await inForce();
  const { rows: orders } = await db.query(
    `SELECT o.id, o.delivery_fee_cents, o.service_fee_cents, o.items_subtotal_cents,
            coalesce(d.rider_earning_cents, 0) AS rider_earning_cents, coalesce(d.route_distance_m, 0) AS route_m,
            (SELECT count(*) FROM order_vendors ov WHERE ov.order_id = o.id) AS stops,
            (SELECT coalesce(sum(ov.commission_cents), 0) FROM order_vendors ov WHERE ov.order_id = o.id) AS commission_cents
       FROM orders o LEFT JOIN deliveries d ON d.order_id = o.id
      WHERE o.payment_status IN ('SUCCESSFUL', 'PARTIALLY_REFUNDED') AND o.placed_at >= now() - make_interval(days => $1)
      ORDER BY o.placed_at DESC LIMIT 5000`,
    [days],
  );
  const { rows: items } = await db.query(
    `SELECT ov.order_id, ov.id AS part_id, oi.line_total_cents, p.category_id
       FROM order_vendors ov JOIN order_items oi ON oi.order_vendor_id = ov.id JOIN products p ON p.id = oi.product_id
      WHERE ov.order_id = ANY($1::uuid[])`,
    [orders.map((o) => o.id)],
  );
  const { rows: cats } = await db.query('SELECT id, commission_bps FROM categories WHERE commission_bps IS NOT NULL');
  const overrides = Object.fromEntries(cats.map((r) => [r.id, r.commission_bps]));
  const parts = new Map();
  for (const i of items) {
    if (!parts.has(i.part_id)) parts.set(i.part_id, { orderId: i.order_id, items: [] });
    parts.get(i.part_id).items.push({ lineTotalCents: Number(i.line_total_cents), categoryId: i.category_id });
  }

  const sum = { orders: orders.length, actual: zero(), proposed: zero(), customersPayMore: 0, customersPayLess: 0 };
  const commissionByOrder = new Map();
  for (const p of parts.values()) {
    const c = vendorCommission(cfg, p.items, overrides);
    commissionByOrder.set(p.orderId, (commissionByOrder.get(p.orderId) ?? 0) + c.commissionCents);
  }
  for (const o of orders) {
    const fee = deliveryFee(cfg, Number(o.route_m) / 1000, Number(o.stops));
    const svc = serviceFee(cfg, Number(o.items_subtotal_cents));
    const rider = riderEarning(cfg, fee);
    const commission = commissionByOrder.get(o.id) ?? 0;
    add(sum.actual, {
      deliveryFees: Number(o.delivery_fee_cents),
      serviceFees: Number(o.service_fee_cents),
      vendorCommission: Number(o.commission_cents),
      riderEarnings: Number(o.rider_earning_cents),
    });
    add(sum.proposed, { deliveryFees: fee, serviceFees: svc, vendorCommission: commission, riderEarnings: rider });
    const diff = fee + svc - Number(o.delivery_fee_cents) - Number(o.service_fee_cents);
    if (diff > 0) sum.customersPayMore += 1;
    if (diff < 0) sum.customersPayLess += 1;
  }
  for (const side of [sum.actual, sum.proposed]) {
    side.africartRevenue = side.vendorCommission + side.deliveryFees - side.riderEarnings + side.serviceFees;
  }
  return {
    days,
    comparedWith: current.version,
    totals: sum,
    difference: Object.fromEntries(Object.keys(sum.actual).map((k) => [k, sum.proposed[k] - sum.actual[k]])),
    examples: examples(cfg, current.config),
  };
}

function zero() {
  return { deliveryFees: 0, serviceFees: 0, vendorCommission: 0, riderEarnings: 0, africartRevenue: 0 };
}
function add(into, v) {
  for (const [k, n] of Object.entries(v)) into[k] += n;
}

/** Worked examples: the same orders under the rules in force and the proposed ones. */
function examples(cfg, currentCfg) {
  const subtotals = [50000, 99900, 100000, 250000, 1000000];
  const distances = [1, 3, 5, 10, 20];
  return {
    commission: subtotals.map((s) => ({
      subtotalCents: s,
      current: vendorCommission(currentCfg, [{ lineTotalCents: s }]).commissionCents,
      proposed: vendorCommission(cfg, [{ lineTotalCents: s }]).commissionCents,
      proposedBps: bracketBps(cfg, s),
    })),
    delivery: distances.map((km) => {
      const current = deliveryFee(currentCfg, km, 1);
      const proposed = deliveryFee(cfg, km, 1);
      return {
        km,
        current,
        proposed,
        currentRider: riderEarning(currentCfg, current),
        proposedRider: riderEarning(cfg, proposed),
      };
    }),
  };
}

module.exports = {
  configSchema,
  parseConfig,
  inForce,
  list,
  schedule,
  cancel,
  restore,
  preview,
  vendorCommission,
  deliveryFee,
  serviceFee,
  riderEarning,
  bracketBps,
  describeChanges,
};
