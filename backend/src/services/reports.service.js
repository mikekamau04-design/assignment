'use strict';

/**
 * Operational reports for the admin dashboard (Section 40 "Reports"), viewable
 * as a table and downloadable as CSV. CSV downloads are audited.
 *
 *   orders            one row per order (no customer names or contact details)
 *   shop-sales        one row per shop: orders, sales, commission, payouts, declines, rating
 *   rider-deliveries  one row per rider: deliveries, failures, earnings, average delivery time, rating
 *
 * Money is reported in KES (2 decimals) in CSV and in cents in JSON.
 */

const db = require('../config/database');
const audit = require('./audit.service');
const AppError = require('../utils/AppError');
const { toCsv } = require('../utils/csv');

const MAX_ROWS = 50_000;
const kes = (cents) => (cents === null || cents === undefined ? null : (Number(cents) / 100).toFixed(2));

const REPORTS = {
  orders: {
    title: 'Orders',
    sql: `
      SELECT o.order_number, o.placed_at, o.status::text, o.payment_status::text, c.name AS county,
             (SELECT count(*) FROM order_vendors ov WHERE ov.order_id = o.id)::int AS shops,
             o.items_subtotal_cents, o.delivery_fee_cents, o.service_fee_cents, o.total_cents, o.delivered_at
        FROM orders o JOIN counties c ON c.id = o.delivery_county_id
       WHERE o.placed_at >= $1 AND o.placed_at < $2 AND ($3::smallint IS NULL OR o.delivery_county_id = $3)
       ORDER BY o.placed_at`,
    columns: [
      ['order_number', 'Order'],
      ['placed_at', 'Placed at'],
      ['status', 'Status'],
      ['payment_status', 'Payment'],
      ['county', 'County'],
      ['shops', 'Shops'],
      ['items_subtotal_cents', 'Items (KES)', kes],
      ['delivery_fee_cents', 'Delivery fee (KES)', kes],
      ['service_fee_cents', 'Service fee (KES)', kes],
      ['total_cents', 'Total (KES)', kes],
      ['delivered_at', 'Delivered at'],
    ],
  },
  'shop-sales': {
    title: 'Shop sales',
    sql: `
      SELECT s.name::text AS shop, c.name AS county, v.account_status::text AS vendor_status,
             count(ov.id)::int AS orders,
             count(ov.id) FILTER (WHERE ov.status = 'PICKED_UP')::int AS fulfilled,
             count(ov.id) FILTER (WHERE ov.status IN ('REJECTED', 'CANCELLED'))::int AS declined_or_cancelled,
             coalesce(sum(ov.subtotal_cents) FILTER (WHERE ov.status = 'PICKED_UP'), 0)::bigint AS sales_cents,
             coalesce(sum(ov.commission_cents) FILTER (WHERE ov.status = 'PICKED_UP'), 0)::bigint AS commission_cents,
             coalesce(sum(ov.vendor_payout_cents) FILTER (WHERE ov.status = 'PICKED_UP'), 0)::bigint AS payout_cents,
             s.rating_avg::float8 AS rating, s.rating_count
        FROM shops s
        JOIN vendors v ON v.user_id = s.vendor_id
        JOIN counties c ON c.id = s.county_id
        LEFT JOIN order_vendors ov ON ov.shop_id = s.id
         AND EXISTS (SELECT 1 FROM orders o WHERE o.id = ov.order_id AND o.placed_at >= $1 AND o.placed_at < $2
                       AND o.payment_status IN ('SUCCESSFUL', 'REFUNDED'))
       WHERE s.deleted_at IS NULL AND ($3::smallint IS NULL OR s.county_id = $3)
       GROUP BY s.id, s.name, c.name, v.account_status
       ORDER BY sales_cents DESC, s.name`,
    columns: [
      ['shop', 'Shop'],
      ['county', 'County'],
      ['vendor_status', 'Vendor status'],
      ['orders', 'Orders'],
      ['fulfilled', 'Fulfilled'],
      ['declined_or_cancelled', 'Declined / cancelled'],
      ['sales_cents', 'Sales (KES)', kes],
      ['commission_cents', 'Commission (KES)', kes],
      ['payout_cents', 'Vendor payout (KES)', kes],
      ['rating', 'Rating'],
      ['rating_count', 'Ratings'],
    ],
  },
  'rider-deliveries': {
    title: 'Rider deliveries',
    sql: `
      SELECT u.full_name AS rider, r.vehicle_type::text AS vehicle, r.account_status::text AS status,
             count(d.id) FILTER (WHERE d.status = 'DELIVERED')::int AS delivered,
             count(d.id) FILTER (WHERE d.status = 'FAILED')::int AS failed,
             coalesce(sum(d.rider_earning_cents) FILTER (WHERE d.status = 'DELIVERED'), 0)::bigint AS earnings_cents,
             round(avg(extract(epoch FROM d.delivered_at - d.assigned_at) / 60)
                   FILTER (WHERE d.status = 'DELIVERED' AND d.assigned_at IS NOT NULL))::int AS avg_minutes,
             r.rating_avg::float8 AS rating, r.rating_count
        FROM riders r
        JOIN users u ON u.id = r.user_id
        LEFT JOIN deliveries d ON d.current_rider_id = r.user_id AND d.created_at >= $1 AND d.created_at < $2
       WHERE ($3::smallint IS NULL OR EXISTS (SELECT 1 FROM orders o WHERE o.id = d.order_id AND o.delivery_county_id = $3))
       GROUP BY r.user_id, u.full_name, r.vehicle_type, r.account_status
      HAVING $3::smallint IS NULL OR count(d.id) > 0
       ORDER BY delivered DESC, u.full_name`,
    columns: [
      ['rider', 'Rider'],
      ['vehicle', 'Vehicle'],
      ['status', 'Status'],
      ['delivered', 'Delivered'],
      ['failed', 'Failed'],
      ['earnings_cents', 'Earnings (KES)', kes],
      ['avg_minutes', 'Avg. minutes (assigned → delivered)'],
      ['rating', 'Rating'],
      ['rating_count', 'Ratings'],
    ],
  },
};

