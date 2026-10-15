'use strict';

/**
 * Orders after checkout: customer views and cancellation, payment confirmation,
 * the vendor's accept / preparing / ready workflow, admin cancellation and the
 * automatic expiry of unpaid orders and unanswered shop parts.
 *
 * Stock accounting:
 *   checkout        reserved_qty += qty            (held while unpaid)
 *   payment         stock_qty -= qty, reserved_qty -= qty   (sold)
 *   unpaid expiry / cancel   reserved_qty -= qty   (released)
 *   paid part rejected / cancelled   stock_qty += qty      (returned to the shelf)
 *
 * Money movements (refunds for rejected or cancelled paid parts) are handled by
 * the payments phase from the statuses recorded here.
 */

const db = require('../config/database');
const settings = require('./settings.service');
const notifications = require('./notification.service');
const stock = require('./stock.service');
const audit = require('./audit.service');
const vendorService = require('./vendor.service');
const { transition, recomputeOrderStatus } = require('./orderStatus.service');
const deliveryFlow = require('./deliveryFlow');
const { decryptField } = require('../utils/crypto');
const AppError = require('../utils/AppError');
const { publicUrl } = require('../utils/media');
const logger = require('../utils/logger');

const TERMINAL = ['DELIVERED', 'CANCELLED', 'FAILED', 'REFUNDED'];
const toNairobi = (t) => new Date(new Date(t).getTime() + 3 * 60 * 60 * 1000);
const clock = (t) => toNairobi(t).toISOString().slice(11, 16);
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** "Tue 15 Oct, 10:00–11:00" (Nairobi time). */
function slotText(start) {
  const s = toNairobi(start);
  const end = toNairobi(new Date(start).getTime() + 60 * 60 * 1000);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${DAYS[s.getUTCDay()]} ${s.getUTCDate()} ${months[s.getUTCMonth()]}, ${s.toISOString().slice(11, 16)}–${end.toISOString().slice(11, 16)}`;
}

const SYSTEM = Object.freeze({ type: 'SYSTEM' });

// -----------------------------------------------------------------------------
// Reading orders
// -----------------------------------------------------------------------------

async function loadParts(q, orderId) {
  const { rows } = await q.query(
    `SELECT ov.id, ov.shop_id, ov.status, ov.subtotal_cents, ov.commission_bps, ov.commission_cents,
            ov.vendor_payout_cents, ov.accept_deadline_at, ov.accepted_at, ov.ready_at, ov.picked_up_at,
            ov.rejection_reason, s.name::text AS shop_name, s.slug AS shop_slug, s.logo_key, s.vendor_id,
            coalesce((SELECT json_agg(json_build_object(
                        'id', oi.id, 'productId', oi.product_id, 'name', oi.product_name,
                        'optionId', oi.option_id, 'optionLabel', oi.option_label,
                        'unitPriceCents', oi.unit_price_cents, 'quantity', oi.quantity, 'lineTotalCents', oi.line_total_cents)
                      ORDER BY oi.created_at)
                      FROM order_items oi WHERE oi.order_vendor_id = ov.id), '[]') AS items
       FROM order_vendors ov JOIN shops s ON s.id = ov.shop_id
      WHERE ov.order_id = $1
      ORDER BY s.name`,
    [orderId],
  );
  return rows;
}

async function loadDelivery(q, orderId) {
  const { rows } = await q.query(
    `SELECT d.id, d.status, d.route_distance_m, d.delivery_fee_cents, d.current_rider_id,
            coalesce((SELECT json_agg(json_build_object(
                        'sequence', st.sequence, 'type', st.type, 'status', st.status,
                        'orderVendorId', st.order_vendor_id, 'shopName', sh.name::text)
                      ORDER BY st.sequence)
                      FROM delivery_stops st
                      LEFT JOIN order_vendors ov ON ov.id = st.order_vendor_id
                      LEFT JOIN shops sh ON sh.id = ov.shop_id
                     WHERE st.delivery_id = d.id), '[]') AS stops
       FROM deliveries d WHERE d.order_id = $1`,
    [orderId],
  );
  return rows[0] || null;
}

async function timeline(q, orderId) {
  const { rows } = await q.query(
    `SELECT to_status, actor_type, note, created_at FROM order_status_history
      WHERE order_id = $1 AND scope = 'ORDER' ORDER BY id`,
    [orderId],
  );
  return rows.map((r) => ({ status: r.to_status, by: r.actor_type, note: r.note, at: r.created_at }));
}

function partToApi(p) {
  return {
    orderVendorId: p.id,
    shop: { id: p.shop_id, name: p.shop_name, slug: p.shop_slug, logoUrl: publicUrl(p.logo_key) },
    status: p.status,
    subtotalCents: p.subtotal_cents,
    items: p.items,
    acceptDeadlineAt: p.accept_deadline_at,
    rejectionReason: p.rejection_reason,
  };
}

/** How the order was paid: M-Pesa, or the card's brand and last four digits (UPDATE-5). */
async function paidWith(q, orderId) {
  const { rows } = await q.query(
    `SELECT method, card_brand, card_last4 FROM payments
      WHERE order_id = $1 AND status IN ('SUCCESSFUL', 'PARTIALLY_REFUNDED', 'REFUNDED') LIMIT 1`,
    [orderId],
  );
  if (!rows.length) return null;
  const p = rows[0];
  if (p.method !== 'CARD') return { method: 'MPESA', label: 'M-Pesa' };
  const brand = { VISA: 'Visa', MASTERCARD: 'Mastercard' }[p.card_brand] || 'Card';
  return { method: 'CARD', label: p.card_last4 ? `${brand} •••• ${p.card_last4}` : brand };
}

/** The promo code used on the order, if any (UPDATE-7). */
async function promoUsed(q, orderId) {
  const { rows } = await q.query(
    `SELECT pc.code, pc.funded_by, r.discount_cents FROM promo_redemptions r JOIN promo_codes pc ON pc.id = r.promo_id
      WHERE r.order_id = $1`,
    [orderId],
  );
  return rows[0] ? { code: rows[0].code, fundedBy: rows[0].funded_by, discountCents: rows[0].discount_cents } : null;
}

async function detail(q, order) {
  const [parts, delivery, history, paid, promo] = await Promise.all([
    loadParts(q, order.id),
    loadDelivery(q, order.id),
    timeline(q, order.id),
    paidWith(q, order.id),
    promoUsed(q, order.id),
  ]);
  const customerMayCancel = await canCustomerCancel(q, order, parts);
  return {
    id: order.id,
    orderNumber: order.order_number,
    status: order.status,
    paymentStatus: order.payment_status,
    paidWith: paid,
    placedAt: order.placed_at,
    // A one-hour delivery slot, when the customer scheduled one (UPDATE-8).
    scheduledFor: order.scheduled_for ?? null,
    paymentDueAt: order.payment_due_at,
    totals: {
      itemsSubtotalCents: order.items_subtotal_cents,
      deliveryFeeCents: order.delivery_fee_cents,
      serviceFeeCents: order.service_fee_cents,
      discountCents: order.discount_cents,
      totalCents: order.total_cents,
      currency: order.currency,
    },
    promo,
    delivery: {
      address: order.delivery_address_text,
      instructions: order.delivery_instructions,
      status: delivery ? delivery.status : null,
      distanceKm: delivery ? Math.round(delivery.route_distance_m / 100) / 10 : null,
      stops: delivery ? delivery.stops : [],
    },
    shops: parts.map(partToApi),
    timeline: history,
    cancelledAt: order.cancelled_at,
    cancelReason: order.cancel_reason,
    customerMayCancel,
  };
}

async function canCustomerCancel(q, order, parts) {
  if (order.status === 'PENDING_PAYMENT') return true;
  if (order.status !== 'PAYMENT_CONFIRMED') return false;
  if (!(await settings.get('orders.customer_cancel_before_accept', q))) return false;
  return parts.every((p) => p.status === 'PENDING');
}

async function getForCustomer(customerId, orderId) {
  const { rows } = await db.query('SELECT * FROM orders WHERE id = $1 AND customer_id = $2', [orderId, customerId]);
  if (!rows.length) throw new AppError('NOT_FOUND', 'Order not found.');
  return detail(db, rows[0]);
}

async function listForCustomer(customerId, { status, page, limit }) {
  const { rows } = await db.query(
    `SELECT o.id, o.order_number, o.status, o.payment_status, o.total_cents, o.placed_at,
            (SELECT count(*) FROM order_vendors ov WHERE ov.order_id = o.id) AS shop_count,
            (SELECT string_agg(s.name::text, ', ' ORDER BY s.name) FROM order_vendors ov JOIN shops s ON s.id = ov.shop_id
              WHERE ov.order_id = o.id) AS shop_names,
            count(*) OVER () AS total
       FROM orders o
      WHERE o.customer_id = $1 AND ($2::order_status IS NULL OR o.status = $2)
      ORDER BY o.placed_at DESC LIMIT $3 OFFSET $4`,
    [customerId, status ?? null, limit, (page - 1) * limit],
  );
  return {
    items: rows.map((r) => ({
      id: r.id,
      orderNumber: r.order_number,
      status: r.status,
      paymentStatus: r.payment_status,
      totalCents: r.total_cents,
      shopCount: r.shop_count,
      shops: r.shop_names,
      placedAt: r.placed_at,
    })),
    meta: { page, limit, total: rows[0] ? rows[0].total : 0 },
  };
}

// -----------------------------------------------------------------------------
// Stock helpers (inside the caller's transaction)
// -----------------------------------------------------------------------------

/** Unpaid order ends: give held stock back to other customers. */
async function releaseReservations(q, orderId) {
  const { rows } = await q.query(
    `UPDATE stock_reservations r SET released_at = now()
       FROM order_vendors ov
      WHERE r.order_vendor_id = ov.id AND ov.order_id = $1 AND r.released_at IS NULL AND r.converted_at IS NULL
      RETURNING r.product_id, r.option_id, r.quantity`,
    [orderId],
  );
  for (const r of rows) {
    await stock.move(q, { productId: r.product_id, optionId: r.option_id }, { reserved: -r.quantity });
  }
}

/** A paid shop part will not be delivered: return its items to the shelf. */
async function restockPart(q, orderVendorId) {
  const { rows } = await q.query('SELECT product_id, option_id, quantity FROM order_items WHERE order_vendor_id = $1', [
    orderVendorId,
  ]);
  for (const r of rows) {
    await stock.move(q, { productId: r.product_id, optionId: r.option_id }, { stock: r.quantity });
    await stock.rearmAlerts(q, r.product_id);
  }
}

/** A declined part's pickup is skipped; if the rider has already collected everything else, they move on. */
async function skipPickup(q, orderVendorId) {
  const { rows } = await q.query(
    `UPDATE delivery_stops SET status = 'SKIPPED'
      WHERE order_vendor_id = $1 AND status IN ('PENDING', 'EN_ROUTE', 'ARRIVED')
      RETURNING delivery_id`,
    [orderVendorId],
  );
  if (rows[0]) await deliveryFlow.advanceIfPickupsDone(q, rows[0].delivery_id);
}

function cancelDelivery(q, orderId, note) {
  return deliveryFlow.cancelDeliveryForOrder(q, orderId, note);
}

// -----------------------------------------------------------------------------
// Payment confirmation (called by the payments phase once the provider confirms)
// -----------------------------------------------------------------------------

/**
 * Marks an order paid: stock held for it becomes sold, each shop gets the order
 * with an acceptance deadline. Idempotent: an already-paid order is left alone.
 */
async function markPaid(q, orderId, { reference }) {
  const { rows } = await q.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
  const order = rows[0];
  if (!order) throw new AppError('NOT_FOUND', 'Order not found.');
  if (order.payment_status === 'SUCCESSFUL') return false;
  if (order.status !== 'PENDING_PAYMENT') {
    throw new AppError('INVALID_STATE', `Payment arrived for an order that is ${order.status}.`);
  }

  await q.query(`UPDATE orders SET payment_status = 'SUCCESSFUL' WHERE id = $1`, [orderId]);
  await transition(q, {
    scope: 'ORDER',
    id: orderId,
    orderId,
    from: 'PENDING_PAYMENT',
    to: 'PAYMENT_CONFIRMED',
    actor: SYSTEM,
    note: `Payment confirmed (${reference})`,
  });

  const { rows: reservations } = await q.query(
    `UPDATE stock_reservations r SET converted_at = now()
       FROM order_vendors ov
      WHERE r.order_vendor_id = ov.id AND ov.order_id = $1 AND r.released_at IS NULL AND r.converted_at IS NULL
      RETURNING r.product_id, r.option_id, r.quantity`,
    [orderId],
  );
  for (const r of reservations) {
    const line = { productId: r.product_id, optionId: r.option_id };
    await stock.move(q, line, { stock: -r.quantity, reserved: -r.quantity });
    await stock.alertIfLow(q, line);
  }

  const minutes = Number(await settings.get('orders.vendor_accept_timeout_minutes', q));
  const { rows: parts } = await q.query(
    // A scheduled order can be accepted until 15 minutes before its slot (never less than the usual time),
    // so an order placed tonight for tomorrow is not declined while the shop is closed.
    `UPDATE order_vendors ov
        SET accept_deadline_at = greatest(now() + make_interval(mins => $2), $3::timestamptz - interval '15 minutes')
       FROM shops s WHERE ov.order_id = $1 AND s.id = ov.shop_id
     RETURNING ov.id, s.vendor_id, ov.subtotal_cents, s.id AS shop_id, s.name::text AS shop_name, ov.accept_deadline_at`,
    [orderId, minutes, order.scheduled_for],
  );
  for (const p of parts) {
    await notifications.notifyUser(q, p.vendor_id, {
      app: 'VENDOR',
      type: 'NEW_ORDER',
      title: 'New order',
      body: order.scheduled_for
        ? `${p.shop_name} · order ${order.order_number}: KES ${p.subtotal_cents / 100}, to deliver ${slotText(order.scheduled_for)}. Accept by ${clock(p.accept_deadline_at)}.`
        : `${p.shop_name} · order ${order.order_number}: KES ${p.subtotal_cents / 100}. Accept within ${minutes} minutes.`,
      data: { orderVendorId: p.id, shopId: p.shop_id }, // the seller app switches to this branch
    });
  }
  await notifications.notifyUser(q, order.customer_id, {
    app: 'CUSTOMER',
    type: 'PAYMENT_CONFIRMED',
    title: 'Payment received',
    body: `We've sent order ${order.order_number} to the shop${parts.length > 1 ? 's' : ''}.`,
    data: { orderId },
  });
  return true;
}

