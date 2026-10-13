'use strict';

/**
 * Rankings for the Super Admin (Data & Intelligence): the best shops, riders and
 * customers in a period, by one measure at a time. Every branch is ranked on its
 * own (Naivas Nairobi and Naivas Nakuru are separate rows), with its town shown.
 *
 *   Shops      units (best selling), sales (gross item sales), earnings (vendor's
 *              payable), commission (made for AfriCart), orders, rating
 *   Riders     deliveries, earnings, distance, rating
 *   Customers  spend, orders, reviews (customers are not rated in AfriCart, so
 *              "reviews" = ratings they gave)
 *
 * Only delivered orders count. A rating ranking needs at least `minRatings`
 * ratings in the period (default 3), so one lucky 5-star does not top the list.
 * Customers are shown by name and county only (no phone or email).
 */

const db = require('../../config/database');
const audit = require('../audit.service');
const AppError = require('../../utils/AppError');
const { renderPdf, ksh } = require('../../utils/pdf');
const { csvCell } = require('../../utils/csv');

const METRICS = {
  shops: ['units', 'sales', 'earnings', 'commission', 'orders', 'rating'],
  riders: ['deliveries', 'earnings', 'distance', 'rating'],
  customers: ['spend', 'orders', 'reviews'],
};

const LABELS = {
  units: 'Best selling (units)',
  sales: 'Highest sales',
  earnings: 'Top earning',
  commission: 'Most commission for AfriCart',
  orders: 'Most orders',
  rating: 'Best rated (5 stars)',
  deliveries: 'Most deliveries',
  distance: 'Longest distance',
  spend: 'Top spenders',
  reviews: 'Most ratings given',
};

function period({ from, to }) {
  const end = to ?? new Date();
  const start = from ?? new Date(end.getTime() - 30 * 86_400_000);
  if (start >= end) throw new AppError('VALIDATION_ERROR', 'The start must be before the end.');
  return { from: start, to: end };
}

async function shops({ metric, from, to, countyId, minRatings, limit }) {
  const order = {
    units: 'units DESC, sales DESC',
    sales: 'sales DESC, orders DESC',
    earnings: 'earnings DESC, sales DESC',
    commission: 'commission DESC, sales DESC',
    orders: 'orders DESC, sales DESC',
    rating: 'rating_avg DESC NULLS LAST, five_star DESC, ratings DESC',
  }[metric];
  const { rows } = await db.query(
    `SELECT s.id, s.name::text AS name, s.slug, co.name AS county, sc.name AS sub_county, cat.name::text AS category,
            u.full_name AS owner, s.vendor_id,
            (SELECT count(*) FROM shops b WHERE b.vendor_id = s.vendor_id AND b.deleted_at IS NULL) AS branches,
            coalesce(x.orders, 0) AS orders, coalesce(x.units, 0) AS units, coalesce(x.sales, 0) AS sales,
            coalesce(x.earnings, 0) AS earnings, coalesce(x.commission, 0) AS commission,
            r.avg AS rating_avg, coalesce(r.n, 0) AS ratings, coalesce(r.five, 0) AS five_star
       FROM shops s
       JOIN counties co ON co.id = s.county_id
       LEFT JOIN sub_counties sc ON sc.id = s.sub_county_id
       JOIN categories cat ON cat.id = s.primary_category_id
       JOIN users u ON u.id = s.vendor_id
       LEFT JOIN LATERAL (
         SELECT count(*) AS orders, sum(ov.subtotal_cents) AS sales, sum(ov.vendor_payout_cents) AS earnings,
                sum(ov.commission_cents) AS commission,
                sum((SELECT sum(oi.quantity) FROM order_items oi WHERE oi.order_vendor_id = ov.id)) AS units
           FROM order_vendors ov JOIN orders o ON o.id = ov.order_id
          WHERE ov.shop_id = s.id AND ov.status = 'PICKED_UP' AND o.status = 'DELIVERED'
            AND o.delivered_at >= $1 AND o.delivered_at < $2
       ) x ON true
       LEFT JOIN LATERAL (
         SELECT round(avg(stars), 2) AS avg, count(*) AS n, count(*) FILTER (WHERE stars = 5) AS five
           FROM ratings WHERE shop_id = s.id AND created_at >= $1 AND created_at < $2
       ) r ON true
      WHERE s.deleted_at IS NULL AND s.approval_status = 'APPROVED'
        AND ($3::smallint IS NULL OR s.county_id = $3)
        AND (CASE WHEN $4 = 'rating' THEN coalesce(r.n, 0) >= $5 ELSE coalesce(x.orders, 0) > 0 END)
      ORDER BY ${order}, s.name LIMIT $6`,
    [from, to, countyId ?? null, metric, minRatings, limit],
  );
  return rows.map((r, i) => ({
    rank: i + 1,
    id: r.id,
    name: r.name,
    slug: r.slug,
    branch: { county: r.county, subCounty: r.sub_county, ofBrand: Number(r.branches) > 1 },
    category: r.category,
    vendor: { id: r.vendor_id, owner: r.owner, branches: Number(r.branches) },
    orders: Number(r.orders),
    units: Number(r.units),
    salesCents: Number(r.sales),
    earningsCents: Number(r.earnings),
    commissionCents: Number(r.commission),
    rating: {
      average: r.rating_avg === null ? null : Number(r.rating_avg),
      count: Number(r.ratings),
      fiveStar: Number(r.five_star),
    },
  }));
}

