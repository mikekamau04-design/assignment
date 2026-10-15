'use strict';

/**
 * Financial transactions (one row per paid order), their full breakdown,
 * financial analytics and the financial audit history (Super Admin).
 *
 * Amounts shown as "current" include completed corrections; the original
 * values recorded at checkout are always shown next to them.
 *
 * Accounting rules used by the summary (also returned to the dashboard):
 *   - Confirmed income is what reached AfriCart's revenue account in the ledger
 *     in the period: commissions, AfriCart's share of delivery fees and service
 *     fees at settlement (after delivery), plus revenue adjustments, minus refunds
 *     AfriCart paid after delivery. Pending, failed and unpaid orders are never
 *     counted as income.
 *   - Pending revenue is the commission and fee share of paid orders not yet
 *     delivered (still in escrow): an estimate until settlement.
 *   - Outstanding settlements are what vendor and rider wallets hold now (earned,
 *     not yet withdrawn).
 */

const db = require('../../config/database');
const AppError = require('../../utils/AppError');

/** Filter values MPESA / CARD, stored as the payment provider. */
const providerFor = (method) => (method === 'CARD' ? 'FLUTTERWAVE' : method);
const methodLabel = (provider) => (provider === 'FLUTTERWAVE' ? 'Card' : provider === 'MPESA' ? 'M-Pesa' : provider);

const ACTIVE_PART = `ov.status NOT IN ('REJECTED', 'CANCELLED')`;

const BASE = `
  SELECT o.id, o.order_number, o.status, o.payment_status, o.placed_at, o.updated_at, o.settled_at, o.pricing_version,
         o.items_subtotal_cents, o.discount_cents, o.delivery_fee_cents, o.service_fee_cents, o.total_cents,
         o.customer_id, cu.full_name AS customer_name,
         p.id AS payment_id, p.provider, p.method, p.provider_receipt, p.status AS pay_status, p.confirmed_at,
         d.id AS delivery_id, d.current_rider_id, ru.full_name AS rider_name,
         coalesce(d.rider_share_bps, 0) AS rider_share_bps, coalesce(d.rider_earning_cents, 0) AS rider_earning_cents,
         parts.shops, parts.shop_ids, coalesce(parts.commission_cents, 0) AS commission_cents,
         coalesce(parts.payout_cents, 0) AS payout_cents, parts.rates,
         coalesce(adj.vendor_delta, 0) AS vendor_delta, coalesce(adj.rider_delta, 0) AS rider_delta,
         coalesce(adj.n, 0) AS adjustments, adj.last_at AS adjusted_at, adj.last_by AS adjusted_by,
         coalesce(rf.refunded, 0) AS refunded_cents, rf.open AS refunds_open, rf.failed AS refunds_failed
    FROM orders o
    JOIN users cu ON cu.id = o.customer_id
    JOIN LATERAL (
      SELECT * FROM payments x WHERE x.order_id = o.id
       ORDER BY (x.status IN ('SUCCESSFUL', 'PARTIALLY_REFUNDED', 'REFUNDED')) DESC, x.created_at DESC LIMIT 1
    ) p ON true
    LEFT JOIN deliveries d ON d.order_id = o.id
    LEFT JOIN users ru ON ru.id = d.current_rider_id
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'county', co.name) ORDER BY ov.created_at) AS shops,
             array_agg(ov.shop_id) AS shop_ids,
             sum(ov.commission_cents) FILTER (WHERE ${ACTIVE_PART}) AS commission_cents,
             sum(ov.vendor_payout_cents) FILTER (WHERE ${ACTIVE_PART}) AS payout_cents,
             array_agg(DISTINCT ov.commission_bps::int) AS rates
        FROM order_vendors ov JOIN shops s ON s.id = ov.shop_id LEFT JOIN counties co ON co.id = s.county_id
       WHERE ov.order_id = o.id
    ) parts ON true
    LEFT JOIN LATERAL (
      SELECT sum((a.details->>'differenceCents')::bigint) FILTER (WHERE a.kind = 'VENDOR_COMMISSION' AND a.status = 'COMPLETED') AS vendor_delta,
             sum((a.details->>'differenceCents')::bigint) FILTER (WHERE a.kind = 'RIDER_EARNING' AND a.status = 'COMPLETED') AS rider_delta,
             count(*) AS n,
             max(coalesce(a.completed_at, a.requested_at)) AS last_at,
             (SELECT u.full_name FROM financial_adjustments a2 JOIN users u ON u.id = coalesce(a2.decided_by, a2.requested_by)
               WHERE a2.order_id = o.id ORDER BY coalesce(a2.completed_at, a2.requested_at) DESC LIMIT 1) AS last_by
        FROM financial_adjustments a WHERE a.order_id = o.id
    ) adj ON true
    LEFT JOIN LATERAL (
      SELECT sum(r.amount_cents) FILTER (WHERE r.status = 'COMPLETED') AS refunded,
             count(*) FILTER (WHERE r.status IN ('PENDING', 'PROCESSING')) AS open,
             count(*) FILTER (WHERE r.status = 'FAILED') AS failed
        FROM refunds r WHERE r.payment_id = p.id
    ) rf ON true`;