// -----------------------------------------------------------------------------
// Customer cancellation
// -----------------------------------------------------------------------------

async function cancelByCustomer(customerId, orderId, { reason }) {
  await db.withTransaction(async (c) => {
    const { rows } = await c.query('SELECT * FROM orders WHERE id = $1 AND customer_id = $2 FOR UPDATE', [
      orderId,
      customerId,
    ]);
    const order = rows[0];
    if (!order) throw new AppError('NOT_FOUND', 'Order not found.');
    const parts = await loadParts(c, orderId);
    if (!(await canCustomerCancel(c, order, parts))) {
      throw new AppError(
        'ORDER_NOT_CANCELLABLE',
        'A shop has already accepted this order, so it can no longer be cancelled here. Contact support.',
      );
    }
    const actor = { type: 'CUSTOMER', id: customerId };
    const paid = order.payment_status === 'SUCCESSFUL';

    for (const p of parts.filter((x) => x.status === 'PENDING')) {
      await transition(c, {
        scope: 'ORDER_VENDOR',
        id: p.id,
        orderId,
        orderVendorId: p.id,
        from: p.status,
        to: 'CANCELLED',
        actor,
      });
      if (paid) await restockPart(c, p.id);
      await notifications.notifyUser(c, p.vendor_id, {
        app: 'VENDOR',
        type: 'ORDER_CANCELLED',
        title: 'Order cancelled',
        body: `The customer cancelled order ${order.order_number}.`,
        data: { orderVendorId: p.id },
      });
    }
    if (!paid) await releaseReservations(c, orderId);
    await transition(c, {
      scope: 'ORDER',
      id: orderId,
      orderId,
      from: order.status,
      to: 'CANCELLED',
      actor,
      note: reason ?? null,
      extraSet: 'cancelled_at = now()', // required by the orders table whenever status is CANCELLED
    });
    await c.query(`UPDATE orders SET cancelled_by_type = 'CUSTOMER', cancel_reason = $2 WHERE id = $1`, [
      orderId,
      reason ?? 'Cancelled by customer',
    ]);
    await cancelDelivery(c, orderId, 'Order cancelled by customer');
  });
  return getForCustomer(customerId, orderId);
}

