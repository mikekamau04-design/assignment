'use strict';

/**
 * The delivery itself (Section 13): one rider collects from every shop, then
 * delivers to the customer.
 *
 *   ASSIGNED -> start -> EN_ROUTE_TO_PICKUP -> arrived -> PICKING_UP
 *     -> picked-up (vendor's pickup code) -> next shop ... -> ALL_COLLECTED
 *     -> depart -> OUT_FOR_DELIVERY -> complete (customer's PIN) -> DELIVERED
 *
 * Privacy (Section 32):
 *   - the rider sees the customer's exact address (never the phone: calls are masked) only once every
 *     item is collected; before that, the area only
 *   - the customer sees the rider's location only while their delivery is active
 */

const crypto = require('node:crypto');
const db = require('../config/database');
const settings = require('./settings.service');
const settlement = require('./settlement.service');
const notifications = require('./notification.service');
const securityEvents = require('./securityEvent.service');
const dispatch = require('./dispatch.service');
const { transition } = require('./orderStatus.service');
const { releaseRider, advanceIfPickupsDone, ACTIVE_DELIVERY } = require('./deliveryFlow');
const { haversine } = require('./routing.service');
const AppError = require('../utils/AppError');
const { decryptField } = require('../utils/crypto');
const { publicUrl } = require('../utils/media');

const riderActor = (riderId) => ({ type: 'RIDER', id: riderId });
const km = (m) => Math.round(m / 100) / 10;

// -----------------------------------------------------------------------------
// Loading
// -----------------------------------------------------------------------------

async function lockOwnDelivery(c, riderId, deliveryId) {
  const { rows } = await c.query(
    `SELECT d.*, o.status AS order_status, o.order_number, o.customer_id
       FROM deliveries d JOIN orders o ON o.id = d.order_id
      WHERE d.id = $1 FOR UPDATE OF d, o`,
    [deliveryId],
  );
  const d = rows[0];
  if (!d || d.current_rider_id !== riderId) throw new AppError('NOT_FOUND', 'Delivery not found.');
  return d;
}

async function stopsOf(q, deliveryId) {
  const { rows } = await q.query(
    `SELECT st.id, st.sequence, st.type, st.status, st.order_vendor_id, st.arrived_at, st.completed_at,
            ST_Y(st.location::geometry) AS lat, ST_X(st.location::geometry) AS lng,
            ov.status AS part_status, s.name::text AS shop_name, s.address_text AS shop_address, s.phone_e164 AS shop_phone,
            s.vendor_id,
            coalesce((SELECT json_agg(json_build_object('name', oi.product_name, 'quantity', oi.quantity) ORDER BY oi.created_at)
                        FROM order_items oi WHERE oi.order_vendor_id = ov.id), '[]') AS items
       FROM delivery_stops st
       LEFT JOIN order_vendors ov ON ov.id = st.order_vendor_id
       LEFT JOIN shops s ON s.id = ov.shop_id
      WHERE st.delivery_id = $1
      ORDER BY st.sequence`,
    [deliveryId],
  );
  return rows;
}

// -----------------------------------------------------------------------------
// Rider views
// -----------------------------------------------------------------------------

async function currentOffer(riderId) {
  const { rows } = await db.query(
    `SELECT a.id AS assignment_id, a.offer_expires_at, d.id AS delivery_id, d.route_distance_m, d.rider_earning_cents,
            o.order_number, co.name AS county, sc.name AS sub_county,
            ST_Distance(l.location, (SELECT st.location FROM delivery_stops st WHERE st.delivery_id = d.id AND st.type = 'PICKUP'
                                      AND st.status = 'PENDING' ORDER BY st.sequence LIMIT 1)) AS to_first_pickup_m,
            (SELECT json_agg(s.name::text ORDER BY st.sequence) FROM delivery_stops st
               JOIN order_vendors ov ON ov.id = st.order_vendor_id JOIN shops s ON s.id = ov.shop_id
              WHERE st.delivery_id = d.id AND st.status = 'PENDING') AS shops
       FROM rider_assignments a
       JOIN deliveries d ON d.id = a.delivery_id
       JOIN orders o ON o.id = d.order_id
       JOIN counties co ON co.id = o.delivery_county_id
       LEFT JOIN sub_counties sc ON sc.id = o.delivery_sub_county_id
       LEFT JOIN rider_locations l ON l.rider_id = a.rider_id
      WHERE a.rider_id = $1 AND a.status = 'OFFERED' AND a.offer_expires_at > now()`,
    [riderId],
  );
  const o = rows[0];
  if (!o) return null;
  return {
    offerId: o.assignment_id,
    deliveryId: o.delivery_id,
    orderNumber: o.order_number,
    expiresAt: o.offer_expires_at,
    pickups: o.shops || [],
    dropoffArea: o.sub_county ? `${o.sub_county}, ${o.county}` : o.county,
    routeKm: km(o.route_distance_m),
    distanceToFirstPickupKm: o.to_first_pickup_m === null ? null : km(o.to_first_pickup_m),
    earningCents: o.rider_earning_cents,
  };
}