// AfriCart revenue for an order with corrections applied (used for sorting and filters).
const REVENUE_SQL = `(x.commission_cents + x.vendor_delta + x.delivery_fee_cents - (x.rider_earning_cents + x.rider_delta) + x.service_fee_cents)`;

function refundStatus(r) {
  if (Number(r.refunds_open) > 0) return 'PENDING';
  if (Number(r.refunds_failed) > 0) return 'FAILED';
  const refunded = Number(r.refunded_cents);
  if (!refunded) return 'NONE';
  return refunded >= Number(r.total_cents) ? 'REFUNDED' : 'PARTIAL';
}

function row(r) {
  const vendorCommission = Number(r.commission_cents) + Number(r.vendor_delta);
  const riderEarning = Number(r.rider_earning_cents) + Number(r.rider_delta);
  const deliveryFee = Number(r.delivery_fee_cents);
  const subtotal = Number(r.items_subtotal_cents);
  return {
    transactionId: r.payment_id,
    orderId: r.id,
    orderNumber: r.order_number,
    customer: { id: r.customer_id, name: r.customer_name },
    shops: r.shops ?? [],
    rider: r.current_rider_id ? { id: r.current_rider_id, name: r.rider_name } : null,
    placedAt: r.placed_at,
    subtotalCents: subtotal,
    discountCents: Number(r.discount_cents),
    deliveryFeeCents: deliveryFee,
    serviceFeeCents: Number(r.service_fee_cents),
    totalCents: Number(r.total_cents),
    vendorCommission: {
      rateBps: subtotal ? Math.round((vendorCommission * 10_000) / subtotal) : 0,
      rates: (r.rates ?? []).filter((x) => x !== null),
      amountCents: vendorCommission,
      originalCents: Number(r.commission_cents),
    },
    riderCommission: {
      // AfriCart's share of the delivery fee; the rider keeps the rest.
      africartShareBps: 10_000 - Number(r.rider_share_bps),
      amountCents: deliveryFee - riderEarning,
    },
    vendorPayableCents: Number(r.payout_cents) - Number(r.vendor_delta),
    riderPayableCents: riderEarning,
    africartRevenueCents: vendorCommission + deliveryFee - riderEarning + Number(r.service_fee_cents),
    revenueStatus: r.settled_at
      ? 'CONFIRMED'
      : ['SUCCESSFUL', 'PARTIALLY_REFUNDED'].includes(r.pay_status)
        ? 'PENDING'
        : 'NONE',
    payment: {
      method: methodLabel(r.provider),
      // Only the provider's receipt number is shown (no phone numbers or credentials).
      reference: r.provider_receipt,
      status: r.pay_status,
    },
    orderStatus: r.status,
    paymentStatus: r.payment_status,
    refundStatus: refundStatus(r),
    refundedCents: Number(r.refunded_cents),
    pricingVersion: r.pricing_version,
    adjustments: Number(r.adjustments),
    lastModifiedAt: r.adjusted_at && new Date(r.adjusted_at) > new Date(r.updated_at) ? r.adjusted_at : r.updated_at,
    lastModifiedBy: r.adjusted_by ?? null,
  };
}