// -----------------------------------------------------------------------------
// Vendor workflow
// -----------------------------------------------------------------------------

async function vendorPart(q, userId, orderVendorId, { forUpdate = false } = {}) {
  const v = await vendorService.load(q, userId);
  const { rows } = await q.query(
    `SELECT ov.*, o.order_number, o.payment_status, o.status AS order_status, o.customer_id, o.placed_at, o.scheduled_for,
            o.delivery_instructions, u.full_name AS customer_name, co.name AS county_name, sc.name AS sub_county_name,
            d.current_rider_id, ru.full_name AS rider_name, ru.phone_e164 AS rider_phone, ru.profile_photo_key AS rider_photo,
            r.vehicle_type, r.vehicle_make, r.vehicle_color, r.plate_number
       FROM order_vendors ov
       JOIN orders o ON o.id = ov.order_id
       JOIN users u ON u.id = o.customer_id
       LEFT JOIN deliveries d ON d.order_id = o.id
       LEFT JOIN users ru ON ru.id = d.current_rider_id
       LEFT JOIN riders r ON r.user_id = d.current_rider_id
       JOIN counties co ON co.id = o.delivery_county_id
       LEFT JOIN sub_counties sc ON sc.id = o.delivery_sub_county_id
      WHERE ov.id = $1 AND ov.shop_id = $2
      ${forUpdate ? 'FOR UPDATE OF ov, o' : ''}`,
    [orderVendorId, v.shop_id],
  );
  // Vendors only ever see paid orders: an unpaid order is not theirs to prepare yet.
  if (!rows.length || !['SUCCESSFUL', 'REFUNDED'].includes(rows[0].payment_status))
    throw new AppError('NOT_FOUND', 'Order not found.');
  return rows[0];
}

