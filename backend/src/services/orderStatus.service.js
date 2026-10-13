'use strict';

/**
 * The configurable order workflow (Section 15).
 *
 * Every status change goes through transition(), which checks the
 * order_status_transitions table (who may move what, from where to where),
 * applies it and writes order_status_history. The customer-facing order status
 * is DERIVED from its shop parts by recomputeOrderStatus(), stepping through each
 * intermediate status so the history (and the customer's timeline) is complete.
 */

const AppError = require('../utils/AppError');
const realtime = require('../realtime');

const TABLE = { ORDER: 'orders', ORDER_VENDOR: 'order_vendors', DELIVERY: 'deliveries' };
const TYPE = { ORDER: 'order_status', ORDER_VENDOR: 'order_vendor_status', DELIVERY: 'delivery_status' };

async function isAllowed(q, scope, from, to, actorType) {
  const { rows } = await q.query(
    `SELECT 1 FROM order_status_transitions
      WHERE scope = $1 AND from_status = $2 AND to_status = $3 AND is_enabled AND $4::actor_type = ANY(allowed_actors)`,
    [scope, from, to, actorType],
  );
  return rows.length > 0;
}

/**
 * Moves one entity to `to` if the workflow allows it. The caller must hold a row
 * lock on the entity (SELECT ... FOR UPDATE) inside the same transaction.
 * @returns the previous status
 */
async function transition(
  q,
  { scope, id, orderId, orderVendorId = null, from, to, actor, note = null, extraSet = '' },
) {
  if (from === to) return from;
  if (!(await isAllowed(q, scope, from, to, actor.type))) {
    throw new AppError('INVALID_TRANSITION', `Cannot change from ${from} to ${to}.`);
  }
  await q.query(
    `UPDATE ${TABLE[scope]} SET status = $2::${TYPE[scope]}${extraSet ? `, ${extraSet}` : ''} WHERE id = $1`,
    [id, to],
  );
  await q.query(
    `INSERT INTO order_status_history (order_id, order_vendor_id, from_status, to_status, actor_type, actor_id, note, scope)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [orderId, orderVendorId, from, to, actor.type, actor.id ?? null, note, scope],
  );
  // Live update to everyone watching this order (after the change commits).
  const event = { orderId, scope, id, from, to, at: new Date().toISOString() };
  const rooms =
    scope === 'ORDER_VENDOR' ? [`order:${orderId}`, `part:${id}`] : [`order:${orderId}`, `order:${orderId}:shops`];
  realtime.emitAfterCommit(q, rooms, 'order:status', event);
  realtime.emitAfterCommit(q, 'admin:ops', 'ops:order', { ...event, actorType: actor.type });
  return from;
}

const ACTIVE_PART = (s) => !['REJECTED', 'CANCELLED'].includes(s);
const PRE_DELIVERY = ['PAYMENT_CONFIRMED', 'ORDER_CONFIRMED', 'VENDOR_PREPARING', 'READY_FOR_PICKUP'];
// A rider is assigned but has not collected anything yet: the order can still collapse if every shop declines.
const RIDER_BEFORE_PICKUP = ['RIDER_ASSIGNED', 'RIDER_GOING_TO_VENDOR'];

/**
 * Derives the order status from its shop parts, before a rider takes over:
 *   every part declined            -> CANCELLED
 *   a part accepted                -> ORDER_CONFIRMED
 *   a part preparing               -> VENDOR_PREPARING
 *   every remaining part ready     -> READY_FOR_PICKUP
 * @returns the new order status
 */
async function recomputeOrderStatus(q, orderId, actor = { type: 'SYSTEM' }) {
  const { rows: orderRows } = await q.query('SELECT status FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
  let status = orderRows[0].status;
  if (!PRE_DELIVERY.includes(status) && !RIDER_BEFORE_PICKUP.includes(status)) return status;

  const { rows: parts } = await q.query('SELECT status FROM order_vendors WHERE order_id = $1', [orderId]);
  const active = parts.map((p) => p.status).filter(ACTIVE_PART);
  const step = async (to, note, extraSet = '') => {
    await transition(q, { scope: 'ORDER', id: orderId, orderId, from: status, to, actor, note, extraSet });
    status = to;
  };

  if (!active.length) {
    // cancelled_at is set in the same UPDATE: the table requires it whenever status is CANCELLED.
    await step('CANCELLED', 'Every shop in this order declined or was cancelled', 'cancelled_at = now()');
    await q.query(`UPDATE orders SET cancelled_by_type = 'SYSTEM', cancel_reason = $2 WHERE id = $1`, [
      orderId,
      'All shops declined the order',
    ]);
    // Nothing is left to collect: cancel the delivery and free any assigned rider.
    // (Required lazily: deliveryFlow itself depends on this module.)
    await require('./deliveryFlow').cancelDeliveryForOrder(q, orderId, 'Every shop declined; nothing to collect');
    return status;
  }
  if (RIDER_BEFORE_PICKUP.includes(status)) return status; // the rider flow drives the status from here
  if (status === 'PAYMENT_CONFIRMED' && active.some((s) => s !== 'PENDING')) await step('ORDER_CONFIRMED');
  if (status === 'ORDER_CONFIRMED' && active.some((s) => s === 'PREPARING')) await step('VENDOR_PREPARING');
  if (
    ['ORDER_CONFIRMED', 'VENDOR_PREPARING'].includes(status) &&
    active.every((s) => s === 'READY_FOR_PICKUP' || s === 'PICKED_UP')
  ) {
    await step('READY_FOR_PICKUP');
  }
  return status;
}

module.exports = { transition, recomputeOrderStatus, isAllowed };
