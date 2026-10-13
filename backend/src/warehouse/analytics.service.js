'use strict';

/**
 * Data & Intelligence (Section 54): analytics for the Super Admin, read ONLY from
 * the warehouse (schema dw), never from the application tables.
 *
 * Every dataset is labelled (Section 54.3):
 *   AGGREGATED   counts and sums of recorded events
 *   CALCULATED   rates, averages, shares, scores computed from them
 *   ESTIMATE     a projection, with the method stated; never presented as fact
 *
 * Privacy: customers are pseudonymous keys; breakdowns that count customers
 * suppress groups smaller than SMALL_GROUP so no individual can be singled out.
 * Pattern-mining results describe orders and products, never named people.
 */

const warehouse = require('./db');
const config = require('../config');
const AppError = require('../utils/AppError');

const SMALL_GROUP = 5;

// ---- Dates and filters -------------------------------------------------------------------------
const pad = (n) => String(n).padStart(2, '0');
const isoDay = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const keyOf = (iso) => Number(iso.replace(/-/g, ''));
const nairobiToday = () => isoDay(new Date(Date.now() + 3 * 3_600_000));
const addDays = (iso, n) => isoDay(new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000));
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Normalised filters: inclusive Nairobi dates (default: last 30 days) and the previous period of equal length. */
function normalise(q) {
  const to = q.to || nairobiToday();
  const from = q.from || addDays(to, -29);
  if (from > to) throw new AppError('VALIDATION_ERROR', 'The start date must be on or before the end date.');
  const days = daysBetween(from, to) + 1;
  if (days > 731) throw new AppError('VALIDATION_ERROR', 'Choose a period of two years or less.');
  const prevTo = addDays(from, -1);
  return {
    ...q,
    from,
    to,
    days,
    fromKey: keyOf(from),
    toKey: keyOf(to),
    prevFromKey: keyOf(addDays(prevTo, -(days - 1))),
    prevToKey: keyOf(prevTo),
  };
}

/** Collects query parameters and returns their $n placeholders. */
class Params {
  constructor() {
    this.values = [];
  }
  add(v) {
    this.values.push(v);
    return `$${this.values.length}`;
  }
}

/** WHERE conditions for fact_orders (alias o), honouring every filter that applies to orders. */
function orderConditions(f, p, { prev = false } = {}) {
  const c = [
    `o.date_key BETWEEN ${p.add(prev ? f.prevFromKey : f.fromKey)} AND ${p.add(prev ? f.prevToKey : f.toKey)}`,
  ];
  if (f.countyId) c.push(`o.county_id = ${p.add(f.countyId)}`);
  if (f.subCountyId) c.push(`o.sub_county_id = ${p.add(f.subCountyId)}`);
  if (f.status) c.push(`o.status = ${p.add(f.status)}`);
  if (f.shopId)
    c.push(
      `EXISTS (SELECT 1 FROM dw.fact_order_parts x WHERE x.order_id = o.order_id AND x.shop_id = ${p.add(f.shopId)})`,
    );
  if (f.categoryId)
    c.push(
      `EXISTS (SELECT 1 FROM dw.fact_order_items x WHERE x.order_id = o.order_id AND x.category_id = ${p.add(f.categoryId)})`,
    );
  if (f.productId)
    c.push(
      `EXISTS (SELECT 1 FROM dw.fact_order_items x WHERE x.order_id = o.order_id AND x.product_id = ${p.add(f.productId)})`,
    );
  if (f.riderId)
    c.push(
      `EXISTS (SELECT 1 FROM dw.fact_deliveries x WHERE x.order_id = o.order_id AND x.rider_id = ${p.add(f.riderId)})`,
    );
  return c.join(' AND ');
}

/** WHERE conditions for fact_order_items (alias i). */
function itemConditions(f, p) {
  const c = [`i.date_key BETWEEN ${p.add(f.fromKey)} AND ${p.add(f.toKey)}`, 'i.is_paid'];
  if (f.countyId) c.push(`i.county_id = ${p.add(f.countyId)}`);
  if (f.shopId) c.push(`i.shop_id = ${p.add(f.shopId)}`);
  if (f.categoryId) c.push(`i.category_id = ${p.add(f.categoryId)}`);
  if (f.productId) c.push(`i.product_id = ${p.add(f.productId)}`);
  if (f.subCountyId || f.status || f.riderId) {
    const o = new Params();
    o.values = p.values;
    c.push(`EXISTS (SELECT 1 FROM dw.fact_orders o WHERE o.order_id = i.order_id AND ${orderConditions(f, o)})`);
  }
  return c.join(' AND ');
}

function deliveryConditions(f, p) {
  const c = [`d.date_key BETWEEN ${p.add(f.fromKey)} AND ${p.add(f.toKey)}`];
  if (f.countyId) c.push(`d.county_id = ${p.add(f.countyId)}`);
  if (f.riderId) c.push(`d.rider_id = ${p.add(f.riderId)}`);
  if (f.shopId)
    c.push(
      `EXISTS (SELECT 1 FROM dw.fact_order_parts x WHERE x.order_id = d.order_id AND x.shop_id = ${p.add(f.shopId)})`,
    );
  return c.join(' AND ');
}

async function rows(sql, params) {
  return (await warehouse.query(sql, params)).rows;
}

const ds = (dataClass, data, extra = {}) => ({ class: dataClass, data, ...extra });
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const change = (now, before) => (before ? Math.round(((now - before) / before) * 1000) / 10 : null);

/** Hides counts of people below SMALL_GROUP (a small group could identify someone). */
const suppress = (list, field) =>
  list.map((r) => (r[field] > 0 && r[field] < SMALL_GROUP ? { ...r, [field]: null, suppressed: field } : r));