async function riderView(q, d) {
  const stops = await stopsOf(q, d.id);
  const collected = ['ALL_COLLECTED', 'OUT_FOR_DELIVERY', 'DELIVERED'].includes(d.status);
  const { rows: customer } = await q.query(
    `SELECT u.full_name, u.phone_e164, o.delivery_address_text, o.delivery_instructions,
            ST_Y(o.delivery_location::geometry) AS lat, ST_X(o.delivery_location::geometry) AS lng,
            co.name AS county, sc.name AS sub_county
       FROM orders o JOIN users u ON u.id = o.customer_id JOIN counties co ON co.id = o.delivery_county_id
       LEFT JOIN sub_counties sc ON sc.id = o.delivery_sub_county_id
      WHERE o.id = $1`,
    [d.order_id],
  );
  const c = customer[0];
  return {
    deliveryId: d.id,
    // Lets the rider's app follow this order's live updates (e.g. a shop marking its part ready).
    orderId: d.order_id,
    orderNumber: d.order_number,
    status: d.status,
    routeKm: km(d.route_distance_m),
    earningCents: d.rider_earning_cents,
    stops: stops.map((st) =>
      st.type === 'PICKUP'
        ? {
            stopId: st.id,
            sequence: st.sequence,
            type: 'PICKUP',
            status: st.status,
            shop: { name: st.shop_name, address: st.shop_address, phone: st.shop_phone },
            location: { lat: st.lat, lng: st.lng },
            shopReady: st.part_status === 'READY_FOR_PICKUP',
            items: st.items,
          }
        : {
            stopId: st.id,
            sequence: st.sequence,
            type: 'DROPOFF',
            status: st.status,
            area: c.sub_county ? `${c.sub_county}, ${c.county}` : c.county,
            // Revealed only once everything is collected.
            // No phone number: the rider calls or messages through AfriCart (masked, UPDATE-11).
            customer: collected ? { firstName: c.full_name.split(' ')[0] } : null,
            address: collected ? c.delivery_address_text : null,
            instructions: collected ? c.delivery_instructions : null,
            location: collected ? { lat: c.lat, lng: c.lng } : null,
          },
    ),
  };
}

async function current(riderId) {
  const { rows } = await db.query(
    `SELECT d.*, o.order_number FROM deliveries d JOIN orders o ON o.id = d.order_id
      WHERE d.current_rider_id = $1 AND d.status = ANY($2::delivery_status[])`,
    [riderId, ACTIVE_DELIVERY],
  );
  return rows[0] ? riderView(db, rows[0]) : null;
}

async function history(riderId, { page, limit }) {
  const { rows } = await db.query(
    `SELECT d.id, d.status, d.delivered_at, d.rider_earning_cents, d.route_distance_m, o.order_number,
            count(*) OVER () AS total
       FROM deliveries d
       JOIN orders o ON o.id = d.order_id
       JOIN rider_assignments a ON a.delivery_id = d.id AND a.rider_id = $1 AND a.status = 'COMPLETED'
      ORDER BY coalesce(d.delivered_at, d.updated_at) DESC LIMIT $2 OFFSET $3`,
    [riderId, limit, (page - 1) * limit],
  );
  return {
    items: rows.map((r) => ({
      deliveryId: r.id,
      orderNumber: r.order_number,
      status: r.status,
      deliveredAt: r.delivered_at,
      routeKm: km(r.route_distance_m),
      earningCents: r.status === 'DELIVERED' ? r.rider_earning_cents : 0,
    })),
    meta: { page, limit, total: rows[0] ? rows[0].total : 0 },
  };
}

// -----------------------------------------------------------------------------
// Codes (vendor pickup code, customer delivery PIN)
// -----------------------------------------------------------------------------