/**
 * What a vendor sees. Privacy: the customer's first name and area only - never
 * the exact address or phone (the rider gets directions in the delivery phase).
 */
async function vendorView(q, part) {
  const { rows: items } = await q.query(
    `SELECT product_id, product_name, unit_price_cents, quantity, line_total_cents
       FROM order_items WHERE order_vendor_id = $1 ORDER BY created_at`,
    [part.id],
  );
  return {
    orderVendorId: part.id,
    orderNumber: part.order_number,
    status: part.status,
    placedAt: part.placed_at,
    acceptDeadlineAt: part.accept_deadline_at,
    scheduledFor: part.scheduled_for ?? null,
    customer: {
      firstName: String(part.customer_name).split(' ')[0],
      area: part.sub_county_name ? `${part.sub_county_name}, ${part.county_name}` : part.county_name,
    },
    items: items.map((i) => ({
      productId: i.product_id,
      name: i.product_name,
      unitPriceCents: i.unit_price_cents,
      quantity: i.quantity,
      lineTotalCents: i.line_total_cents,
    })),
    subtotalCents: part.subtotal_cents,
    // The shop's own promo code (UPDATE-7): it comes off the shop's payout. AfriCart codes do not.
    shopDiscountCents: part.shop_discount_cents,
    commissionCents: part.commission_cents,
    commissionBps: part.commission_bps,
    payoutCents: part.vendor_payout_cents,
    rejectionReason: part.rejection_reason,
    // Once a rider is assigned: who is coming, and the code they must type in when collecting.
    rider: part.current_rider_id
      ? {
          name: part.rider_name,
          phone: part.rider_phone,
          photoUrl: publicUrl(part.rider_photo),
          vehicle: {
            type: part.vehicle_type,
            make: part.vehicle_make,
            color: part.vehicle_color,
            plateNumber: part.plate_number,
          },
        }
      : null,
    pickupCode:
      part.pickup_code_encrypted && ['ACCEPTED', 'PREPARING', 'READY_FOR_PICKUP'].includes(part.status)
        ? decryptField(part.pickup_code_encrypted)
        : null,
  };
}

