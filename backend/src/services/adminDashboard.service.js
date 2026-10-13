'use strict';

/**
 * The admin dashboard's home page (Section 25/40): today's numbers, what needs
 * attention, and two weeks of trends. Aggregates only: no personal data.
 * "Today" means today in Nairobi.
 */

const db = require('../config/database');

// Midnight today, Nairobi time, as a timestamptz.
const TODAY = `(date_trunc('day', now() AT TIME ZONE 'Africa/Nairobi') AT TIME ZONE 'Africa/Nairobi')`;
const PAID = `o.payment_status IN ('SUCCESSFUL', 'REFUNDED')`;
const IN_PROGRESS = `('PAYMENT_CONFIRMED','ORDER_CONFIRMED','VENDOR_PREPARING','READY_FOR_PICKUP','RIDER_ASSIGNED',
  'RIDER_GOING_TO_VENDOR','PICKING_UP','ALL_ITEMS_COLLECTED','OUT_FOR_DELIVERY')`;

async function overview() {
  const [today, people, attention, daily, statuses, counties, vendors] = await Promise.all([
    db.query(
      `SELECT count(*) FILTER (WHERE ${PAID})::int AS orders,
              coalesce(sum(o.total_cents) FILTER (WHERE ${PAID}), 0)::bigint AS gmv_cents,
              count(*) FILTER (WHERE o.status = 'DELIVERED' AND o.delivered_at >= ${TODAY})::int AS delivered,
              count(*) FILTER (WHERE o.status = 'CANCELLED')::int AS cancelled,
              (SELECT coalesce(sum(amount_cents), 0) FROM commissions WHERE created_at >= ${TODAY})::bigint AS income_cents,
              (SELECT count(*) FROM orders WHERE status IN ${IN_PROGRESS})::int AS in_progress
         FROM orders o WHERE o.placed_at >= ${TODAY}`,
    ),
    db.query(
      `SELECT (SELECT count(*) FROM customers)::int AS customers,
              (SELECT count(*) FROM users u JOIN customers c ON c.user_id = u.id
                WHERE u.created_at >= now() - interval '7 days')::int AS new_customers_7d,
              (SELECT count(*) FROM vendors WHERE account_status = 'ACTIVE')::int AS active_vendors,
              (SELECT count(*) FROM shops s JOIN vendors v ON v.user_id = s.vendor_id
                WHERE v.account_status = 'ACTIVE' AND shop_is_accepting_orders(s.id))::int AS shops_open,
              (SELECT count(*) FROM riders WHERE account_status = 'ACTIVE')::int AS active_riders,
              (SELECT count(*) FROM riders WHERE availability = 'ONLINE')::int AS riders_online,
              (SELECT count(*) FROM riders WHERE availability = 'ON_DELIVERY')::int AS riders_on_delivery`,
    ),
    db.query(
      `SELECT (SELECT count(*) FROM vendors WHERE account_status = 'PENDING_APPROVAL')::int AS vendors_to_approve,
              (SELECT count(*) FROM riders WHERE account_status = 'PENDING_VERIFICATION')::int AS riders_to_verify,
              (SELECT count(*) FROM products WHERE status = 'PENDING_APPROVAL' AND deleted_at IS NULL)::int AS products_to_review,
              (SELECT count(*) FROM shop_location_change_requests WHERE status = 'PENDING')::int AS relocations_to_review,
              (SELECT count(*) FROM reviews WHERE status = 'FLAGGED')::int AS reviews_flagged,
              (SELECT count(*) FROM withdrawals WHERE status = 'REQUESTED')::int AS withdrawals_to_approve,
              (SELECT count(*) FROM refunds WHERE status = 'FAILED')::int AS refunds_failed,
              (SELECT count(*) FROM deliveries d JOIN orders o ON o.id = d.order_id
                WHERE d.status = 'PENDING_ASSIGNMENT' AND o.payment_status = 'SUCCESSFUL'
                  AND o.status IN ${IN_PROGRESS})::int AS deliveries_waiting,
              (SELECT count(*) FROM security_events WHERE status = 'OPEN' AND severity IN ('HIGH', 'CRITICAL'))::int
                AS security_alerts`,
    ),
    db.query(
      `WITH days AS (
         SELECT generate_series(${TODAY} - interval '13 days', ${TODAY}, interval '1 day') AS day
       )
       SELECT to_char(d.day AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD') AS day,
              count(o.id) FILTER (WHERE ${PAID})::int AS orders,
              coalesce(sum(o.total_cents) FILTER (WHERE ${PAID}), 0)::bigint AS gmv_cents
         FROM days d
         LEFT JOIN orders o ON o.placed_at >= d.day AND o.placed_at < d.day + interval '1 day'
        GROUP BY d.day ORDER BY d.day`,
    ),
    db.query(
      `SELECT status::text, count(*)::int AS n FROM orders
        WHERE placed_at >= now() - interval '30 days' AND status <> 'PENDING_PAYMENT'
        GROUP BY status ORDER BY n DESC`,
    ),
    db.query(
      `SELECT c.id, c.name, count(*)::int AS orders, sum(o.total_cents)::bigint AS gmv_cents
         FROM orders o JOIN counties c ON c.id = o.delivery_county_id
        WHERE ${PAID} AND o.placed_at >= now() - interval '30 days'
        GROUP BY c.id, c.name ORDER BY orders DESC LIMIT 5`,
    ),
    db.query(
      `SELECT s.id, s.name::text AS name, count(*)::int AS orders, sum(ov.subtotal_cents)::bigint AS sales_cents
         FROM order_vendors ov JOIN orders o ON o.id = ov.order_id JOIN shops s ON s.id = ov.shop_id
        WHERE ${PAID} AND ov.status NOT IN ('REJECTED', 'CANCELLED') AND o.placed_at >= now() - interval '30 days'
        GROUP BY s.id, s.name ORDER BY sales_cents DESC LIMIT 5`,
    ),
  ]);
  const t = today.rows[0];
  const p = people.rows[0];
  const a = attention.rows[0];
  return {
    generatedAt: new Date().toISOString(),
    today: {
      paidOrders: t.orders,
      gmvCents: t.gmv_cents,
      platformIncomeCents: t.income_cents,
      delivered: t.delivered,
      cancelled: t.cancelled,
      inProgress: t.in_progress,
    },
    people: {
      customers: p.customers,
      newCustomers7d: p.new_customers_7d,
      activeVendors: p.active_vendors,
      shopsOpenNow: p.shops_open,
      activeRiders: p.active_riders,
      ridersOnline: p.riders_online,
      ridersOnDelivery: p.riders_on_delivery,
    },
    attention: {
      vendorsToApprove: a.vendors_to_approve,
      ridersToVerify: a.riders_to_verify,
      productsToReview: a.products_to_review,
      relocationsToReview: a.relocations_to_review,
      reviewsFlagged: a.reviews_flagged,
      withdrawalsToApprove: a.withdrawals_to_approve,
      refundsFailed: a.refunds_failed,
      deliveriesWaitingForRider: a.deliveries_waiting,
      openSecurityAlerts: a.security_alerts,
    },
    trend14d: daily.rows.map((r) => ({ day: r.day, orders: r.orders, gmvCents: r.gmv_cents })),
    ordersByStatus30d: statuses.rows.map((r) => ({ status: r.status, count: r.n })),
    topCounties30d: counties.rows.map((r) => ({ id: r.id, name: r.name, orders: r.orders, gmvCents: r.gmv_cents })),
    topShops30d: vendors.rows.map((r) => ({ id: r.id, name: r.name, orders: r.orders, salesCents: r.sales_cents })),
  };
}

module.exports = { overview };