// ---- Sections --------------------------------------------------------------------------------------
async function kpis(f, prev) {
  const p = new Params();
  const [o] = await rows(
    `SELECT count(*) FILTER (WHERE o.is_paid)::int AS paid_orders,
            coalesce(sum(o.total_cents) FILTER (WHERE o.is_paid), 0)::bigint AS gross_cents,
            coalesce(sum(o.refunded_cents), 0)::bigint AS refunded_cents,
            count(DISTINCT o.customer_key) FILTER (WHERE o.is_paid)::int AS active_customers,
            count(*) FILTER (WHERE o.status = 'DELIVERED')::int AS delivered,
            count(*) FILTER (WHERE o.status IN ('CANCELLED', 'FAILED', 'REFUNDED'))::int AS not_completed,
            round(avg(o.minutes_to_deliver) FILTER (WHERE o.status = 'DELIVERED'))::int AS avg_minutes_to_deliver
       FROM dw.fact_orders o WHERE ${orderConditions(f, p, { prev })}`,
    p.values,
  );
  const r = new Params();
  const dates = [r.add(prev ? f.prevFromKey : f.fromKey), r.add(prev ? f.prevToKey : f.toKey)];
  const [rev] = await rows(
    `SELECT coalesce(sum(amount_cents) FILTER (WHERE wallet_type = 'PLATFORM_REVENUE' AND direction = 'CREDIT'
                                                 AND entry_type IN ('PLATFORM_COMMISSION', 'PLATFORM_DELIVERY_SHARE', 'SERVICE_FEE')), 0)::bigint AS revenue
       FROM dw.fact_ledger_daily WHERE date_key BETWEEN ${dates[0]} AND ${dates[1]}`,
    r.values,
  );
  const reg = new Params();
  const regDates = [reg.add(prev ? f.prevFromKey : f.fromKey), reg.add(prev ? f.prevToKey : f.toKey)];
  const [newCustomers] = await rows(
    `SELECT coalesce(sum(registrations), 0)::int AS n FROM dw.fact_registrations_daily
      WHERE role = 'CUSTOMER' AND date_key BETWEEN ${regDates[0]} AND ${regDates[1]}
        ${f.countyId ? `AND county_id = ${reg.add(f.countyId)}` : ''}`,
    reg.values,
  );
  return {
    paidOrders: o.paid_orders,
    grossSalesCents: o.gross_cents,
    averageOrderValueCents: o.paid_orders ? Math.round(o.gross_cents / o.paid_orders) : null,
    platformRevenueCents: rev.revenue,
    refundedCents: o.refunded_cents,
    activeCustomers: o.active_customers,
    newCustomers: newCustomers.n,
    completionRate: pct(o.delivered, o.delivered + o.not_completed),
    averageMinutesToDeliver: o.avg_minutes_to_deliver,
  };
}

async function dailyOrders(f) {
  const p = new Params();
  return rows(
    `SELECT dd.date::text AS day, count(o.order_id) FILTER (WHERE o.is_paid)::int AS orders,
            coalesce(sum(o.total_cents) FILTER (WHERE o.is_paid), 0)::bigint AS gross_cents
       FROM dw.dim_date dd
       LEFT JOIN dw.fact_orders o ON o.date_key = dd.date_key AND ${orderConditions(f, p)}
      WHERE dd.date_key BETWEEN ${p.add(f.fromKey)} AND ${p.add(f.toKey)}
      GROUP BY dd.date ORDER BY dd.date`,
    p.values,
  );
}

/**
 * ESTIMATE: next 7 days of paid orders. Method: average of the last 28 days for the same
 * weekday (seasonal naive), with the observed spread as a range. Stated with the result.
 */