function filters(f) {
  const where = [];
  const params = [];
  const add = (sql, v) => {
    params.push(v);
    where.push(sql.replaceAll('?', `$${params.length}`));
  };
  if (f.from) add('x.placed_at >= ?', f.from);
  if (f.to) add('x.placed_at < ?', f.to);
  if (f.status) add('x.status = ?', f.status);
  if (f.paymentStatus) add('x.pay_status = ?', f.paymentStatus);
  if (f.method) add('x.provider = ?', providerFor(f.method));
  if (f.shopId) add('? = ANY (x.shop_ids)', f.shopId);
  if (f.riderId) add('x.current_rider_id = ?', f.riderId);
  if (f.orderNumber) add('x.order_number ILIKE ?', `%${f.orderNumber}%`);
  if (f.transactionId) add('(x.payment_id::text = ? OR x.provider_receipt ILIKE ?)', f.transactionId);
  if (f.commissionBps !== undefined) add('? = ANY (x.rates)', f.commissionBps);
  if (f.refundStatus === 'NONE')
    where.push(
      'coalesce(x.refunded_cents, 0) = 0 AND coalesce(x.refunds_open, 0) = 0 AND coalesce(x.refunds_failed, 0) = 0',
    );
  if (f.refundStatus === 'PENDING') where.push('x.refunds_open > 0');
  if (f.refundStatus === 'FAILED') where.push('x.refunds_failed > 0');
  if (f.refundStatus === 'REFUNDED') where.push('x.refunded_cents > 0');
  if (f.adjusted) where.push('x.adjustments > 0');
  if (f.minTotalCents !== undefined) add('x.total_cents >= ?', f.minTotalCents);
  if (f.maxTotalCents !== undefined) add('x.total_cents <= ?', f.maxTotalCents);
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

const SORTS = {
  placedAt: 'x.placed_at',
  total: 'x.total_cents',
  revenue: REVENUE_SQL,
  commission: '(x.commission_cents + x.vendor_delta)',
};

async function list(f) {
  const { sql, params } = filters(f);
  const order = `${SORTS[f.sort] ?? SORTS.placedAt} ${f.direction === 'asc' ? 'ASC' : 'DESC'}, x.order_number`;
  const { rows } = await db.query(
    `SELECT x.*, count(*) OVER () AS total_rows FROM (${BASE}) x ${sql}
      ORDER BY ${order} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, f.limit, (f.page - 1) * f.limit],
  );
  return {
    items: rows.map(row),
    meta: { page: f.page, limit: f.limit, total: rows.length ? Number(rows[0].total_rows) : 0 },
  };
}

/** Every matching row (for CSV / PDF exports), newest first, capped. */
async function all(f, cap = 20_000) {
  const { sql, params } = filters(f);
  const { rows } = await db.query(
    `SELECT x.* FROM (${BASE}) x ${sql} ORDER BY x.placed_at DESC LIMIT ${cap + 1}`,
    params,
  );
  if (rows.length > cap)
    throw new AppError('EXPORT_TOO_LARGE', `More than ${cap} transactions match. Narrow the dates or filters.`);
  return rows.map(row);
}

/** One order's complete financial breakdown. */
async function detail(orderId) {
  const { rows } = await db.query(`SELECT x.* FROM (${BASE}) x WHERE x.id = $1`, [orderId]);
  if (!rows.length) throw new AppError('NOT_FOUND', 'Transaction not found.');
  const base = row(rows[0]);
  const { rows: snap } = await db.query('SELECT settings_snapshot FROM orders WHERE id = $1', [orderId]);
  const snapshot = snap[0].settings_snapshot ?? {};
  const [parts, payments, refunds, ledgerLines, commissions, adjustments] = await Promise.all([
    db.query(
      `SELECT ov.id, ov.status, ov.subtotal_cents, ov.commission_bps, ov.commission_cents, ov.vendor_payout_cents,
              s.id AS shop_id, s.name AS shop_name, co.name AS county, s.vendor_id,
              (SELECT count(*) FROM order_items oi WHERE oi.order_vendor_id = ov.id) AS items,
              (SELECT coalesce(sum((a.details->>'differenceCents')::bigint), 0) FROM financial_adjustments a
                WHERE a.kind = 'VENDOR_COMMISSION' AND a.target_id = ov.id AND a.status = 'COMPLETED') AS delta
         FROM order_vendors ov JOIN shops s ON s.id = ov.shop_id LEFT JOIN counties co ON co.id = s.county_id
        WHERE ov.order_id = $1 ORDER BY ov.created_at`,
      [orderId],
    ),
    db.query(
      `SELECT id, provider, method, amount_cents, status, provider_receipt, failure_reason, initiated_at, confirmed_at, failed_at
         FROM payments WHERE order_id = $1 ORDER BY created_at`,
      [orderId],
    ),
    db.query(
      `SELECT r.id, r.amount_cents, r.reason, r.status, r.kind, r.provider_reference, r.created_at, r.completed_at, r.failure_reason
         FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = $1 ORDER BY r.created_at`,
      [orderId],
    ),
    db.query(
      `SELECT t.id, t.journal_id, t.line_no, t.direction, t.amount_cents, t.type, t.reference, t.description, t.created_at,
              w.owner_type, ow.full_name AS owner_name, a.reference AS adjustment_reference, t.reverses_id
         FROM transactions t JOIN wallets w ON w.id = t.wallet_id LEFT JOIN users ow ON ow.id = w.owner_id
         LEFT JOIN financial_adjustments a ON a.id = t.adjustment_id
        WHERE t.order_id = $1 ORDER BY t.created_at, t.journal_id, t.line_no`,
      [orderId],
    ),
    db.query(
      `SELECT kind, base_cents, rate_bps, amount_cents, pricing_version, created_at FROM commissions WHERE order_id = $1 ORDER BY created_at, kind`,
      [orderId],
    ),
    db.query(
      `SELECT a.id, a.reference, a.kind, a.category, a.status, a.amount_cents, a.requested_at, a.completed_at, u.full_name AS requested_by
         FROM financial_adjustments a JOIN users u ON u.id = a.requested_by WHERE a.order_id = $1 ORDER BY a.requested_at DESC`,
      [orderId],
    ),
  ]);
  const perShop = Object.fromEntries((snapshot.perShop ?? []).map((p) => [p.shopId, p]));
  return {
    ...base,
    settled: Boolean(rows[0].settled_at),
    settledAt: rows[0].settled_at,
    deliveryId: rows[0].delivery_id,
    pricing: {
      version: snapshot.pricingVersion ?? null,
      rules: snapshot.pricingRules ?? null,
      legacySettings: snapshot.pricingRules ? null : (snapshot.settings ?? null),
      routeKm: snapshot.routeKm ?? null,
      riderShareBps: Number(rows[0].rider_share_bps),
    },
    parts: parts.rows.map((p) => ({
      id: p.id,
      status: p.status,
      shop: { id: p.shop_id, name: p.shop_name, county: p.county },
      vendorId: p.vendor_id,
      items: Number(p.items),
      subtotalCents: Number(p.subtotal_cents),
      bracketBps: perShop[p.shop_id]?.bracketBps ?? null,
      original: {
        commissionBps: p.commission_bps,
        commissionCents: Number(p.commission_cents),
        vendorPayableCents: Number(p.vendor_payout_cents),
      },
      current: {
        commissionCents: Number(p.commission_cents) + Number(p.delta),
        vendorPayableCents: Number(p.vendor_payout_cents) - Number(p.delta),
      },
    })),
    riderEarning: {
      originalCents: Number(rows[0].rider_earning_cents),
      currentCents: Number(rows[0].rider_earning_cents) + Number(rows[0].rider_delta),
    },
    payments: payments.rows.map((p) => ({
      id: p.id,
      method: methodLabel(p.provider),
      amountCents: Number(p.amount_cents),
      status: p.status,
      reference: p.provider_receipt,
      failureReason: p.failure_reason,
      initiatedAt: p.initiated_at,
      confirmedAt: p.confirmed_at,
      failedAt: p.failed_at,
    })),
    refunds: refunds.rows.map((r) => ({
      id: r.id,
      amountCents: Number(r.amount_cents),
      reason: r.reason,
      status: r.status,
      kind: r.kind,
      reference: r.provider_reference,
      createdAt: r.created_at,
      completedAt: r.completed_at,
      failureReason: r.failure_reason,
    })),
    ledger: ledgerLines.rows.map((t) => ({
      id: t.id,
      journalId: t.journal_id,
      line: t.line_no,
      account: t.owner_type,
      owner: t.owner_name,
      direction: t.direction,
      amountCents: Number(t.amount_cents),
      type: t.type,
      reference: t.reference,
      description: t.description,
      adjustmentReference: t.adjustment_reference,
      reversesId: t.reverses_id,
      createdAt: t.created_at,
    })),
    commissions: commissions.rows.map((c) => ({
      kind: c.kind,
      baseCents: Number(c.base_cents),
      rateBps: c.rate_bps,
      amountCents: Number(c.amount_cents),
      pricingVersion: c.pricing_version,
      createdAt: c.created_at,
    })),
    adjustmentHistory: adjustments.rows.map((a) => ({
      id: a.id,
      reference: a.reference,
      kind: a.kind,
      category: a.category,
      status: a.status,
      amountCents: Number(a.amount_cents),
      requestedBy: a.requested_by,
      requestedAt: a.requested_at,
      completedAt: a.completed_at,
    })),
  };
}

// ---- Analytics -----------------------------------------------------------------------------------
const RULES = [
  'Confirmed income = money that reached the AfriCart revenue account in the ledger in the period (commissions, AfriCart’s share of delivery fees and service fees at settlement after delivery, revenue adjustments), minus refunds AfriCart paid after delivery.',
  'Pending revenue = the commission and fee share of paid orders that are not delivered yet (still in escrow). It is an estimate and is not counted as income.',
  'Unpaid, failed and cancelled orders are never counted as income.',
  'Outstanding settlements = what vendor and rider wallets hold right now (earned, not yet withdrawn).',
  'Manual adjustments = completed corrections and wallet adjustments in the period; each is a separate ledger journal.',
];

/**
 * @param f { from, to, shopId?, riderId?, method?, status? }
 */
async function summary(f) {
  // Orders in scope (for vendor / rider / method / status filters).
  const orderFilter = [];
  const params = [f.from, f.to];
  const add = (sql, v) => {
    params.push(v);
    orderFilter.push(sql.replaceAll('?', `$${params.length}`));
  };
  if (f.shopId) add('EXISTS (SELECT 1 FROM order_vendors ov WHERE ov.order_id = o.id AND ov.shop_id = ?)', f.shopId);
  if (f.riderId)
    add('EXISTS (SELECT 1 FROM deliveries d WHERE d.order_id = o.id AND d.current_rider_id = ?)', f.riderId);
  if (f.method)
    add('EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.provider = ?)', providerFor(f.method));
  if (f.status) add('o.status = ?', f.status);
  const scoped = orderFilter.length > 0;
  const inScope = scoped ? `AND t.order_id IN (SELECT o.id FROM orders o WHERE ${orderFilter.join(' AND ')})` : '';
  const orderWhere = scoped ? `AND ${orderFilter.join(' AND ')}` : '';

  const { rows: revenue } = await db.query(
    `SELECT t.type, sum(CASE t.direction WHEN 'CREDIT' THEN t.amount_cents ELSE -t.amount_cents END) AS cents
       FROM transactions t JOIN wallets w ON w.id = t.wallet_id AND w.owner_type = 'PLATFORM_REVENUE'
      WHERE t.created_at >= $1 AND t.created_at < $2 ${inScope}
      GROUP BY t.type`,
    params,
  );
  const rev = Object.fromEntries(revenue.map((r) => [r.type, Number(r.cents)]));

  const { rows: orders } = await db.query(
    `SELECT
       coalesce(sum(o.total_cents) FILTER (WHERE o.settled_at IS NOT NULL), 0) AS completed_value,
       count(*) FILTER (WHERE o.settled_at IS NOT NULL) AS completed_orders,
       coalesce(sum(o.delivery_fee_cents) FILTER (WHERE o.settled_at IS NOT NULL), 0) AS delivery_fees,
       coalesce(sum(d.rider_earning_cents) FILTER (WHERE o.settled_at IS NOT NULL), 0) AS rider_earnings,
       -- paid, not yet delivered: AfriCart's expected share (estimate)
       coalesce(sum((SELECT coalesce(sum(ov.commission_cents), 0) FROM order_vendors ov WHERE ov.order_id = o.id AND ov.status NOT IN ('REJECTED', 'CANCELLED'))
                    + o.delivery_fee_cents - coalesce(d.rider_earning_cents, 0) + o.service_fee_cents)
                FILTER (WHERE o.settled_at IS NULL AND o.payment_status IN ('SUCCESSFUL', 'PARTIALLY_REFUNDED')
                          AND o.status NOT IN ('CANCELLED', 'DELIVERED')), 0) AS pending_revenue,
       count(*) FILTER (WHERE o.settled_at IS NULL AND o.payment_status IN ('SUCCESSFUL', 'PARTIALLY_REFUNDED')
                          AND o.status NOT IN ('CANCELLED', 'DELIVERED')) AS pending_orders
       FROM orders o LEFT JOIN deliveries d ON d.order_id = o.id
      WHERE o.placed_at >= $1 AND o.placed_at < $2 ${orderWhere}`,
    params,
  );
  const o = orders[0];

  const refundScope = scoped ? `AND p.order_id IN (SELECT o.id FROM orders o WHERE ${orderFilter.join(' AND ')})` : '';
  const { rows: refunds } = await db.query(
    `SELECT r.status, count(*) AS n, coalesce(sum(r.amount_cents), 0) AS cents
       FROM refunds r JOIN payments p ON p.id = r.payment_id
      WHERE r.created_at >= $1 AND r.created_at < $2 ${refundScope} GROUP BY r.status`,
    params,
  );
  const ref = Object.fromEntries(refunds.map((r) => [r.status, { count: Number(r.n), cents: Number(r.cents) }]));

  const { rows: failed } = await db.query(
    `SELECT
       (SELECT count(*) FROM payments p WHERE p.status = 'FAILED' AND p.created_at >= $1 AND p.created_at < $2) AS payments_n,
       (SELECT coalesce(sum(amount_cents), 0) FROM payments p WHERE p.status = 'FAILED' AND p.created_at >= $1 AND p.created_at < $2) AS payments_cents,
       (SELECT count(*) FROM withdrawals w WHERE w.status = 'FAILED' AND w.created_at >= $1 AND w.created_at < $2) AS payouts_n,
       (SELECT coalesce(sum(amount_cents), 0) FROM withdrawals w WHERE w.status = 'FAILED' AND w.created_at >= $1 AND w.created_at < $2) AS payouts_cents`,
    [f.from, f.to],
  );

  const { rows: wallets } = await db.query(
    `SELECT owner_type, coalesce(sum(balance_cents), 0) AS cents, count(*) FILTER (WHERE balance_cents < 0) AS negative
       FROM wallets WHERE owner_type IN ('VENDOR', 'RIDER') GROUP BY owner_type`,
  );
  const wal = Object.fromEntries(
    wallets.map((w) => [w.owner_type, { cents: Number(w.cents), negative: Number(w.negative) }]),
  );

  const { rows: adjustments } = await db.query(
    `SELECT count(*) AS n, coalesce(sum(abs((details->>'differenceCents')::bigint)), 0) AS gross,
            count(*) FILTER (WHERE status = 'PENDING_APPROVAL') AS waiting
       FROM financial_adjustments WHERE (status = 'COMPLETED' AND completed_at >= $1 AND completed_at < $2) OR status = 'PENDING_APPROVAL'`,
    [f.from, f.to],
  );

  // Card fees AfriCart bears (UPDATE-5): booked on PAYMENT_FEES, not on the revenue account.
  const { rows: fees } = await db.query(
    `SELECT coalesce(sum(CASE t.direction WHEN 'DEBIT' THEN t.amount_cents ELSE -t.amount_cents END), 0) AS cents
       FROM transactions t JOIN wallets w ON w.id = t.wallet_id AND w.owner_type = 'PAYMENT_FEES'
      WHERE t.created_at >= $1 AND t.created_at < $2 ${inScope}`,
    params,
  );
  const paymentFees = Number(fees[0].cents);

  const commission = rev.PLATFORM_COMMISSION ?? 0;
  const deliveryShare = rev.PLATFORM_DELIVERY_SHARE ?? 0;
  const serviceFees = rev.SERVICE_FEE ?? 0;
  const refundsByAfricart = -(rev.REFUND ?? 0); // refunds AfriCart paid after delivery
  const promoDiscounts = -(rev.PROMO_DISCOUNT ?? 0); // AfriCart promo codes (UPDATE-7)
  const net = Object.values(rev).reduce((n, v) => n + v, 0);
  // Corrections, reversals and anything else booked on the revenue account.
  const revenueAdjustments = net - commission - deliveryShare - serviceFees + refundsByAfricart + promoDiscounts;

  return {
    period: { from: f.from, to: f.to },
    rules: RULES,
    confirmed: {
      completedOrders: Number(o.completed_orders),
      completedOrderValueCents: Number(o.completed_value),
      vendorCommissionCents: commission,
      riderCommissionCents: deliveryShare, // AfriCart's share of delivery fees
      serviceFeeCents: serviceFees,
      deliveryFeesCents: Number(o.delivery_fees),
      riderEarningsCents: Number(o.rider_earnings),
      revenueAdjustmentsCents: revenueAdjustments,
      refundsPaidByAfricartCents: refundsByAfricart,
      promoDiscountsPaidByAfricartCents: promoDiscounts,
      netAfricartRevenueCents: net,
      cardFeesCents: paymentFees,
      netAfterCardFeesCents: net - paymentFees,
    },
    pending: { orders: Number(o.pending_orders), estimatedRevenueCents: Number(o.pending_revenue) },
    refunds: {
      completedCents: ref.COMPLETED?.cents ?? 0,
      completed: ref.COMPLETED?.count ?? 0,
      pendingCents: (ref.PENDING?.cents ?? 0) + (ref.PROCESSING?.cents ?? 0),
      pending: (ref.PENDING?.count ?? 0) + (ref.PROCESSING?.count ?? 0),
      failedCents: ref.FAILED?.cents ?? 0,
      failed: ref.FAILED?.count ?? 0,
    },
    outstanding: {
      vendorSettlementsCents: wal.VENDOR?.cents ?? 0,
      riderSettlementsCents: wal.RIDER?.cents ?? 0,
      walletsBelowZero: (wal.VENDOR?.negative ?? 0) + (wal.RIDER?.negative ?? 0),
    },
    adjustments: {
      completed: Number(adjustments[0].n) - Number(adjustments[0].waiting),
      grossCents: Number(adjustments[0].gross),
      waitingForApproval: Number(adjustments[0].waiting),
    },
    failures: {
      payments: Number(failed[0].payments_n),
      paymentsCents: Number(failed[0].payments_cents),
      payouts: Number(failed[0].payouts_n),
      payoutsCents: Number(failed[0].payouts_cents),
    },
    discrepancies: await discrepancies(),
  };
}

/** Things that do not add up and need someone to look at them (always "now", not per period). */
async function discrepancies() {
  const { rows } = await db.query(`
    SELECT 'STUCK_PAYMENT' AS kind, p.order_id AS order_id, o.order_number, p.amount_cents AS cents,
           'Payment still waiting for M-Pesa well after its deadline' AS note
      FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE p.status = 'INITIATED' AND o.payment_due_at < now() - interval '30 minutes'
    UNION ALL
    SELECT 'UNSETTLED_DELIVERY', o.id, o.order_number, o.total_cents, 'Delivered and paid, but never settled'
      FROM orders o
     WHERE o.status = 'DELIVERED' AND o.settled_at IS NULL AND o.payment_status IN ('SUCCESSFUL', 'PARTIALLY_REFUNDED')
    UNION ALL
    SELECT 'PROVIDER_MISMATCH', a.order_id, o.order_number, 0, 'M-Pesa and AfriCart disagree about this payment'
      FROM financial_adjustments a LEFT JOIN orders o ON o.id = a.order_id
     WHERE a.kind = 'PAYMENT_RECONCILIATION' AND a.status = 'COMPLETED' AND (a.result #>> '{provider,match}') = 'false'
    UNION ALL
    SELECT 'FAILED_REFUND', p.order_id, o.order_number, r.amount_cents, 'Refund to the customer failed'
      FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = p.order_id WHERE r.status = 'FAILED'
    ORDER BY 1 LIMIT 200`);
  const { rows: ledgerCheck } = await db.query('SELECT coalesce(sum(balance_cents), 0) AS s FROM wallets');
  const items = rows.map((r) => ({
    kind: r.kind,
    orderId: r.order_id,
    orderNumber: r.order_number,
    amountCents: Number(r.cents),
    note: r.note,
  }));
  if (Number(ledgerCheck[0].s) !== 0) {
    items.unshift({
      kind: 'LEDGER_IMBALANCE',
      orderId: null,
      orderNumber: null,
      amountCents: Number(ledgerCheck[0].s),
      note: 'All wallets together do not sum to zero',
    });
  }
  return items;
}

// ---- Financial audit history -----------------------------------------------------------------------
const FINANCE_ACTIONS = `(a.action LIKE ANY (ARRAY['PRICING_RULES_%', 'FINANCE_%', 'REFUND_%', 'WITHDRAWAL_%', 'COMMISSION_%', 'TRANSACTIONS_%']))`;

async function auditHistory({ from, to, action, q, page, limit }, cap = null) {
  const where = [FINANCE_ACTIONS];
  const params = [];
  const add = (sql, v) => {
    params.push(v);
    where.push(sql.replaceAll('?', `$${params.length}`));
  };
  if (from) add('a.created_at >= ?', from);
  if (to) add('a.created_at < ?', to);
  if (action) add('a.action = ?', action);
  if (q) add('(a.actor_name ILIKE ? OR a.target_label ILIKE ? OR a.reason ILIKE ? OR a.target_id ILIKE ?)', `%${q}%`);
  const paging = cap ? `LIMIT ${cap + 1}` : `LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
  const { rows } = await db.query(
    `SELECT a.*, count(*) OVER () AS total_rows FROM audit_logs a WHERE ${where.join(' AND ')}
      ORDER BY a.created_at DESC, a.id DESC ${paging}`,
    cap ? params : [...params, limit, (page - 1) * limit],
  );
  if (cap && rows.length > cap)
    throw new AppError('EXPORT_TOO_LARGE', `More than ${cap} records match. Narrow the dates.`);
  return {
    items: rows.map((a) => ({
      id: a.id,
      at: a.created_at,
      actor: { id: a.actor_user_id, name: a.actor_name, role: a.actor_role },
      action: a.action,
      target: { type: a.target_type, id: a.target_id, label: a.target_label },
      previous: a.previous_value,
      next: a.new_value,
      reason: a.reason,
      ip: a.ip,
      requestId: a.request_id,
    })),
    meta: cap ? undefined : { page, limit, total: rows.length ? Number(rows[0].total_rows) : 0 },
  };
}

module.exports = { list, all, detail, summary, auditHistory, RULES };