const TYPES = Object.keys(REPORTS);

function range({ from, to }) {
  const end = to ? new Date(to) : new Date();
  const start = from ? new Date(from) : new Date(end.getTime() - 30 * 86_400_000);
  if (start >= end) throw new AppError('VALIDATION_ERROR', 'The start date must be before the end date.');
  return { start, end };
}

async function rowsOf(type, query) {
  const report = REPORTS[type];
  const { start, end } = range(query);
  const { rows } = await db.query(`${report.sql} LIMIT ${MAX_ROWS + 1}`, [start, end, query.countyId ?? null]);
  if (rows.length > MAX_ROWS) {
    throw new AppError('VALIDATION_ERROR', `More than ${MAX_ROWS} rows. Narrow the date range.`);
  }
  return { report, rows, start, end };
}

async function run(type, query) {
  const { report, rows, start, end } = await rowsOf(type, query);
  return {
    type,
    title: report.title,
    from: start.toISOString(),
    to: end.toISOString(),
    columns: report.columns.map(([key, label]) => ({ key, label, money: key.endsWith('_cents') })),
    rows,
  };
}

async function csv(type, query, auth, ctx) {
  const { report, rows, start, end } = await rowsOf(type, query);
  const body = toCsv(
    report.columns.map(([, label]) => label),
    rows.map((r) => report.columns.map(([key, , fmt]) => (fmt ? fmt(r[key]) : r[key]))),
  );
  await db.withTransaction(async (c) =>
    audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'REPORT_EXPORTED',
      targetType: 'REPORT',
      targetId: type,
      targetLabel: `${report.title}: ${rows.length} rows`,
      next: { from: start.toISOString(), to: end.toISOString(), countyId: query.countyId ?? null, rows: rows.length },
      ctx,
    }),
  );
  return body;
}

module.exports = { run, csv, TYPES };