async function listForVendor(userId, { status, page, limit }) {
  const v = await vendorService.load(db, userId);
  const { rows } = await db.query(
    `SELECT ov.id, ov.status, ov.subtotal_cents, ov.vendor_payout_cents, ov.accept_deadline_at, o.order_number, o.placed_at,
            o.scheduled_for,
            (SELECT sum(quantity) FROM order_items WHERE order_vendor_id = ov.id) AS item_count,
            count(*) OVER () AS total
       FROM order_vendors ov JOIN orders o ON o.id = ov.order_id
      WHERE ov.shop_id = $1 AND o.payment_status IN ('SUCCESSFUL', 'REFUNDED')
        AND ($2::order_vendor_status IS NULL OR ov.status = $2)
      ORDER BY (ov.status = 'PENDING') DESC, o.placed_at DESC
      LIMIT $3 OFFSET $4`,
    [v.shop_id, status ?? null, limit, (page - 1) * limit],
  );
  return {
    items: rows.map((r) => ({
      orderVendorId: r.id,
      orderNumber: r.order_number,
      status: r.status,
      itemCount: r.item_count,
      subtotalCents: r.subtotal_cents,
      payoutCents: r.vendor_payout_cents,
      acceptDeadlineAt: r.accept_deadline_at,
      scheduledFor: r.scheduled_for ?? null,
      placedAt: r.placed_at,
    })),
    meta: { page, limit, total: rows[0] ? rows[0].total : 0 },
  };
}