async function forecast(f) {
  const p = new Params();
  const history = await rows(
    `SELECT dd.date::text AS day, dd.day_of_week, count(o.order_id) FILTER (WHERE o.is_paid)::int AS orders
       FROM dw.dim_date dd
       LEFT JOIN dw.fact_orders o ON o.date_key = dd.date_key AND ${orderConditions({ ...f, fromKey: keyOf(addDays(f.to, -27)) }, p)}
      WHERE dd.date_key BETWEEN ${p.add(keyOf(addDays(f.to, -27)))} AND ${p.add(f.toKey)}
      GROUP BY dd.date, dd.day_of_week ORDER BY dd.date`,
    p.values,
  );
  const byDow = {};
  for (const h of history) (byDow[h.day_of_week] ||= []).push(h.orders);
  const out = [];
  for (let i = 1; i <= 7; i += 1) {
    const day = addDays(f.to, i);
    const dow = ((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
    const xs = byDow[dow] || [0];
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    out.push({ day, expected: Math.round(mean * 10) / 10, low: Math.min(...xs), high: Math.max(...xs) });
  }
  return ds('ESTIMATE', out, {
    method:
      'Average of the same weekday over the previous 4 weeks; range = lowest and highest of those days. A projection, not a fact.',
  });
}

async function overview(f) {
  const [now, before] = await Promise.all([kpis(f, false), kpis(f, true)]);
  const changes = Object.fromEntries(
    Object.keys(now).map((k) => [k, typeof now[k] === 'number' ? change(now[k], before[k]) : null]),
  );
  return {
    kpis: ds('CALCULATED', now, { previous: before, changePercent: changes }),
    daily: ds('AGGREGATED', await dailyOrders(f)),
    forecast: await forecast(f),
  };
}

async function customers(f) {
  const p1 = new Params();
  const registrations = await rows(
    `SELECT dd.date::text AS day, coalesce(sum(r.registrations), 0)::int AS registrations
       FROM dw.dim_date dd LEFT JOIN dw.fact_registrations_daily r ON r.date_key = dd.date_key AND r.role = 'CUSTOMER'
         ${f.countyId ? `AND r.county_id = ${p1.add(f.countyId)}` : ''}
      WHERE dd.date_key BETWEEN ${p1.add(f.fromKey)} AND ${p1.add(f.toKey)}
      GROUP BY dd.date ORDER BY dd.date`,
    p1.values,
  );
  const p2 = new Params();
  const frequency = await rows(
    `WITH per AS (SELECT o.customer_key, count(*) AS n FROM dw.fact_orders o WHERE o.is_paid AND ${orderConditions(f, p2)} GROUP BY 1)
     SELECT bucket, count(*)::int AS customers FROM (
       SELECT CASE WHEN n = 1 THEN '1 order' WHEN n = 2 THEN '2 orders' WHEN n <= 5 THEN '3-5 orders' ELSE '6+ orders' END AS bucket,
              CASE WHEN n = 1 THEN 1 WHEN n = 2 THEN 2 WHEN n <= 5 THEN 3 ELSE 4 END AS ord
         FROM per) x GROUP BY bucket, ord ORDER BY ord`,
    p2.values,
  );
  // Cohort retention: of the customers whose FIRST paid order was in month M, the share who ordered again in M+1..M+3.
  const p3 = new Params();
  const cohorts = await rows(
    `WITH firsts AS (
       SELECT customer_key, date_trunc('month', min(placed_at AT TIME ZONE 'Africa/Nairobi'))::date AS cohort
         FROM dw.fact_orders WHERE is_paid ${f.countyId ? `AND county_id = ${p3.add(f.countyId)}` : ''} GROUP BY 1),
     activity AS (
       SELECT DISTINCT o.customer_key, date_trunc('month', o.placed_at AT TIME ZONE 'Africa/Nairobi')::date AS month
         FROM dw.fact_orders o WHERE o.is_paid)
     SELECT f.cohort::text AS cohort, count(DISTINCT f.customer_key)::int AS customers,
            count(DISTINCT a1.customer_key)::int AS m1, count(DISTINCT a2.customer_key)::int AS m2, count(DISTINCT a3.customer_key)::int AS m3
       FROM firsts f
       LEFT JOIN activity a1 ON a1.customer_key = f.customer_key AND a1.month = (f.cohort + interval '1 month')::date
       LEFT JOIN activity a2 ON a2.customer_key = f.customer_key AND a2.month = (f.cohort + interval '2 months')::date
       LEFT JOIN activity a3 ON a3.customer_key = f.customer_key AND a3.month = (f.cohort + interval '3 months')::date
      WHERE f.cohort >= date_trunc('month', ${p3.add(f.from)}::date - interval '5 months')
      GROUP BY f.cohort ORDER BY f.cohort`,
    p3.values,
  );
  const p4 = new Params();
  const byCounty = await rows(
    `SELECT c.county_id, dc.name, count(*)::int AS customers
       FROM dw.dim_customer c JOIN dw.dim_county dc ON dc.county_id = c.county_id
      ${f.countyId ? `WHERE c.county_id = ${p4.add(f.countyId)}` : ''}
      GROUP BY c.county_id, dc.name ORDER BY customers DESC`,
    p4.values,
  );
  const p5 = new Params();
  const bySubCounty = f.countyId
    ? await rows(
        `SELECT s.sub_county_id, s.name, count(*)::int AS customers
           FROM dw.dim_customer c JOIN dw.dim_sub_county s ON s.sub_county_id = c.sub_county_id
          WHERE c.county_id = ${p5.add(f.countyId)} GROUP BY s.sub_county_id, s.name ORDER BY customers DESC`,
        p5.values,
      )
    : [];
  return {
    registrations: ds('AGGREGATED', registrations),
    orderFrequency: ds('AGGREGATED', suppress(frequency, 'customers'), {
      note: 'Customers grouped by paid orders in the period.',
    }),
    retention: ds(
      'CALCULATED',
      cohorts.map((c) => ({
        ...c,
        m1Rate: pct(c.m1, c.customers),
        m2Rate: pct(c.m2, c.customers),
        m3Rate: pct(c.m3, c.customers),
      })),
      { note: 'Share of each month’s new buyers who bought again 1, 2 and 3 months later.' },
    ),
    byCounty: ds('AGGREGATED', suppress(byCounty, 'customers')),
    bySubCounty: ds('AGGREGATED', suppress(bySubCounty, 'customers'), {
      note: `Groups under ${SMALL_GROUP} customers are hidden for privacy.`,
    }),
  };
}

async function vendors(f) {
  const p = new Params();
  const conds = [`pt.date_key BETWEEN ${p.add(f.fromKey)} AND ${p.add(f.toKey)}`, 'pt.is_paid'];
  if (f.countyId) conds.push(`pt.county_id = ${p.add(f.countyId)}`);
  if (f.shopId) conds.push(`pt.shop_id = ${p.add(f.shopId)}`);
  if (f.categoryId) conds.push(`s.category_id = ${p.add(f.categoryId)}`);
  const top = await rows(
    `SELECT s.shop_id, s.name, dc.name AS county, s.rating_avg::float8 AS rating, s.rating_count,
            count(*)::int AS orders,
            count(*) FILTER (WHERE pt.status = 'PICKED_UP')::int AS fulfilled,
            count(*) FILTER (WHERE pt.status IN ('REJECTED', 'CANCELLED'))::int AS declined,
            coalesce(sum(pt.subtotal_cents) FILTER (WHERE pt.status = 'PICKED_UP'), 0)::bigint AS sales_cents,
            coalesce(sum(pt.commission_cents) FILTER (WHERE pt.status = 'PICKED_UP'), 0)::bigint AS commission_cents,
            round(avg(pt.minutes_to_accept))::int AS avg_minutes_to_accept,
            round(avg(pt.minutes_to_ready))::int AS avg_minutes_to_ready
       FROM dw.fact_order_parts pt JOIN dw.dim_shop s ON s.shop_id = pt.shop_id LEFT JOIN dw.dim_county dc ON dc.county_id = s.county_id
      WHERE ${conds.join(' AND ')}
      GROUP BY s.shop_id, s.name, dc.name, s.rating_avg, s.rating_count
      ORDER BY sales_cents DESC LIMIT 25`,
    p.values,
  );
  const p2 = new Params();
  const status = await rows(
    `SELECT vendor_status AS status, count(*)::int AS shops, count(*) FILTER (WHERE is_open)::int AS open_now
       FROM dw.dim_shop ${f.countyId ? `WHERE county_id = ${p2.add(f.countyId)}` : ''} GROUP BY vendor_status ORDER BY shops DESC`,
    p2.values,
  );
  const p3 = new Params();
  const registrations = await rows(
    `SELECT dd.date::text AS day, coalesce(sum(r.registrations), 0)::int AS registrations
       FROM dw.dim_date dd LEFT JOIN dw.fact_registrations_daily r ON r.date_key = dd.date_key AND r.role = 'VENDOR'
         ${f.countyId ? `AND r.county_id = ${p3.add(f.countyId)}` : ''}
      WHERE dd.date_key BETWEEN ${p3.add(f.fromKey)} AND ${p3.add(f.toKey)} GROUP BY dd.date ORDER BY dd.date`,
    p3.values,
  );
  const byCounty = await rows(
    `SELECT dc.name AS county, count(*)::int AS shops, count(*) FILTER (WHERE s.vendor_status = 'ACTIVE')::int AS active
       FROM dw.dim_shop s JOIN dw.dim_county dc ON dc.county_id = s.county_id GROUP BY dc.name ORDER BY shops DESC`,
  );
  return {
    topShops: ds(
      'CALCULATED',
      top.map((t) => ({ ...t, declineRate: pct(t.declined, t.orders) })),
      { note: 'Sales count fulfilled shop orders only; decline rate = declined or cancelled / all.' },
    ),
    statusCounts: ds('AGGREGATED', status),
    registrations: ds('AGGREGATED', registrations),
    byCounty: ds('AGGREGATED', byCounty),
  };
}

async function riders(f) {
  const p = new Params();
  const top = await rows(
    `SELECT r.rider_id, r.display_name, r.vehicle_type, r.rating_avg::float8 AS rating, r.rating_count,
            count(*) FILTER (WHERE d.status = 'DELIVERED')::int AS delivered,
            count(*) FILTER (WHERE d.status = 'FAILED')::int AS failed,
            round(avg(d.minutes_to_collect) FILTER (WHERE d.status = 'DELIVERED'))::int AS avg_minutes_to_collect,
            round(avg(d.minutes_to_deliver) FILTER (WHERE d.status = 'DELIVERED'))::int AS avg_minutes_to_deliver,
            coalesce(sum(d.rider_earning_cents) FILTER (WHERE d.status = 'DELIVERED'), 0)::bigint AS earnings_cents,
            round(avg(d.distance_m) FILTER (WHERE d.status = 'DELIVERED') / 1000.0, 1)::float8 AS avg_km
       FROM dw.fact_deliveries d JOIN dw.dim_rider r ON r.rider_id = d.rider_id
      WHERE ${deliveryConditions(f, p)}
      GROUP BY r.rider_id, r.display_name, r.vehicle_type, r.rating_avg, r.rating_count
      ORDER BY delivered DESC LIMIT 25`,
    p.values,
  );
  const p2 = new Params();
  const daily = await rows(
    `SELECT dd.date::text AS day,
            count(d.delivery_id) FILTER (WHERE d.status = 'DELIVERED')::int AS delivered,
            count(d.delivery_id) FILTER (WHERE d.status = 'FAILED')::int AS failed,
            count(d.delivery_id) FILTER (WHERE d.status = 'CANCELLED')::int AS cancelled
       FROM dw.dim_date dd LEFT JOIN dw.fact_deliveries d ON d.date_key = dd.date_key AND ${deliveryConditions(f, p2)}
      WHERE dd.date_key BETWEEN ${p2.add(f.fromKey)} AND ${p2.add(f.toKey)} GROUP BY dd.date ORDER BY dd.date`,
    p2.values,
  );
  const p3 = new Params();
  const [times] = await rows(
    `SELECT round(avg(minutes_to_assign))::int AS assign, round(avg(minutes_to_collect))::int AS collect,
            round(avg(minutes_to_deliver))::int AS deliver,
            round(percentile_cont(0.9) WITHIN GROUP (ORDER BY minutes_to_deliver))::int AS deliver_p90
       FROM dw.fact_deliveries d WHERE ${deliveryConditions(f, p3)} AND d.status = 'DELIVERED'`,
    p3.values,
  );
  const status = await rows(
    `SELECT status, count(*)::int AS riders FROM dw.dim_rider GROUP BY status ORDER BY riders DESC`,
  );
  const p4 = new Params();
  const geo = await rows(
    `SELECT dc.name AS county, count(*)::int AS deliveries, count(DISTINCT d.rider_id)::int AS riders
       FROM dw.fact_deliveries d JOIN dw.dim_county dc ON dc.county_id = d.county_id
      WHERE ${deliveryConditions(f, p4)} GROUP BY dc.name ORDER BY deliveries DESC`,
    p4.values,
  );
  return {
    topRiders: ds(
      'CALCULATED',
      top.map((t) => ({ ...t, successRate: pct(t.delivered, t.delivered + t.failed) })),
    ),
    daily: ds('AGGREGATED', daily),
    times: ds('CALCULATED', times, {
      note: 'Minutes: created → rider accepted; accepted → all shops collected; accepted → handed over; 90% of deliveries are faster than p90.',
    }),
    statusCounts: ds('AGGREGATED', status),
    byCounty: ds('AGGREGATED', geo),
  };
}

async function orders(f) {
  const grain = { week: 'week_start', month: 'month_start' }[f.granularity] || 'date';
  const p = new Params();
  const series = await rows(
    `SELECT dd.${grain}::text AS period, count(o.order_id) FILTER (WHERE o.is_paid)::int AS orders,
            coalesce(sum(o.total_cents) FILTER (WHERE o.is_paid), 0)::bigint AS gross_cents,
            count(o.order_id) FILTER (WHERE o.status = 'DELIVERED')::int AS completed,
            count(o.order_id) FILTER (WHERE o.status IN ('CANCELLED', 'REFUNDED'))::int AS cancelled,
            count(o.order_id) FILTER (WHERE o.status = 'FAILED')::int AS failed
       FROM dw.dim_date dd LEFT JOIN dw.fact_orders o ON o.date_key = dd.date_key AND ${orderConditions(f, p)}
      WHERE dd.date_key BETWEEN ${p.add(f.fromKey)} AND ${p.add(f.toKey)}
      GROUP BY dd.${grain} ORDER BY dd.${grain}`,
    p.values,
  );
  const p2 = new Params();
  const byStatus = await rows(
    `SELECT o.status, count(*)::int AS orders FROM dw.fact_orders o WHERE ${orderConditions(f, p2)} GROUP BY o.status ORDER BY orders DESC`,
    p2.values,
  );
  const p3 = new Params();
  const byCounty = await rows(
    `SELECT dc.name AS county, count(*)::int AS orders, sum(o.total_cents)::bigint AS gross_cents,
            round(avg(o.total_cents))::bigint AS average_order_cents
       FROM dw.fact_orders o JOIN dw.dim_county dc ON dc.county_id = o.county_id
      WHERE o.is_paid AND ${orderConditions(f, p3)} GROUP BY dc.name ORDER BY orders DESC`,
    p3.values,
  );
  const p4 = new Params();
  const byCategory = await rows(
    `SELECT c.name AS category, count(DISTINCT i.order_id)::int AS orders, sum(i.quantity)::int AS units,
            sum(i.revenue_cents)::bigint AS revenue_cents
       FROM dw.fact_order_items i JOIN dw.dim_category c ON c.category_id = i.category_id
      WHERE ${itemConditions(f, p4)} GROUP BY c.name ORDER BY revenue_cents DESC`,
    p4.values,
  );
  const p5 = new Params();
  const byShop = await rows(
    `SELECT s.name AS shop, count(*)::int AS orders, sum(pt.subtotal_cents)::bigint AS sales_cents
       FROM dw.fact_order_parts pt JOIN dw.dim_shop s ON s.shop_id = pt.shop_id
       JOIN dw.fact_orders o ON o.order_id = pt.order_id
      WHERE pt.is_paid AND ${orderConditions(f, p5)} GROUP BY s.name ORDER BY orders DESC LIMIT 15`,
    p5.values,
  );
  return {
    series: ds(
      'AGGREGATED',
      series.map((s) => ({ ...s, averageOrderCents: s.orders ? Math.round(s.gross_cents / s.orders) : null })),
      { granularity: f.granularity || 'day' },
    ),
    byStatus: ds('AGGREGATED', byStatus),
    byCounty: ds('AGGREGATED', byCounty),
    byCategory: ds('AGGREGATED', byCategory),
    byShop: ds('AGGREGATED', byShop),
  };
}

async function products(f) {
  const p = new Params();
  const best = await rows(
    `SELECT pr.product_id, pr.name, s.name AS shop, c.name AS category, sum(i.quantity)::int AS units,
            sum(i.revenue_cents)::bigint AS revenue_cents, count(DISTINCT i.order_id)::int AS orders
       FROM dw.fact_order_items i JOIN dw.dim_product pr ON pr.product_id = i.product_id
       JOIN dw.dim_shop s ON s.shop_id = pr.shop_id JOIN dw.dim_category c ON c.category_id = pr.category_id
      WHERE ${itemConditions(f, p)} GROUP BY pr.product_id, pr.name, s.name, c.name ORDER BY units DESC LIMIT 25`,
    p.values,
  );
  const p2 = new Params();
  const conds2 = [`pr.status = 'ACTIVE'`];
  if (f.categoryId) conds2.push(`pr.category_id = ${p2.add(f.categoryId)}`);
  if (f.shopId) conds2.push(`pr.shop_id = ${p2.add(f.shopId)}`);
  const sold = new Params();
  sold.values = p2.values;
  const least = await rows(
    `SELECT pr.product_id, pr.name, s.name AS shop, c.name AS category, coalesce(x.units, 0)::int AS units, pr.stock_qty
       FROM dw.dim_product pr JOIN dw.dim_shop s ON s.shop_id = pr.shop_id JOIN dw.dim_category c ON c.category_id = pr.category_id
       LEFT JOIN (SELECT i.product_id, sum(i.quantity) AS units FROM dw.fact_order_items i WHERE ${itemConditions(f, sold)} GROUP BY 1) x
              ON x.product_id = pr.product_id
      WHERE ${conds2.join(' AND ')} ORDER BY units ASC, pr.created_date_key ASC LIMIT 25`,
    p2.values,
  );
  // Conversion: of the views a product page received, how many orders included that product.
  const p3 = new Params();
  const vconds = [`v.date_key BETWEEN ${p3.add(f.fromKey)} AND ${p3.add(f.toKey)}`];
  if (f.countyId) vconds.push(`v.county_id = ${p3.add(f.countyId)}`);
  const sold3 = new Params();
  sold3.values = p3.values;
  const conversion = await rows(
    `SELECT pr.name, s.name AS shop, sum(v.views)::int AS views, coalesce(x.orders, 0)::int AS orders
       FROM dw.fact_product_views_daily v JOIN dw.dim_product pr ON pr.product_id = v.product_id
       JOIN dw.dim_shop s ON s.shop_id = pr.shop_id
       LEFT JOIN (SELECT i.product_id, count(DISTINCT i.order_id) AS orders FROM dw.fact_order_items i
                   WHERE ${itemConditions(f, sold3)} GROUP BY 1) x ON x.product_id = v.product_id
      WHERE ${vconds.join(' AND ')} ${f.categoryId ? `AND pr.category_id = ${p3.add(f.categoryId)}` : ''}
      GROUP BY pr.name, s.name, x.orders HAVING sum(v.views) > 0 ORDER BY views DESC LIMIT 25`,
    p3.values,
  );
  const p4 = new Params();
  const stock = await rows(
    `SELECT dd.date::text AS day, sum(st.stock_units)::bigint AS stock_units, sum(st.out_of_stock)::int AS out_of_stock,
            sum(st.active_products)::int AS active_products
       FROM dw.fact_stock_daily st JOIN dw.dim_date dd ON dd.date_key = st.date_key
      WHERE st.date_key BETWEEN ${p4.add(f.fromKey)} AND ${p4.add(f.toKey)} ${f.categoryId ? `AND st.category_id = ${p4.add(f.categoryId)}` : ''}
      GROUP BY dd.date ORDER BY dd.date`,
    p4.values,
  );
  const p5 = new Params();
  const byCounty = await rows(
    `SELECT DISTINCT ON (dc.name) dc.name AS county, pr.name AS top_product, sum(i.quantity)::int AS units
       FROM dw.fact_order_items i JOIN dw.dim_product pr ON pr.product_id = i.product_id JOIN dw.dim_county dc ON dc.county_id = i.county_id
      WHERE ${itemConditions(f, p5)} GROUP BY dc.name, pr.name ORDER BY dc.name, units DESC`,
    p5.values,
  );
  return {
    mostPurchased: ds('AGGREGATED', best),
    leastPurchased: ds('AGGREGATED', least, { note: 'Active products with the fewest units sold in the period.' }),
    conversion: ds(
      'CALCULATED',
      conversion.map((c) => ({ ...c, conversionRate: pct(c.orders, c.views) })),
      {
        note: 'Orders containing the product ÷ product page views. Views are anonymous counts.',
      },
    ),
    stockTrend: ds('AGGREGATED', stock, {
      note: 'Captured at each warehouse load; days before the first load have no snapshot.',
    }),
    topProductByCounty: ds('AGGREGATED', byCounty),
  };
}

async function categories(f) {
  const query = async (prev) => {
    const p = new Params();
    const g = prev ? { ...f, fromKey: f.prevFromKey, toKey: f.prevToKey } : f;
    return rows(
      `SELECT c.category_id, c.name, count(DISTINCT i.order_id)::int AS orders, sum(i.quantity)::int AS units,
              sum(i.revenue_cents)::bigint AS revenue_cents
         FROM dw.fact_order_items i JOIN dw.dim_category c ON c.category_id = i.category_id
        WHERE ${itemConditions(g, p)} GROUP BY c.category_id, c.name`,
      p.values,
    );
  };
  const [now, before] = await Promise.all([query(false), query(true)]);
  const total = now.reduce((n, r) => n + Number(r.revenue_cents), 0);
  const prevBy = new Map(before.map((r) => [r.category_id, r]));
  return {
    categories: ds(
      'CALCULATED',
      now
        .map((r) => ({
          ...r,
          sharePercent: pct(Number(r.revenue_cents), total),
          growthPercent: change(Number(r.revenue_cents), Number(prevBy.get(r.category_id)?.revenue_cents ?? 0)),
        }))
        .sort((a, b) => Number(b.revenue_cents) - Number(a.revenue_cents)),
      { note: 'Growth compares with the previous period of the same length.' },
    ),
  };
}

async function revenue(f) {
  const p = new Params();
  const ledger = await rows(
    `SELECT dd.date::text AS day,
            coalesce(sum(l.amount_cents) FILTER (WHERE l.wallet_type = 'PLATFORM_REVENUE' AND l.direction = 'CREDIT' AND l.entry_type = 'PLATFORM_COMMISSION'), 0)::bigint AS commission_cents,
            coalesce(sum(l.amount_cents) FILTER (WHERE l.wallet_type = 'PLATFORM_REVENUE' AND l.direction = 'CREDIT' AND l.entry_type = 'PLATFORM_DELIVERY_SHARE'), 0)::bigint AS delivery_share_cents,
            coalesce(sum(l.amount_cents) FILTER (WHERE l.wallet_type = 'PLATFORM_REVENUE' AND l.direction = 'CREDIT' AND l.entry_type = 'SERVICE_FEE'), 0)::bigint AS service_fee_cents,
            coalesce(sum(l.amount_cents) FILTER (WHERE l.wallet_type = 'VENDOR' AND l.direction = 'CREDIT' AND l.entry_type = 'VENDOR_EARNING'), 0)::bigint AS vendor_earnings_cents,
            coalesce(sum(l.amount_cents) FILTER (WHERE l.wallet_type = 'RIDER' AND l.direction = 'CREDIT' AND l.entry_type = 'RIDER_EARNING'), 0)::bigint AS rider_earnings_cents,
            coalesce(sum(l.amount_cents) FILTER (WHERE l.wallet_type = 'CUSTOMER_REFUNDS' AND l.direction = 'DEBIT' AND l.entry_type = 'REFUND'), 0)::bigint AS refunds_paid_cents,
            coalesce(sum(l.amount_cents) FILTER (WHERE l.entry_type = 'WITHDRAWAL' AND l.direction = 'DEBIT'), 0)::bigint AS withdrawals_cents,
            coalesce(sum(l.amount_cents) FILTER (WHERE l.entry_type = 'CUSTOMER_PAYMENT' AND l.direction = 'CREDIT'), 0)::bigint AS customer_payments_cents
       FROM dw.dim_date dd LEFT JOIN dw.fact_ledger_daily l ON l.date_key = dd.date_key
      WHERE dd.date_key BETWEEN ${p.add(f.fromKey)} AND ${p.add(f.toKey)} GROUP BY dd.date ORDER BY dd.date`,
    p.values,
  );
  const totals = {};
  for (const r of ledger)
    for (const [k, v] of Object.entries(r)) if (k !== 'day') totals[k] = (totals[k] || 0) + Number(v);
  const p2 = new Params();
  const payments = await rows(
    `SELECT status, count(*)::int AS attempts, sum(amount_cents)::bigint AS amount_cents
       FROM dw.fact_payments WHERE date_key BETWEEN ${p2.add(f.fromKey)} AND ${p2.add(f.toKey)} GROUP BY status ORDER BY attempts DESC`,
    p2.values,
  );
  const p3 = new Params();
  const failures = await rows(
    `SELECT coalesce(result_code, 'none') AS result_code, count(*)::int AS attempts FROM dw.fact_payments
      WHERE status = 'FAILED' AND date_key BETWEEN ${p3.add(f.fromKey)} AND ${p3.add(f.toKey)} GROUP BY 1 ORDER BY attempts DESC`,
    p3.values,
  );
  const settled = payments.filter((r) => ['SUCCESSFUL', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(r.status));
  const ok = settled.filter((r) => r.status !== 'FAILED').reduce((n, r) => n + r.attempts, 0);
  return {
    totals: ds('AGGREGATED', totals, {
      note: 'From the double-entry ledger. AfriCart revenue = commission + delivery share + service fee.',
    }),
    daily: ds('AGGREGATED', ledger),
    payments: ds('AGGREGATED', payments),
    paymentSuccessRate: ds('CALCULATED', {
      successPercent: pct(
        ok,
        settled.reduce((n, r) => n + r.attempts, 0),
      ),
      attempts: settled.reduce((n, r) => n + r.attempts, 0),
    }),
    failureReasons: ds('AGGREGATED', failures, {
      note: 'M-Pesa result codes: 1032 cancelled by customer, 1 insufficient balance, 1037 not answered.',
    }),
  };
}

async function delivery(f) {
  const p = new Params();
  const heat = await rows(
    `SELECT dd.day_of_week, d.hour_of_day, count(*)::int AS deliveries
       FROM dw.fact_deliveries d JOIN dw.dim_date dd ON dd.date_key = d.date_key
      WHERE ${deliveryConditions(f, p)} GROUP BY 1, 2`,
    p.values,
  );
  const p2 = new Params();
  const stops = await rows(
    `SELECT stops, count(*)::int AS deliveries, round(avg(minutes_to_deliver))::int AS avg_minutes
       FROM dw.fact_deliveries d WHERE ${deliveryConditions(f, p2)} AND d.status = 'DELIVERED' GROUP BY stops ORDER BY stops`,
    p2.values,
  );
  const riderSection = await riders(f);
  return {
    demandByHour: ds('AGGREGATED', heat, {
      note: 'Deliveries created per weekday (1 = Monday) and hour, Nairobi time.',
    }),
    byStops: ds('CALCULATED', stops, {
      note: 'Average minutes from accepting to handing over, by number of shops collected.',
    }),
    times: riderSection.times,
    daily: riderSection.daily,
    byCounty: riderSection.byCounty,
  };
}

async function geography(f) {
  const p = new Params();
  const counties = await rows(
    `SELECT dc.county_id, dc.name, dc.hq_lat, dc.hq_lng, dc.is_active,
            coalesce(o.orders, 0)::int AS orders, coalesce(o.gross_cents, 0)::bigint AS gross_cents,
            coalesce(o.customers, 0)::int AS customers, round(o.avg_minutes)::int AS avg_minutes_to_deliver,
            (SELECT count(*) FROM dw.dim_shop s WHERE s.county_id = dc.county_id AND s.vendor_status = 'ACTIVE')::int AS active_shops
       FROM dw.dim_county dc
       LEFT JOIN (SELECT o.county_id, count(*) AS orders, sum(o.total_cents) AS gross_cents,
                         count(DISTINCT o.customer_key) AS customers, avg(o.minutes_to_deliver) AS avg_minutes
                    FROM dw.fact_orders o WHERE o.is_paid AND ${orderConditions({ ...f, countyId: undefined, subCountyId: undefined }, p)}
                   GROUP BY o.county_id) o ON o.county_id = dc.county_id
      ORDER BY orders DESC, dc.name`,
    p.values,
  );
  const p2 = new Params();
  const subCounties = f.countyId
    ? await rows(
        `SELECT sc.name, count(*)::int AS orders, sum(o.total_cents)::bigint AS gross_cents
           FROM dw.fact_orders o JOIN dw.dim_sub_county sc ON sc.sub_county_id = o.sub_county_id
          WHERE o.is_paid AND ${orderConditions(f, p2)} GROUP BY sc.name ORDER BY orders DESC`,
        p2.values,
      )
    : [];
  return {
    counties: ds('AGGREGATED', suppress(counties, 'customers'), {
      note: 'Map positions are county headquarters, not customer locations.',
    }),
    subCounties: ds('AGGREGATED', subCounties),
  };
}

async function advertisements(f) {
  const p = new Params();
  const conds = [`e.date_key BETWEEN ${p.add(f.fromKey)} AND ${p.add(f.toKey)}`];
  if (f.countyId) conds.push(`e.county_id = ${p.add(f.countyId)}`);
  const where = conds.join(' AND ');
  const byAd = await rows(
    `SELECT a.ad_id, a.title, a.placement, a.targeting, a.status,
            coalesce(sum(e.events) FILTER (WHERE e.event = 'IMPRESSION'), 0)::int AS impressions,
            coalesce(sum(e.events) FILTER (WHERE e.event = 'CLICK'), 0)::int AS clicks,
            coalesce(sum(e.events) FILTER (WHERE e.event = 'DISMISS'), 0)::int AS dismissals
       FROM dw.fact_ad_events_daily e JOIN dw.dim_ad a ON a.ad_id = e.ad_id WHERE ${where}
      GROUP BY a.ad_id, a.title, a.placement, a.targeting, a.status ORDER BY impressions DESC`,
    p.values,
  );
  const p2 = new Params();
  const conds2 = [`e.date_key BETWEEN ${p2.add(f.fromKey)} AND ${p2.add(f.toKey)}`];
  if (f.countyId) conds2.push(`e.county_id = ${p2.add(f.countyId)}`);
  const daily = await rows(
    `SELECT dd.date::text AS day,
            coalesce(sum(e.events) FILTER (WHERE e.event = 'IMPRESSION'), 0)::int AS impressions,
            coalesce(sum(e.events) FILTER (WHERE e.event = 'CLICK'), 0)::int AS clicks
       FROM dw.dim_date dd LEFT JOIN dw.fact_ad_events_daily e ON e.date_key = dd.date_key AND ${conds2.join(' AND ')}
      WHERE dd.date_key BETWEEN ${p2.add(f.fromKey)} AND ${p2.add(f.toKey)} GROUP BY dd.date ORDER BY dd.date`,
    p2.values,
  );
  const p3 = new Params();
  const byCounty = await rows(
    `SELECT coalesce(dc.name, 'Unknown') AS county,
            coalesce(sum(e.events) FILTER (WHERE e.event = 'IMPRESSION'), 0)::int AS impressions,
            coalesce(sum(e.events) FILTER (WHERE e.event = 'CLICK'), 0)::int AS clicks
       FROM dw.fact_ad_events_daily e LEFT JOIN dw.dim_county dc ON dc.county_id = e.county_id
      WHERE e.date_key BETWEEN ${p3.add(f.fromKey)} AND ${p3.add(f.toKey)} GROUP BY 1 ORDER BY impressions DESC`,
    p3.values,
  );
  return {
    byAd: ds(
      'CALCULATED',
      byAd.map((a) => ({ ...a, clickThroughRate: pct(a.clicks, a.impressions) })),
    ),
    daily: ds('AGGREGATED', daily),
    byCounty: ds(
      'CALCULATED',
      byCounty.map((c) => ({ ...c, clickThroughRate: pct(c.clicks, c.impressions) })),
    ),
  };
}

/**
 * Data mining (Section 54.3). Association rules over paid orders:
 *   support     share of orders containing both A and B
 *   confidence  P(B | A): of orders with A, the share that also had B
 *   lift        confidence / P(B); above 1 = bought together more often than chance
 * These describe what is bought together, not why, and say nothing about any person.
 */
async function mining(f) {
  const minOrders = Math.max(2, Number(f.minOrders) || 2);
  const basket = async (column, dim, dimKey) => {
    const p = new Params();
    const where = itemConditions(f, p);
    const min = p.add(minOrders);
    return rows(
      `WITH baskets AS (SELECT DISTINCT i.order_id, i.${column} AS item FROM dw.fact_order_items i WHERE ${where}),
            totals AS (SELECT count(DISTINCT order_id)::numeric AS orders FROM baskets),
            singles AS (SELECT item, count(*)::numeric AS n FROM baskets GROUP BY item),
            pairs AS (SELECT a.item AS a, b.item AS b, count(*)::numeric AS n
                        FROM baskets a JOIN baskets b ON a.order_id = b.order_id AND a.item < b.item
                       GROUP BY 1, 2 HAVING count(*) >= ${min})
       SELECT da.name AS item_a, db.name AS item_b, pairs.n::int AS orders_together,
              round(pairs.n / t.orders * 100, 1)::float8 AS support_percent,
              round(pairs.n / sa.n * 100, 1)::float8 AS confidence_a_to_b_percent,
              round(pairs.n / sb.n * 100, 1)::float8 AS confidence_b_to_a_percent,
              round((pairs.n / sa.n) / (sb.n / t.orders), 2)::float8 AS lift
         FROM pairs CROSS JOIN totals t
         JOIN singles sa ON sa.item = pairs.a JOIN singles sb ON sb.item = pairs.b
         JOIN dw.${dim} da ON da.${dimKey} = pairs.a JOIN dw.${dim} db ON db.${dimKey} = pairs.b
        ORDER BY lift DESC, orders_together DESC LIMIT 20`,
      p.values,
    );
  };
  const p = new Params();
  const peak = await rows(
    `SELECT dd.day_of_week, o.hour_of_day, count(*)::int AS orders
       FROM dw.fact_orders o JOIN dw.dim_date dd ON dd.date_key = o.date_key
      WHERE o.is_paid AND ${orderConditions(f, p)} GROUP BY 1, 2`,
    p.values,
  );
  const p2 = new Params();
  const weekly = await rows(
    `SELECT dd.week_start::text AS week, c.name AS category, sum(i.revenue_cents)::bigint AS revenue_cents
       FROM dw.fact_order_items i JOIN dw.dim_date dd ON dd.date_key = i.date_key JOIN dw.dim_category c ON c.category_id = i.category_id
      WHERE ${itemConditions(f, p2)} GROUP BY 1, 2 ORDER BY 1`,
    p2.values,
  );
  const p3 = new Params();
  const [repeat] = await rows(
    `WITH per AS (SELECT o.customer_key, count(*) AS n FROM dw.fact_orders o WHERE o.is_paid AND ${orderConditions(f, p3)} GROUP BY 1)
     SELECT count(*)::int AS buyers, count(*) FILTER (WHERE n > 1)::int AS repeat_buyers,
            coalesce(sum(n) FILTER (WHERE n > 1), 0)::int AS orders_from_repeat, coalesce(sum(n), 0)::int AS orders FROM per`,
    p3.values,
  );
  const p4 = new Params();
  const shopHours = await rows(
    `SELECT s.name AS shop, o.hour_of_day, count(*)::int AS orders
       FROM dw.fact_order_parts pt JOIN dw.fact_orders o ON o.order_id = pt.order_id JOIN dw.dim_shop s ON s.shop_id = pt.shop_id
      WHERE pt.is_paid AND ${orderConditions(f, p4)}
        AND pt.shop_id IN (SELECT pt2.shop_id FROM dw.fact_order_parts pt2 WHERE pt2.is_paid AND pt2.date_key BETWEEN ${p4.add(f.fromKey)} AND ${p4.add(f.toKey)}
                            GROUP BY pt2.shop_id ORDER BY count(*) DESC LIMIT 5)
      GROUP BY s.name, o.hour_of_day ORDER BY s.name, o.hour_of_day`,
    p4.values,
  );
  return {
    productPairs: ds('CALCULATED', await basket('product_id', 'dim_product', 'product_id'), {
      method: `Association rules over paid orders; pairs bought together in at least ${minOrders} orders.`,
      note: 'Shows what is bought together, not why. Lift above 1 means more often than chance.',
    }),
    categoryPairs: ds('CALCULATED', await basket('category_id', 'dim_category', 'category_id'), {
      method: `Association rules over paid orders, at category level; at least ${minOrders} orders.`,
    }),
    peakPeriods: ds('AGGREGATED', peak, { note: 'Paid orders per weekday (1 = Monday) and hour, Nairobi time.' }),
    categoryTrends: ds('AGGREGATED', weekly),
    repeatPurchasing: ds('CALCULATED', {
      ...repeat,
      repeatBuyerPercent: pct(repeat.repeat_buyers, repeat.buyers),
      ordersFromRepeatPercent: pct(repeat.orders_from_repeat, repeat.orders),
    }),
    shopDemandByHour: ds('AGGREGATED', shopHours, { note: 'When the five busiest shops receive their orders.' }),
  };
}

const SECTIONS = {
  overview,
  customers,
  vendors,
  riders,
  orders,
  products,
  categories,
  revenue,
  delivery,
  geography,
  advertisements,
  mining,
};

async function freshness() {
  const { rows: r } = await warehouse.query(
    `SELECT max(finished_at) FILTER (WHERE status = 'SUCCEEDED') AS last_load,
            (SELECT loaded_to FROM dw.etl_watermarks WHERE source = 'all') AS data_until
       FROM dw.etl_runs`,
  );
  return { lastLoadAt: r[0].last_load, dataUntil: r[0].data_until };
}

async function section(name, query) {
  const fn = SECTIONS[name];
  if (!fn) throw new AppError('NOT_FOUND', 'Unknown analytics section.');
  const f = normalise(query);
  return {
    section: name,
    filters: {
      from: f.from,
      to: f.to,
      days: f.days,
      countyId: f.countyId ?? null,
      subCountyId: f.subCountyId ?? null,
      categoryId: f.categoryId ?? null,
      shopId: f.shopId ?? null,
      riderId: f.riderId ?? null,
      productId: f.productId ?? null,
      status: f.status ?? null,
    },
    source: { system: 'warehouse', separateDatabase: warehouse.separate, ...(await freshness()) },
    datasets: await fn(f),
  };
}

/** Filter options for the dashboard (from the warehouse dimensions). */
async function filterOptions() {
  const [counties, subCounties, cats, shops, riderList] = await Promise.all([
    rows('SELECT county_id AS id, name FROM dw.dim_county ORDER BY name'),
    rows('SELECT sub_county_id AS id, county_id, name FROM dw.dim_sub_county ORDER BY name'),
    rows('SELECT category_id AS id, name FROM dw.dim_category ORDER BY name'),
    rows('SELECT shop_id AS id, name FROM dw.dim_shop ORDER BY name LIMIT 2000'),
    rows('SELECT rider_id AS id, display_name AS name FROM dw.dim_rider ORDER BY display_name LIMIT 2000'),
  ]);
  return { counties, subCounties, categories: cats, shops, riders: riderList };
}

/** Product search for the product filter (by name). */
async function findProducts(q) {
  return rows(
    `SELECT p.product_id AS id, p.name, s.name AS shop FROM dw.dim_product p JOIN dw.dim_shop s ON s.shop_id = p.shop_id
      WHERE p.name ILIKE '%' || $1 || '%' ORDER BY p.name LIMIT 20`,
    [q],
  );
}

async function warehouseStatus() {
  const [runs, tables, wm] = await Promise.all([
    rows(
      'SELECT id, trigger, status, started_at, finished_at, rows_loaded, error FROM dw.etl_runs ORDER BY id DESC LIMIT 15',
    ),
    rows(
      `SELECT c.table_name, c.data_class, c.grain, c.description,
              (SELECT reltuples::bigint FROM pg_class WHERE oid = ('dw.' || c.table_name)::regclass) AS approx_rows
         FROM dw.table_catalog c ORDER BY c.table_name`,
    ),
    rows(`SELECT loaded_to, updated_at FROM dw.etl_watermarks WHERE source = 'all'`),
  ]);
  const lastOk = runs.find((r) => r.status === 'SUCCEEDED');
  return {
    separateDatabase: warehouse.separate,
    scheduleMinutes: config.warehouse.etlIntervalMinutes,
    lastSuccessfulLoad: lastOk ? lastOk.finished_at : null,
    dataUntil: wm[0] ? wm[0].loaded_to : null,
    stale:
      !lastOk || Date.now() - new Date(lastOk.finished_at).getTime() > 3 * config.warehouse.etlIntervalMinutes * 60_000,
    runs: runs.map((r) => ({
      id: Number(r.id),
      trigger: r.trigger,
      status: r.status,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      seconds: r.finished_at ? Math.round((new Date(r.finished_at) - new Date(r.started_at)) / 100) / 10 : null,
      rowsLoaded: r.rows_loaded,
      error: r.error,
    })),
    tables: tables.map((t) => ({ ...t, approxRows: Math.max(0, Number(t.approx_rows)) })),
  };
}

module.exports = { section, filterOptions, findProducts, warehouseStatus, SECTIONS: Object.keys(SECTIONS), normalise };