function sameCode(encrypted, submitted) {
  const expected = Buffer.from(decryptField(encrypted));
  const given = Buffer.from(String(submitted));
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/**
 * Checks a code, counting wrong attempts. Returns 'OK', 'WRONG' or 'LOCKED'; the
 * caller commits the attempt counter before reporting failure.
 */
async function checkCode(c, { table, id, encrypted, attempts, column }, submitted) {
  const max = Number(await settings.get('delivery.code_max_attempts', c));
  if (!encrypted || attempts >= max) return 'LOCKED';
  if (sameCode(encrypted, submitted)) return 'OK';
  const { rows } = await c.query(
    `UPDATE ${table} SET ${column} = ${column} + 1 WHERE id = $1 RETURNING ${column} AS n`,
    [id],
  );
  return rows[0].n >= max ? 'LOCKED' : 'WRONG';
}

async function reportLockedCode(c, { riderId, what, deliveryId }) {
  await notifications.notifyPermissionHolders(c, 'deliveries.reassign', {
    type: 'DELIVERY_CODE_LOCKED',
    title: `${what} locked`,
    body: `Too many wrong ${what.toLowerCase()} attempts on a delivery. Please check with the rider.`,
    data: { deliveryId, riderId },
  });
}

// -----------------------------------------------------------------------------
// Rider actions
// -----------------------------------------------------------------------------

async function start(riderId, deliveryId) {
  await db.withTransaction(async (c) => {
    const d = await lockOwnDelivery(c, riderId, deliveryId);
    await beginRoute(c, d, riderId);
  });
  return getCurrentById(riderId, deliveryId);
}

/** ASSIGNED -> EN_ROUTE_TO_PICKUP, and the order RIDER_ASSIGNED -> RIDER_GOING_TO_VENDOR. */
async function beginRoute(c, d, riderId) {
  if (d.status !== 'ASSIGNED') return;
  await transition(c, {
    scope: 'DELIVERY',
    id: d.id,
    orderId: d.order_id,
    from: 'ASSIGNED',
    to: 'EN_ROUTE_TO_PICKUP',
    actor: riderActor(riderId),
    extraSet: 'started_at = now()',
  });
  d.status = 'EN_ROUTE_TO_PICKUP';
  if (d.order_status === 'RIDER_ASSIGNED') {
    await transition(c, {
      scope: 'ORDER',
      id: d.order_id,
      orderId: d.order_id,
      from: 'RIDER_ASSIGNED',
      to: 'RIDER_GOING_TO_VENDOR',
      actor: riderActor(riderId),
    });
    d.order_status = 'RIDER_GOING_TO_VENDOR';
  }
}

async function stopOf(c, deliveryId, stopId) {
  const { rows } = await c.query(
    `SELECT st.*, ov.status AS part_status, ov.pickup_code_encrypted, ov.pickup_code_attempts, s.vendor_id, s.name::text AS shop_name
       FROM delivery_stops st LEFT JOIN order_vendors ov ON ov.id = st.order_vendor_id LEFT JOIN shops s ON s.id = ov.shop_id
      WHERE st.id = $1 AND st.delivery_id = $2 FOR UPDATE OF st`,
    [stopId, deliveryId],
  );
  if (!rows.length) throw new AppError('NOT_FOUND', 'Stop not found.');
  return rows[0];
}

async function arrived(riderId, deliveryId, stopId) {
  await db.withTransaction(async (c) => {
    const d = await lockOwnDelivery(c, riderId, deliveryId);
    const st = await stopOf(c, deliveryId, stopId);
    const actor = riderActor(riderId);

    if (st.type === 'DROPOFF') {
      if (d.status !== 'OUT_FOR_DELIVERY')
        throw new AppError('INVALID_STATE', 'Collect every order before going to the customer.');
      await c.query(`UPDATE delivery_stops SET status = 'ARRIVED', arrived_at = now() WHERE id = $1`, [st.id]);
      await notifications.notifyUser(c, d.customer_id, {
        app: 'CUSTOMER',
        type: 'RIDER_ARRIVED',
        title: 'Your rider has arrived',
        body: 'Please meet the rider and give them your delivery PIN.',
        data: { orderId: d.order_id },
      });
      return;
    }
    if (st.status !== 'PENDING') throw new AppError('INVALID_STATE', `This stop is ${st.status}.`);
    await beginRoute(c, d, riderId);
    if (d.status === 'EN_ROUTE_TO_PICKUP') {
      await transition(c, {
        scope: 'DELIVERY',
        id: d.id,
        orderId: d.order_id,
        from: 'EN_ROUTE_TO_PICKUP',
        to: 'PICKING_UP',
        actor,
      });
    }
    if (d.order_status === 'RIDER_GOING_TO_VENDOR') {
      await transition(c, {
        scope: 'ORDER',
        id: d.order_id,
        orderId: d.order_id,
        from: 'RIDER_GOING_TO_VENDOR',
        to: 'PICKING_UP',
        actor,
      });
    }
    await c.query(`UPDATE delivery_stops SET status = 'ARRIVED', arrived_at = now() WHERE id = $1`, [st.id]);
    await notifications.notifyUser(c, st.vendor_id, {
      app: 'VENDOR',
      type: 'RIDER_ARRIVED',
      title: 'Rider has arrived',
      body: `The rider for order ${d.order_number} is at your shop. Give them the order and your pickup code.`,
      data: { orderVendorId: st.order_vendor_id },
    });
  });
  return getCurrentById(riderId, deliveryId);
}

async function pickedUp(riderId, deliveryId, stopId, { pickupCode }, ctx) {
  const outcome = await db.withTransaction(async (c) => {
    const d = await lockOwnDelivery(c, riderId, deliveryId);
    const st = await stopOf(c, deliveryId, stopId);
    if (st.type !== 'PICKUP') throw new AppError('INVALID_STATE', 'This is not a pickup stop.');
    if (st.status !== 'ARRIVED') throw new AppError('INVALID_STATE', 'Mark that you have arrived at the shop first.');
    if (st.part_status !== 'READY_FOR_PICKUP') throw new AppError('VENDOR_NOT_READY');

    const check = await checkCode(
      c,
      {
        table: 'order_vendors',
        id: st.order_vendor_id,
        encrypted: st.pickup_code_encrypted,
        attempts: st.pickup_code_attempts,
        column: 'pickup_code_attempts',
      },
      pickupCode,
    );
    if (check !== 'OK') {
      if (check === 'LOCKED') await reportLockedCode(c, { riderId, what: 'Pickup code', deliveryId });
      return { error: check };
    }

    const actor = riderActor(riderId);
    await transition(c, {
      scope: 'ORDER_VENDOR',
      id: st.order_vendor_id,
      orderId: d.order_id,
      orderVendorId: st.order_vendor_id,
      from: 'READY_FOR_PICKUP',
      to: 'PICKED_UP',
      actor,
      extraSet: 'picked_up_at = now()',
    });
    await c.query(`UPDATE delivery_stops SET status = 'COMPLETED', completed_at = now() WHERE id = $1`, [st.id]);

    const advanced = await advanceIfPickupsDone(c, d.id, actor);
    if (!advanced) {
      // More shops to visit.
      await transition(c, {
        scope: 'DELIVERY',
        id: d.id,
        orderId: d.order_id,
        from: 'PICKING_UP',
        to: 'EN_ROUTE_TO_PICKUP',
        actor,
      });
      await transition(c, {
        scope: 'ORDER',
        id: d.order_id,
        orderId: d.order_id,
        from: 'PICKING_UP',
        to: 'RIDER_GOING_TO_VENDOR',
        actor,
      });
    }
    if (advanced) {
      // The customer's address is shown to the rider only now (Section 32).
      await notifications.notifyUser(c, riderId, {
        app: 'RIDER',
        type: 'CUSTOMER_LOCATION',
        title: 'Everything collected: head to the customer',
        body: `The drop-off address for order ${d.order_number} is now in your app.`,
        data: { deliveryId: d.id },
      });
    }
    await notifications.notifyUser(c, d.customer_id, {
      app: 'CUSTOMER',
      type: advanced ? 'ALL_ITEMS_COLLECTED' : 'ORDER_PICKED_UP',
      title: advanced ? 'Everything collected' : 'Order collected',
      body: advanced
        ? 'Your rider has collected everything and will head to you shortly.'
        : `Your rider collected your items from ${st.shop_name}.`,
      data: { orderId: d.order_id },
    });
    return { ok: true };
  });
  if (outcome.error === 'LOCKED') {
    await securityEvents.record({
      type: 'DELIVERY_CODE_LOCKED',
      severity: 'MEDIUM',
      classification: 'SUSPICIOUS',
      ctx,
      userId: riderId,
      description: 'Too many wrong pickup codes entered for one shop.',
      metadata: { deliveryId, stopId },
      actionTaken: 'PICKUP_LOCKED_ADMIN_ALERTED',
    });
    throw new AppError('CODE_LOCKED');
  }
  if (outcome.error)
    throw new AppError('WRONG_CODE', 'That pickup code is not correct. Ask the shop for the code in their app.');
  return getCurrentById(riderId, deliveryId);
}

async function depart(riderId, deliveryId) {
  await db.withTransaction(async (c) => {
    const d = await lockOwnDelivery(c, riderId, deliveryId);
    if (d.status !== 'ALL_COLLECTED') throw new AppError('INVALID_STATE', 'Collect every order first.');
    const actor = riderActor(riderId);
    await transition(c, {
      scope: 'DELIVERY',
      id: d.id,
      orderId: d.order_id,
      from: 'ALL_COLLECTED',
      to: 'OUT_FOR_DELIVERY',
      actor,
    });
    await transition(c, {
      scope: 'ORDER',
      id: d.order_id,
      orderId: d.order_id,
      from: 'ALL_ITEMS_COLLECTED',
      to: 'OUT_FOR_DELIVERY',
      actor,
    });
    await notifications.notifyUser(c, d.customer_id, {
      app: 'CUSTOMER',
      type: 'OUT_FOR_DELIVERY',
      title: 'Your order is on the way',
      body: 'Have your delivery PIN ready (shown in the app) to give to the rider.',
      data: { orderId: d.order_id },
    });
  });
  return getCurrentById(riderId, deliveryId);
}

async function complete(riderId, deliveryId, { pin }, ctx) {
  const outcome = await db.withTransaction(async (c) => {
    const d = await lockOwnDelivery(c, riderId, deliveryId);
    if (d.status !== 'OUT_FOR_DELIVERY') throw new AppError('INVALID_STATE', 'This delivery is not out for delivery.');
    const check = await checkCode(
      c,
      {
        table: 'deliveries',
        id: d.id,
        encrypted: d.delivery_pin_encrypted,
        attempts: d.delivery_pin_attempts,
        column: 'delivery_pin_attempts',
      },
      pin,
    );
    if (check !== 'OK') {
      if (check === 'LOCKED') await reportLockedCode(c, { riderId, what: 'Delivery PIN', deliveryId });
      return { error: check };
    }
    const actor = riderActor(riderId);
    await c.query(
      `UPDATE delivery_stops SET status = 'COMPLETED', completed_at = now() WHERE delivery_id = $1 AND type = 'DROPOFF'`,
      [d.id],
    );
    await transition(c, {
      scope: 'DELIVERY',
      id: d.id,
      orderId: d.order_id,
      from: 'OUT_FOR_DELIVERY',
      to: 'DELIVERED',
      actor,
      extraSet: 'delivered_at = now()',
    });
    await transition(c, {
      scope: 'ORDER',
      id: d.order_id,
      orderId: d.order_id,
      from: 'OUT_FOR_DELIVERY',
      to: 'DELIVERED',
      actor,
      extraSet: 'delivered_at = now()',
    });
    await releaseRider(c, d.id, 'COMPLETED', 'Delivered', { keepCurrentRider: true });
    // Money moves in the same transaction: vendors, the rider and AfriCart are paid from escrow.
    await settlement.settleOrder(c, d.order_id);
    await notifications.notifyUser(c, d.customer_id, {
      app: 'CUSTOMER',
      type: 'ORDER_DELIVERED',
      title: 'Delivered',
      body: `Order ${d.order_number} has been delivered. Tap to rate the shops and your rider.`,
      data: { orderId: d.order_id },
    });
    const { rows: vendors } = await c.query(
      `SELECT DISTINCT s.vendor_id FROM order_vendors ov JOIN shops s ON s.id = ov.shop_id WHERE ov.order_id = $1 AND ov.status = 'PICKED_UP'`,
      [d.order_id],
    );
    for (const v of vendors) {
      await notifications.notifyUser(c, v.vendor_id, {
        app: 'VENDOR',
        type: 'ORDER_DELIVERED',
        title: 'Order delivered',
        body: `Order ${d.order_number} reached the customer.`,
        data: { orderId: d.order_id },
      });
    }
    return { ok: true };
  });
  if (outcome.error === 'LOCKED') {
    await securityEvents.record({
      type: 'DELIVERY_CODE_LOCKED',
      severity: 'MEDIUM',
      classification: 'SUSPICIOUS',
      ctx,
      userId: riderId,
      description: 'Too many wrong delivery PINs entered at hand-over.',
      metadata: { deliveryId },
      actionTaken: 'DELIVERY_LOCKED_ADMIN_ALERTED',
    });
    throw new AppError('CODE_LOCKED');
  }
  if (outcome.error)
    throw new AppError('WRONG_CODE', 'That PIN is not correct. Ask the customer for the PIN shown in their app.');
  return { deliveryId, status: 'DELIVERED' };
}

/** The rider could not hand over (customer unreachable, refused, unsafe). */
async function fail(riderId, deliveryId, { reason }) {
  await db.withTransaction(async (c) => {
    const d = await lockOwnDelivery(c, riderId, deliveryId);
    if (d.status !== 'OUT_FOR_DELIVERY')
      throw new AppError('INVALID_STATE', 'Only a delivery on its way to the customer can be marked failed.');
    const actor = riderActor(riderId);
    await c.query('UPDATE deliveries SET failure_reason = $2 WHERE id = $1', [d.id, reason]);
    await transition(c, {
      scope: 'DELIVERY',
      id: d.id,
      orderId: d.order_id,
      from: 'OUT_FOR_DELIVERY',
      to: 'FAILED',
      actor,
      note: reason,
    });
    await transition(c, {
      scope: 'ORDER',
      id: d.order_id,
      orderId: d.order_id,
      from: 'OUT_FOR_DELIVERY',
      to: 'FAILED',
      actor,
      note: reason,
    });
    await releaseRider(c, d.id, 'COMPLETED', `Failed: ${reason}`, { keepCurrentRider: true });
    await notifications.notifyUser(c, d.customer_id, {
      app: 'CUSTOMER',
      type: 'DELIVERY_FAILED',
      title: 'Delivery could not be completed',
      body: `${reason}. AfriCart support will contact you.`,
      data: { orderId: d.order_id },
    });
    await notifications.notifyPermissionHolders(c, 'orders.manage', {
      type: 'DELIVERY_FAILED',
      title: 'Delivery failed',
      body: `Order ${d.order_number}: ${reason}`,
      data: { orderId: d.order_id, deliveryId: d.id },
    });
  });
  return { deliveryId, status: 'FAILED' };
}

/** A rider may hand a delivery back before reaching the first shop; it is offered to someone else. */
async function withdraw(riderId, deliveryId, { reason }) {
  await db.withTransaction(async (c) => {
    const d = await lockOwnDelivery(c, riderId, deliveryId);
    if (!['ASSIGNED', 'EN_ROUTE_TO_PICKUP'].includes(d.status)) {
      throw new AppError(
        'INVALID_STATE',
        'You can only hand back a delivery before arriving at the first shop. Contact support.',
      );
    }
    const actor = riderActor(riderId);
    await releaseRider(c, d.id, 'CANCELLED_BY_RIDER', reason);
    await transition(c, {
      scope: 'DELIVERY',
      id: d.id,
      orderId: d.order_id,
      from: d.status,
      to: 'PENDING_ASSIGNMENT',
      actor,
      note: reason,
    });

    const { rows: parts } = await c.query(
      `SELECT status FROM order_vendors WHERE order_id = $1 AND status NOT IN ('REJECTED', 'CANCELLED')`,
      [d.order_id],
    );
    const statuses = parts.map((p) => p.status);
    const back = statuses.every((s) => s === 'READY_FOR_PICKUP')
      ? 'READY_FOR_PICKUP'
      : statuses.some((s) => s === 'PREPARING' || s === 'READY_FOR_PICKUP')
        ? 'VENDOR_PREPARING'
        : 'ORDER_CONFIRMED';
    await transition(c, {
      scope: 'ORDER',
      id: d.order_id,
      orderId: d.order_id,
      from: d.order_status,
      to: back,
      actor: { type: 'SYSTEM' },
      note: 'Rider handed the delivery back; finding another rider',
    });
    await notifications.notifyUser(c, d.customer_id, {
      app: 'CUSTOMER',
      type: 'RIDER_CHANGED',
      title: 'Finding you another rider',
      body: 'Your rider could not continue. We are assigning a new rider now.',
      data: { orderId: d.order_id },
    });
  });
  await dispatch.offerNext(deliveryId);
  return { deliveryId, status: 'PENDING_ASSIGNMENT' };
}

async function getCurrentById(riderId, deliveryId) {
  const { rows } = await db.query(
    `SELECT d.*, o.order_number FROM deliveries d JOIN orders o ON o.id = d.order_id WHERE d.id = $1 AND d.current_rider_id = $2`,
    [deliveryId, riderId],
  );
  if (!rows.length) return { deliveryId, status: 'ENDED' };
  return riderView(db, rows[0]);
}

// -----------------------------------------------------------------------------
// Customer tracking
// -----------------------------------------------------------------------------

async function tracking(customerId, orderId) {
  const { rows } = await db.query(
    `SELECT o.id, o.status, o.order_number, ST_Y(o.delivery_location::geometry) AS lat, ST_X(o.delivery_location::geometry) AS lng,
            d.id AS delivery_id, d.status AS delivery_status, d.delivery_pin_encrypted, d.current_rider_id,
            u.full_name AS rider_name, u.profile_photo_key,
            r.vehicle_type, r.vehicle_make, r.vehicle_color, r.plate_number, r.rating_avg, r.rating_count,
            ST_Y(l.location::geometry) AS rider_lat, ST_X(l.location::geometry) AS rider_lng, l.recorded_at
       FROM orders o
       JOIN deliveries d ON d.order_id = o.id
       LEFT JOIN users u ON u.id = d.current_rider_id
       LEFT JOIN riders r ON r.user_id = d.current_rider_id
       LEFT JOIN rider_locations l ON l.rider_id = d.current_rider_id
      WHERE o.id = $1 AND o.customer_id = $2`,
    [orderId, customerId],
  );
  const t = rows[0];
  if (!t) throw new AppError('NOT_FOUND', 'Order not found.');

  const active = ACTIVE_DELIVERY.includes(t.delivery_status) && t.current_rider_id;
  const stops = await stopsOf(db, t.delivery_id);
  let eta = null;
  if (active && t.rider_lat !== null) {
    // Rider -> remaining pickups (in order) -> customer, at the configured average speed. An ESTIMATE.
    const remaining = stops.filter((st) => st.type === 'PICKUP' && ['PENDING', 'ARRIVED'].includes(st.status));
    const path = [{ lat: t.rider_lat, lng: t.rider_lng }, ...remaining, { lat: t.lat, lng: t.lng }];
    let metres = 0;
    for (let i = 1; i < path.length; i += 1) metres += haversine(path[i - 1], path[i]);
    const [factor, speed] = [
      Number(await settings.get('delivery.road_factor')),
      Number(await settings.get('delivery.average_speed_kmh')),
    ];
    eta = { minutes: Math.max(1, Math.round(((metres * factor) / 1000 / speed) * 60)), isEstimate: true };
  }

  return {
    orderId: t.id,
    orderNumber: t.order_number,
    status: t.status,
    deliveryStatus: t.delivery_status,
    rider: active
      ? {
          name: t.rider_name,
          // No phone number: the customer calls or messages through AfriCart (masked, UPDATE-11).
          photoUrl: publicUrl(t.profile_photo_key),
          vehicle: { type: t.vehicle_type, make: t.vehicle_make, color: t.vehicle_color, plateNumber: t.plate_number },
          rating: { average: t.rating_avg, count: t.rating_count },
        }
      : null,
    // Only during this customer's active delivery (Section 32).
    riderLocation:
      active && t.rider_lat !== null ? { lat: t.rider_lat, lng: t.rider_lng, recordedAt: t.recorded_at } : null,
    eta,
    deliveryPin: active && t.delivery_pin_encrypted ? decryptField(t.delivery_pin_encrypted) : null,
    stops: stops.map((st) => ({
      sequence: st.sequence,
      type: st.type,
      status: st.status,
      shopName: st.shop_name || null,
      location: { lat: st.lat, lng: st.lng },
    })),
    // The customer's own delivery address, for their map.
    dropoff: { lat: t.lat, lng: t.lng },
  };
}

// -----------------------------------------------------------------------------
// Admin
// -----------------------------------------------------------------------------

async function adminList({ status, page, limit }) {
  const { rows } = await db.query(
    `SELECT d.id, d.status, d.created_at, d.assigned_at, o.order_number, o.status AS order_status,
            u.full_name AS rider_name, co.name AS county, count(*) OVER () AS total
       FROM deliveries d JOIN orders o ON o.id = d.order_id JOIN counties co ON co.id = o.delivery_county_id
       LEFT JOIN users u ON u.id = d.current_rider_id
      WHERE ($1::delivery_status IS NULL AND d.status NOT IN ('DELIVERED', 'CANCELLED', 'FAILED')) OR d.status = $1
      ORDER BY d.created_at LIMIT $2 OFFSET $3`,
    [status ?? null, limit, (page - 1) * limit],
  );
  return {
    items: rows.map((r) => ({
      deliveryId: r.id,
      orderNumber: r.order_number,
      status: r.status,
      orderStatus: r.order_status,
      rider: r.rider_name,
      county: r.county,
      createdAt: r.created_at,
      assignedAt: r.assigned_at,
    })),
    meta: { page, limit, total: rows[0] ? rows[0].total : 0 },
  };
}

async function adminDetail(deliveryId) {
  const { rows } = await db.query(
    `SELECT d.*, o.order_number, o.status AS order_status, u.full_name AS rider_name,
            ST_Y(l.location::geometry) AS rider_lat, ST_X(l.location::geometry) AS rider_lng, l.recorded_at
       FROM deliveries d JOIN orders o ON o.id = d.order_id
       LEFT JOIN users u ON u.id = d.current_rider_id
       LEFT JOIN rider_locations l ON l.rider_id = d.current_rider_id
      WHERE d.id = $1`,
    [deliveryId],
  );
  const d = rows[0];
  if (!d) throw new AppError('NOT_FOUND', 'Delivery not found.');
  const { rows: assignments } = await db.query(
    `SELECT a.status, a.reason, a.offered_at, a.responded_at, a.ended_at, u.full_name AS rider, ab.full_name AS assigned_by
       FROM rider_assignments a JOIN users u ON u.id = a.rider_id LEFT JOIN users ab ON ab.id = a.assigned_by
      WHERE a.delivery_id = $1 ORDER BY a.offered_at`,
    [deliveryId],
  );
  const stops = await stopsOf(db, deliveryId);
  return {
    deliveryId: d.id,
    orderId: d.order_id,
    orderNumber: d.order_number,
    status: d.status,
    orderStatus: d.order_status,
    rider: d.current_rider_id
      ? {
          id: d.current_rider_id,
          name: d.rider_name,
          location: d.rider_lat === null ? null : { lat: d.rider_lat, lng: d.rider_lng, recordedAt: d.recorded_at },
        }
      : null,
    routeKm: km(d.route_distance_m),
    feeCents: d.delivery_fee_cents,
    riderEarningCents: d.rider_earning_cents,
    codeAttempts: { deliveryPin: d.delivery_pin_attempts },
    stops: stops.map((st) => ({
      stopId: st.id,
      sequence: st.sequence,
      type: st.type,
      status: st.status,
      shopName: st.shop_name,
      location: { lat: st.lat, lng: st.lng },
    })),
    assignments: assignments.map((a) => ({
      rider: a.rider,
      status: a.status,
      reason: a.reason,
      assignedBy: a.assigned_by,
      offeredAt: a.offered_at,
      respondedAt: a.responded_at,
      endedAt: a.ended_at,
    })),
  };
}

/** Best riders near the first shop still to visit (or the customer, once everything is collected). */
async function adminCandidates(deliveryId, { radiusKm, limit }) {
  const { rows } = await db.query(
    `SELECT coalesce(
              (SELECT st.location FROM delivery_stops st WHERE st.delivery_id = $1 AND st.type = 'PICKUP' AND st.status = 'PENDING' ORDER BY st.sequence LIMIT 1),
              (SELECT st.location FROM delivery_stops st WHERE st.delivery_id = $1 AND st.type = 'DROPOFF')) AS point`,
    [deliveryId],
  );
  if (!rows[0] || !rows[0].point) throw new AppError('NOT_FOUND', 'Delivery not found.');
  const { rows: p } = await db.query(
    'SELECT ST_Y($1::geography::geometry) AS lat, ST_X($1::geography::geometry) AS lng',
    [rows[0].point],
  );
  const riderAdmin = require('./riderAdmin.service');
  return riderAdmin.nearest({ lat: p[0].lat, lng: p[0].lng, radiusKm, limit });
}

/**
 * Job: a shop has had its order ready for a while and the rider has not arrived:
 * remind the rider once (setting delivery.pickup_reminder_minutes).
 */
async function remindPickups({ batch = 100 } = {}) {
  const minutes = Number(await settings.get('delivery.pickup_reminder_minutes'));
  return db.withTransaction(async (c) => {
    const { rows } = await c.query(
      `UPDATE delivery_stops st SET pickup_reminded_at = now()
         FROM order_vendors ov, shops s, deliveries d, orders o
        WHERE ov.id = st.order_vendor_id AND s.id = ov.shop_id AND d.id = st.delivery_id AND o.id = d.order_id
          AND st.id IN (SELECT st2.id FROM delivery_stops st2
                          JOIN order_vendors ov2 ON ov2.id = st2.order_vendor_id
                          JOIN deliveries d2 ON d2.id = st2.delivery_id
                         WHERE st2.type = 'PICKUP' AND st2.status IN ('PENDING', 'EN_ROUTE') AND st2.pickup_reminded_at IS NULL
                           AND ov2.status = 'READY_FOR_PICKUP' AND ov2.ready_at < now() - make_interval(mins => $1)
                           AND d2.current_rider_id IS NOT NULL
                           AND d2.status IN ('ASSIGNED', 'EN_ROUTE_TO_PICKUP', 'PICKING_UP')
                         LIMIT $2 FOR UPDATE OF st2 SKIP LOCKED)
       RETURNING d.id AS delivery_id, d.current_rider_id, s.name::text AS shop_name, o.order_number`,
      [minutes, batch],
    );
    for (const r of rows) {
      await notifications.notifyUser(c, r.current_rider_id, {
        app: 'RIDER',
        type: 'PICKUP_REMINDER',
        title: 'Order waiting for you',
        body: `${r.shop_name} has had order ${r.order_number} ready for over ${minutes} minutes.`,
        data: { deliveryId: r.delivery_id },
      });
    }
    return rows.length;
  });
}

module.exports = {
  remindPickups,
  currentOffer,
  current,
  history,
  start,
  arrived,
  pickedUp,
  depart,
  complete,
  fail,
  withdraw,
  tracking,
  adminList,
  adminDetail,
  adminCandidates,
};