async function getForVendor(userId, orderVendorId) {
  return vendorView(db, await vendorPart(db, userId, orderVendorId));
}

const VENDOR_ACTIONS = {
  accept: { to: 'ACCEPTED', set: 'accepted_at = now()', notice: 'accepted your order' },
  preparing: { to: 'PREPARING', set: '', notice: 'is preparing your order' },
  ready: { to: 'READY_FOR_PICKUP', set: 'ready_at = now()', notice: 'has your order ready for pickup' },
  reject: { to: 'REJECTED', set: '', notice: 'could not fulfil its part of your order' },
};

async function vendorAction(userId, orderVendorId, action, { reason } = {}) {
  const spec = VENDOR_ACTIONS[action];
  await db.withTransaction(async (c) => {
    const part = await vendorPart(c, userId, orderVendorId, { forUpdate: true });
    if (action === 'accept' && part.accept_deadline_at && new Date(part.accept_deadline_at) < new Date()) {
      throw new AppError('INVALID_STATE', 'The time to accept this order has passed.');
    }
    const actor = { type: 'VENDOR', id: userId };
    if (action === 'reject') {
      // The reason must be stored first: the table requires one whenever the status is REJECTED.
      await c.query('UPDATE order_vendors SET rejection_reason = $2 WHERE id = $1', [part.id, reason]);
      await transition(c, {
        scope: 'ORDER_VENDOR',
        id: part.id,
        orderId: part.order_id,
        orderVendorId: part.id,
        from: part.status,
        to: spec.to,
        actor,
        note: reason,
      });
      await restockPart(c, part.id);
      await skipPickup(c, part.id);
    } else {
      await transition(c, {
        scope: 'ORDER_VENDOR',
        id: part.id,
        orderId: part.order_id,
        orderVendorId: part.id,
        from: part.status,
        to: spec.to,
        actor,
        extraSet: spec.set, // e.g. accepted_at = now()
      });
    }
    const orderStatus = await recomputeOrderStatus(c, part.order_id);
    const { rows: shop } = await c.query('SELECT name::text AS name FROM shops WHERE id = $1', [part.shop_id]);
    await notifications.notifyUser(c, part.customer_id, {
      app: 'CUSTOMER',
      type: `ORDER_PART_${spec.to}`,
      title: `Order ${part.order_number}`,
      body: `${shop[0].name} ${spec.notice}${action === 'reject' && reason ? `: ${reason}` : ''}.`,
      data: { orderId: part.order_id, orderStatus },
    });
  });
  if (action === 'accept' || action === 'ready') {
    // Look for a rider straight away rather than waiting for the next dispatch round.
    require('./dispatch.service')
      .dispatchOrder(orderVendorId)
      .catch((err) => logger.warn({ err }, 'Immediate dispatch failed; the dispatch job will retry'));
  }
  return getForVendor(userId, orderVendorId);
}