async function riders({ metric, from, to, countyId, minRatings, limit }) {
  const order = {
    deliveries: 'deliveries DESC, earnings DESC',
    earnings: 'earnings DESC, deliveries DESC',
    distance: 'distance DESC, deliveries DESC',
    rating: 'rating_avg DESC NULLS LAST, five_star DESC, ratings DESC',
  }[metric];
  const { rows } = await db.query(
    `SELECT r.user_id AS id, u.full_name AS name, co.name AS county, r.vehicle_type,
            coalesce(x.deliveries, 0) AS deliveries, coalesce(x.earnings, 0) AS earnings, coalesce(x.distance_m, 0) AS distance,
            g.avg AS rating_avg, coalesce(g.n, 0) AS ratings, coalesce(g.five, 0) AS five_star
       FROM riders r JOIN users u ON u.id = r.user_id JOIN counties co ON co.id = r.county_id
       LEFT JOIN LATERAL (
         SELECT count(*) AS deliveries, sum(d.rider_earning_cents) AS earnings, sum(d.route_distance_m) AS distance_m
           FROM deliveries d JOIN orders o ON o.id = d.order_id
          WHERE d.current_rider_id = r.user_id AND o.status = 'DELIVERED' AND o.delivered_at >= $1 AND o.delivered_at < $2
       ) x ON true
       LEFT JOIN LATERAL (
         SELECT round(avg(stars), 2) AS avg, count(*) AS n, count(*) FILTER (WHERE stars = 5) AS five
           FROM ratings WHERE rider_id = r.user_id AND created_at >= $1 AND created_at < $2
       ) g ON true
      WHERE ($3::smallint IS NULL OR r.county_id = $3)
        AND (CASE WHEN $4 = 'rating' THEN coalesce(g.n, 0) >= $5 ELSE coalesce(x.deliveries, 0) > 0 END)
      ORDER BY ${order}, u.full_name LIMIT $6`,
    [from, to, countyId ?? null, metric, minRatings, limit],
  );
  return rows.map((r, i) => ({
    rank: i + 1,
    id: r.id,
    name: r.name,
    county: r.county,
    vehicle: r.vehicle_type,
    deliveries: Number(r.deliveries),
    earningsCents: Number(r.earnings),
    distanceKm: Math.round(Number(r.distance) / 100) / 10,
    rating: {
      average: r.rating_avg === null ? null : Number(r.rating_avg),
      count: Number(r.ratings),
      fiveStar: Number(r.five_star),
    },
  }));
}

async function customers({ metric, from, to, countyId, limit }) {
  const order = {
    spend: 'spend DESC, orders DESC',
    orders: 'orders DESC, spend DESC',
    reviews: 'reviews DESC, orders DESC',
  }[metric];
  const { rows } = await db.query(
    `SELECT c.user_id AS id, u.full_name AS name, co.name AS county,
            coalesce(x.orders, 0) AS orders, coalesce(x.spend, 0) AS spend, coalesce(rv.n, 0) AS reviews, rv.avg_given
       FROM customers c JOIN users u ON u.id = c.user_id AND u.deleted_at IS NULL
       LEFT JOIN counties co ON co.id = c.county_id
       LEFT JOIN LATERAL (
         SELECT count(*) AS orders, sum(o.total_cents) AS spend FROM orders o
          WHERE o.customer_id = c.user_id AND o.status = 'DELIVERED' AND o.delivered_at >= $1 AND o.delivered_at < $2
       ) x ON true
       LEFT JOIN LATERAL (
         SELECT count(*) AS n, round(avg(stars), 2) AS avg_given FROM ratings
          WHERE customer_id = c.user_id AND created_at >= $1 AND created_at < $2
       ) rv ON true
      WHERE ($3::smallint IS NULL OR c.county_id = $3)
        AND (CASE WHEN $4 = 'reviews' THEN coalesce(rv.n, 0) > 0 ELSE coalesce(x.orders, 0) > 0 END)
      ORDER BY ${order}, u.full_name LIMIT $5`,
    [from, to, countyId ?? null, metric, limit],
  );
  return rows.map((r, i) => ({
    rank: i + 1,
    id: r.id,
    name: r.name,
    county: r.county,
    orders: Number(r.orders),
    spendCents: Number(r.spend),
    averageOrderCents: Number(r.orders) ? Math.round(Number(r.spend) / Number(r.orders)) : 0,
    ratingsGiven: Number(r.reviews),
    averageStarsGiven: r.avg_given === null ? null : Number(r.avg_given),
  }));
}

