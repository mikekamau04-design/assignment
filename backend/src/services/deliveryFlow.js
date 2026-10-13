'use strict';

/**
 * Delivery steps shared by the order service (shop declines, cancellations) and
 * the delivery service (rider actions). All functions run inside the caller's
 * transaction.
 */

const { transition } = require('./orderStatus.service');
const notifications = require('./notification.service');

const SYSTEM = Object.freeze({ type: 'SYSTEM' });
const ACTIVE_DELIVERY = ['ASSIGNED', 'EN_ROUTE_TO_PICKUP', 'PICKING_UP', 'ALL_COLLECTED', 'OUT_FOR_DELIVERY'];

/**
 * Ends the current rider's assignment (with `status`) and puts the rider back
 * ONLINE so they can take other work. Also withdraws any open offer.
 */
async function releaseRider(q, deliveryId, status, reason, { keepCurrentRider = false } = {}) {
  await q.query(
    `UPDATE rider_assignments SET status = 'EXPIRED', responded_at = now(), ended_at = now(), reason = coalesce(reason, $2)
      WHERE delivery_id = $1 AND status = 'OFFERED'`,
    [deliveryId, reason],
  );
  const { rows } = await q.query(
    `UPDATE rider_assignments SET status = $2::assignment_status, ended_at = now(), reason = $3
      WHERE delivery_id = $1 AND status = 'ACCEPTED'
      RETURNING rider_id`,
    [deliveryId, status, reason],
  );
  for (const { rider_id: riderId } of rows) {
    await q.query(`UPDATE riders SET availability = 'ONLINE' WHERE user_id = $1 AND availability = 'ON_DELIVERY'`, [
      riderId,
    ]);
  }
  // A finished delivery keeps its rider on record (ratings, history); a released one does not.
  if (!keepCurrentRider) await q.query('UPDATE deliveries SET current_rider_id = NULL WHERE id = $1', [deliveryId]);
  return rows.map((r) => r.rider_id);
}

/** Cancels an order's delivery (if still open) and frees its rider. */
async function cancelDeliveryForOrder(q, orderId, note) {
  const { rows } = await q.query('SELECT id, status FROM deliveries WHERE order_id = $1 FOR UPDATE', [orderId]);
  const d = rows[0];
  if (!d || ['DELIVERED', 'FAILED', 'CANCELLED'].includes(d.status)) return;
  const riders = await releaseRider(q, d.id, 'ORDER_CANCELLED', note);
  await transition(q, { scope: 'DELIVERY', id: d.id, orderId, from: d.status, to: 'CANCELLED', actor: SYSTEM, note });
  for (const riderId of riders) {
    await notifications.notifyUser(q, riderId, {
      app: 'RIDER',
      type: 'DELIVERY_CANCELLED',
      title: 'Delivery cancelled',
      body: `${note}. You are available for new deliveries.`,
      data: { deliveryId: d.id },
    });
  }
}

/**
 * After a pickup is completed or skipped: if no pickups remain but at least one
 * was collected, the rider moves on to the customer (ALL_COLLECTED).
 * @returns true if the delivery advanced
 */
async function advanceIfPickupsDone(q, deliveryId, actor = SYSTEM) {
  const { rows } = await q.query(
    `SELECT d.id, d.status, d.order_id, o.status AS order_status,
            count(*) FILTER (WHERE st.type = 'PICKUP' AND st.status IN ('PENDING', 'EN_ROUTE', 'ARRIVED')) AS open_pickups,
            count(*) FILTER (WHERE st.type = 'PICKUP' AND st.status = 'COMPLETED') AS done_pickups
       FROM deliveries d
       JOIN orders o ON o.id = d.order_id
       JOIN delivery_stops st ON st.delivery_id = d.id
      WHERE d.id = $1
      GROUP BY d.id, o.status`,
    [deliveryId],
  );
  const d = rows[0];
  if (!d || d.open_pickups > 0 || d.done_pickups === 0) return false;
  if (!['EN_ROUTE_TO_PICKUP', 'PICKING_UP'].includes(d.status)) return false;

  if (d.status === 'EN_ROUTE_TO_PICKUP') {
    await transition(q, {
      scope: 'DELIVERY',
      id: d.id,
      orderId: d.order_id,
      from: d.status,
      to: 'PICKING_UP',
      actor: SYSTEM,
    });
  }
  await transition(q, {
    scope: 'DELIVERY',
    id: d.id,
    orderId: d.order_id,
    from: 'PICKING_UP',
    to: 'ALL_COLLECTED',
    actor,
  });
  let orderStatus = d.order_status;
  if (orderStatus === 'RIDER_GOING_TO_VENDOR') {
    await transition(q, {
      scope: 'ORDER',
      id: d.order_id,
      orderId: d.order_id,
      from: orderStatus,
      to: 'PICKING_UP',
      actor: SYSTEM,
    });
    orderStatus = 'PICKING_UP';
  }
  if (orderStatus === 'PICKING_UP') {
    await transition(q, {
      scope: 'ORDER',
      id: d.order_id,
      orderId: d.order_id,
      from: orderStatus,
      to: 'ALL_ITEMS_COLLECTED',
      actor,
    });
  }
  return true;
}

module.exports = { releaseRider, cancelDeliveryForOrder, advanceIfPickupsDone, ACTIVE_DELIVERY };