// -----------------------------------------------------------------------------
// Admin
// -----------------------------------------------------------------------------

async function listForAdmin({ status, q, countyId, shopId, from, to, page, limit }) {
  const like = q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null;
  const { rows } = await db.query(
    `SELECT o.id, o.order_number, o.status, o.payment_status, o.total_cents, o.placed_at, o.delivery_county_id,
            co.name AS county_name, u.full_name AS customer_name,
            (SELECT count(*) FROM order_vendors ov WHERE ov.order_id = o.id) AS shop_count,
            count(*) OVER () AS total
       FROM orders o
       JOIN users u ON u.id = o.customer_id
       JOIN counties co ON co.id = o.delivery_county_id
      WHERE ($1::order_status IS NULL OR o.status = $1)
        AND ($2::text IS NULL OR o.order_number ILIKE $2 OR u.full_name ILIKE $2)
        AND ($3::smallint IS NULL OR o.delivery_county_id = $3)
        AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM order_vendors ov WHERE ov.order_id = o.id AND ov.shop_id = $4))
        AND ($5::timestamptz IS NULL OR o.placed_at >= $5)
        AND ($6::timestamptz IS NULL OR o.placed_at < $6)
      ORDER BY o.placed_at DESC LIMIT $7 OFFSET $8`,
    [status ?? null, like, countyId ?? null, shopId ?? null, from ?? null, to ?? null, limit, (page - 1) * limit],
  );
  return {
    items: rows.map((r) => ({
      id: r.id,
      orderNumber: r.order_number,
      status: r.status,
      paymentStatus: r.payment_status,
      totalCents: r.total_cents,
      customer: r.customer_name,
      county: r.county_name,
      shopCount: r.shop_count,
      placedAt: r.placed_at,
    })),
    meta: { page, limit, total: rows[0] ? rows[0].total : 0 },
  };
}

async function getForAdmin(orderId) {
  const { rows } = await db.query(
    `SELECT o.*, u.full_name AS customer_name, u.phone_e164 AS customer_phone
       FROM orders o JOIN users u ON u.id = o.customer_id WHERE o.id = $1`,
    [orderId],
  );
  if (!rows.length) throw new AppError('NOT_FOUND', 'Order not found.');
  const base = await detail(db, rows[0]);
  const parts = await loadParts(db, orderId);
  return {
    ...base,
    customer: { id: rows[0].customer_id, fullName: rows[0].customer_name, phone: rows[0].customer_phone },
    deliveryId: (await db.query('SELECT id FROM deliveries WHERE order_id = $1', [orderId])).rows[0]?.id ?? null,
    shops: parts.map((p) => ({
      ...partToApi(p),
      commissionBps: p.commission_bps,
      commissionCents: p.commission_cents,
      vendorPayoutCents: p.vendor_payout_cents,
    })),
    settingsSnapshot: rows[0].settings_snapshot,
  };
}

async function cancelByAdmin(orderId, auth, { reason }, ctx) {
  await db.withTransaction(async (c) => {
    const { rows } = await c.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    const order = rows[0];
    if (!order) throw new AppError('NOT_FOUND', 'Order not found.');
    if (TERMINAL.includes(order.status))
      throw new AppError('ORDER_NOT_CANCELLABLE', `This order is already ${order.status}.`);
    const actor = { type: 'ADMIN', id: auth.userId };
    const paid = order.payment_status === 'SUCCESSFUL';

    // Checks the workflow first, so a status that may not be cancelled is refused before anything changes.
    await transition(c, {
      scope: 'ORDER',
      id: orderId,
      orderId,
      from: order.status,
      to: 'CANCELLED',
      actor,
      note: reason,
      extraSet: 'cancelled_at = now()',
    });
    const parts = await loadParts(c, orderId);
    for (const p of parts.filter((x) => !['REJECTED', 'CANCELLED', 'PICKED_UP'].includes(x.status))) {
      await transition(c, {
        scope: 'ORDER_VENDOR',
        id: p.id,
        orderId,
        orderVendorId: p.id,
        from: p.status,
        to: 'CANCELLED',
        actor,
        note: reason,
      });
      if (paid) await restockPart(c, p.id);
      await notifications.notifyUser(c, p.vendor_id, {
        app: 'VENDOR',
        type: 'ORDER_CANCELLED',
        title: 'Order cancelled by AfriCart',
        body: `Order ${order.order_number}: ${reason}`,
        data: { orderVendorId: p.id },
      });
    }
    if (!paid) await releaseReservations(c, orderId);
    await c.query(`UPDATE orders SET cancelled_by_type = 'ADMIN', cancel_reason = $2 WHERE id = $1`, [orderId, reason]);
    await cancelDelivery(c, orderId, `Cancelled by admin: ${reason}`);
    await notifications.notifyUser(c, order.customer_id, {
      app: 'CUSTOMER',
      type: 'ORDER_CANCELLED',
      title: 'Your order was cancelled',
      body: `Order ${order.order_number}: ${reason}${paid ? ' Your payment will be refunded.' : ''}`,
      data: { orderId },
    });
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'ORDER_CANCELLED',
      targetType: 'ORDER',
      targetId: orderId,
      targetLabel: order.order_number,
      previous: { status: order.status, paymentStatus: order.payment_status },
      next: { status: 'CANCELLED' },
      reason,
      ctx,
    });
  });
  return getForAdmin(orderId);
}