async function rank(q) {
  const { type, metric } = q;
  if (!METRICS[type] || !METRICS[type].includes(metric)) {
    throw new AppError('VALIDATION_ERROR', `Choose one of: ${(METRICS[type] ?? []).join(', ')}.`);
  }
  const p = period(q);
  const args = { ...q, ...p };
  const items = type === 'shops' ? await shops(args) : type === 'riders' ? await riders(args) : await customers(args);
  return { type, metric, label: LABELS[metric], period: p, minRatings: q.minRatings, items };
}

// ---- Export ------------------------------------------------------------------------------------
const eat = (d) =>
  new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeZone: 'Africa/Nairobi' }).format(new Date(d));
const stars = (r) => (r.average === null ? '-' : `${r.average.toFixed(2)} (${r.count}, ${r.fiveStar} x 5*)`);

function table(result) {
  if (result.type === 'shops') {
    return {
      columns: [
        { header: '#', weight: 0.35, align: 'right' },
        { header: 'Shop (branch)', weight: 2 },
        { header: 'Town', weight: 1.2 },
        { header: 'Owner', weight: 1.2 },
        { header: 'Orders', align: 'right', weight: 0.7 },
        { header: 'Units', align: 'right', weight: 0.7 },
        { header: 'Sales', align: 'right' },
        { header: 'Vendor earned', align: 'right' },
        { header: 'Commission', align: 'right' },
        { header: 'Rating', weight: 1.4 },
      ],
      rows: result.items.map((s) => [
        s.rank,
        s.name,
        [s.branch.subCounty, s.branch.county].filter(Boolean).join(', '),
        `${s.vendor.owner}${s.vendor.branches > 1 ? ` (${s.vendor.branches} branches)` : ''}`,
        s.orders,
        s.units,
        ksh(s.salesCents),
        ksh(s.earningsCents),
        ksh(s.commissionCents),
        stars(s.rating),
      ]),
    };
  }
  if (result.type === 'riders') {
    return {
      columns: [
        { header: '#', weight: 0.35, align: 'right' },
        { header: 'Rider', weight: 2 },
        { header: 'County', weight: 1.2 },
        { header: 'Vehicle' },
        { header: 'Deliveries', align: 'right' },
        { header: 'Earned', align: 'right' },
        { header: 'Distance', align: 'right' },
        { header: 'Rating', weight: 1.6 },
      ],
      rows: result.items.map((r) => [
        r.rank,
        r.name,
        r.county,
        r.vehicle,
        r.deliveries,
        ksh(r.earningsCents),
        `${r.distanceKm} km`,
        stars(r.rating),
      ]),
    };
  }
  return {
    columns: [
      { header: '#', weight: 0.35, align: 'right' },
      { header: 'Customer', weight: 2 },
      { header: 'County', weight: 1.2 },
      { header: 'Orders', align: 'right' },
      { header: 'Spent', align: 'right' },
      { header: 'Average order', align: 'right' },
      { header: 'Ratings given', align: 'right' },
    ],
    rows: result.items.map((c) => [
      c.rank,
      c.name,
      c.county ?? '-',
      c.orders,
      ksh(c.spendCents),
      ksh(c.averageOrderCents),
      c.ratingsGiven,
    ]),
  };
}

async function exportRanking(auth, q, format, ctx) {
  const result = await rank(q);
  const { columns, rows } = table(result);
  const typeLabel = { shops: 'Shops', riders: 'Riders', customers: 'Customers' }[result.type];
  await db.withTransaction(async (c) =>
    audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'RANKINGS_EXPORTED',
      targetType: 'REPORT',
      targetLabel: `${typeLabel}: ${result.label} (${format.toUpperCase()})`,
      next: {
        type: result.type,
        metric: result.metric,
        rows: rows.length,
        from: result.period.from,
        to: result.period.to,
      },
      ctx,
    }),
  );
  const name = `africart-top-${result.type}-${result.metric}`;
  if (format === 'csv') {
    const body = `${[columns.map((c) => c.header), ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
    return { body, type: 'text/csv; charset=utf-8', name: `${name}.csv` };
  }
  const { rows: who } = await db.query('SELECT full_name FROM users WHERE id = $1', [auth.userId]);
  return {
    body: renderPdf({
      title: `Top ${typeLabel.toLowerCase()}: ${result.label}`,
      subtitle: `${eat(result.period.from)} to ${eat(result.period.to)} · delivered orders only`,
      meta: [
        `Exported by ${who[0] ? who[0].full_name : 'an admin'} on ${eat(new Date())}`,
        result.type === 'shops' ? 'Each branch is ranked on its own.' : '',
        result.metric === 'rating' ? `Rating rankings need at least ${result.minRatings} ratings in the period.` : '',
      ].filter(Boolean),
      blocks: [{ type: 'table', columns, rows, empty: 'Nothing to rank in this period.' }],
    }),
    type: 'application/pdf',
    name: `${name}.pdf`,
  };
}

module.exports = { METRICS, LABELS, rank, exportRanking };