// -----------------------------------------------------------------------------
// Background jobs (safe to run on several servers at once: SKIP LOCKED)
// -----------------------------------------------------------------------------

/** Unpaid orders past their payment window fail, and their stock is released. */
async function expireUnpaidOrders({ batch = 100 } = {}) {
  return db.withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT id FROM orders WHERE status = 'PENDING_PAYMENT' AND payment_due_at < now()
        ORDER BY payment_due_at LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [batch],
    );
    for (const { id } of rows) {
      await releaseReservations(c, id);
      await transition(c, {
        scope: 'ORDER',
        id,
        orderId: id,
        from: 'PENDING_PAYMENT',
        to: 'FAILED',
        actor: SYSTEM,
        note: 'Payment not received in time',
      });
      await c.query(
        `UPDATE orders SET payment_status = 'FAILED' WHERE id = $1 AND payment_status IN ('PENDING', 'INITIATED')`,
        [id],
      );
      await cancelDelivery(c, id, 'Payment not received in time');
    }
    return rows.length;
  });
}

/** Shops that did not answer a paid order in time are treated as declining it. */
async function expireVendorAcceptance({ batch = 100 } = {}) {
  return db.withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT ov.id, ov.order_id, o.customer_id, o.order_number, s.name::text AS shop_name
         FROM order_vendors ov JOIN orders o ON o.id = ov.order_id JOIN shops s ON s.id = ov.shop_id
        WHERE ov.status = 'PENDING' AND ov.accept_deadline_at < now() AND o.payment_status = 'SUCCESSFUL'
        ORDER BY ov.accept_deadline_at LIMIT $1 FOR UPDATE OF ov SKIP LOCKED`,
      [batch],
    );
    for (const p of rows) {
      const reason = 'The shop did not respond in time';
      await c.query('UPDATE order_vendors SET rejection_reason = $2 WHERE id = $1', [p.id, reason]);
      await transition(c, {
        scope: 'ORDER_VENDOR',
        id: p.id,
        orderId: p.order_id,
        orderVendorId: p.id,
        from: 'PENDING',
        to: 'REJECTED',
        actor: SYSTEM,
        note: reason,
      });
      await restockPart(c, p.id);
      await skipPickup(c, p.id);
      await recomputeOrderStatus(c, p.order_id);
      await notifications.notifyUser(c, p.customer_id, {
        app: 'CUSTOMER',
        type: 'ORDER_PART_REJECTED',
        title: `Order ${p.order_number}`,
        body: `${p.shop_name} did not respond in time; that part of your order will be refunded.`,
        data: { orderId: p.order_id },
      });
    }
    return rows.length;
  });
}

module.exports = {
  getForCustomer,
  listForCustomer,
  cancelByCustomer,
  markPaid,
  listForVendor,
  getForVendor,
  vendorAction,
  listForAdmin,
  getForAdmin,
  cancelByAdmin,
  expireUnpaidOrders,
  expireVendorAcceptance,
  releaseReservations,
};
