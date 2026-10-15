'use strict';

/**
 * Rider dispatch (Sections 13-14, business rules 5-7).
 *
 * Automatic: once a shop has accepted a paid order, the delivery is OFFERED to
 * the best-ranked available rider near the first pickup. The rider has
 * `delivery.rider_offer_timeout_seconds` to accept; a decline or timeout passes
 * the offer to the next rider (never back to one who already said no). If no
 * rider is found for `delivery.no_rider_alert_minutes`, admins are alerted.
 *
 * Manual: an admin can assign or reassign a rider at any time, with a reason.
 * Every reassignment is audited (rule 7) and both riders and the customer are told.
 */

const { randomInt } = require('node:crypto');
const db = require('../config/database');
const settings = require('./settings.service');
const matching = require('./riderMatching.service');
const notifications = require('./notification.service');
const audit = require('./audit.service');
const { transition } = require('./orderStatus.service');
const { releaseRider } = require('./deliveryFlow');
const AppError = require('../utils/AppError');
const { encryptField } = require('../utils/crypto');

const SYSTEM = Object.freeze({ type: 'SYSTEM' });
// Orders a rider may be sent for: at least one shop has accepted.
const DISPATCHABLE_ORDER = ['ORDER_CONFIRMED', 'VENDOR_PREPARING', 'READY_FOR_PICKUP'];

const fourDigits = () => String(randomInt(0, 10_000)).padStart(4, '0');

/** Where the rider starts: the first pickup still to be done. */
async function firstPickup(q, deliveryId) {
  const { rows } = await q.query(
    `SELECT ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng
       FROM delivery_stops WHERE delivery_id = $1 AND type = 'PICKUP' AND status = 'PENDING'
      ORDER BY sequence LIMIT 1`,
    [deliveryId],
  );
  return rows[0] || null;
}

/** Riders who already declined / let this delivery's offer expire, or have an open offer elsewhere. */
async function ridersToSkip(q, deliveryId) {
  const { rows } = await q.query(
    `SELECT rider_id FROM rider_assignments
      WHERE (delivery_id = $1 AND status IN ('DECLINED', 'EXPIRED', 'CANCELLED_BY_RIDER', 'REASSIGNED'))
         OR status = 'OFFERED'`,
    [deliveryId],
  );
  return [...new Set(rows.map((r) => r.rider_id))];
}

/**
 * Offers one delivery to the best available rider, if it is waiting for one.
 * Runs in its own transaction; skips deliveries another server is handling.
 * @returns the rider offered to, or null
 */
async function offerNext(deliveryId) {
  return db.withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT d.id, d.status, d.order_id, o.status AS order_status, o.payment_status, o.order_number, o.scheduled_for
         FROM deliveries d JOIN orders o ON o.id = d.order_id
        WHERE d.id = $1 FOR UPDATE OF d SKIP LOCKED`,
      [deliveryId],
    );
    const d = rows[0];
    if (!d || d.status !== 'PENDING_ASSIGNMENT' || d.payment_status !== 'SUCCESSFUL') return null;
    if (!DISPATCHABLE_ORDER.includes(d.order_status)) return null;
    // A scheduled delivery waits until shortly before its slot (UPDATE-8).
    if (d.scheduled_for) {
      const lead = Number(await settings.get('delivery.scheduled_dispatch_lead_minutes', c));
      if (new Date(d.scheduled_for).getTime() - lead * 60_000 > Date.now()) return null;
    }

    const start = await firstPickup(c, d.id);
    if (!start) return null;
    const [rider] = await matching.rankAvailableRiders(c, start, {
      limit: 1,
      excludeRiderIds: await ridersToSkip(c, d.id),
    });
    if (!rider) return null;

    const seconds = Number(await settings.get('delivery.rider_offer_timeout_seconds', c));
    const {
      rows: [offer],
    } = await c.query(
      `INSERT INTO rider_assignments (delivery_id, rider_id, status, offer_expires_at)
       VALUES ($1, $2, 'OFFERED', now() + make_interval(secs => $3)) RETURNING offer_expires_at`,
      [d.id, rider.user_id, seconds],
    );
    await transition(c, {
      scope: 'DELIVERY',
      id: d.id,
      orderId: d.order_id,
      from: 'PENDING_ASSIGNMENT',
      to: 'OFFERED',
      actor: SYSTEM,
    });
    await notifications.notifyUser(c, rider.user_id, {
      app: 'RIDER',
      type: 'DELIVERY_OFFER',
      title: 'New delivery request',
      body: `Order ${d.order_number}: first pickup ${Math.round(rider.distance_m / 100) / 10} km away. Accept within ${seconds} seconds.`,
      // expiresAt: a phone that was offline must not ring for a request that has already gone to another rider.
      data: { deliveryId: d.id, expiresAt: new Date(offer.offer_expires_at).toISOString() },
    });
    return rider.user_id;
  });
}

/** Called right after a shop accepts: offer that order's delivery immediately. */
async function dispatchOrder(orderVendorId) {
  const { rows } = await db.query(
    'SELECT d.id FROM deliveries d JOIN order_vendors ov ON ov.order_id = d.order_id WHERE ov.id = $1',
    [orderVendorId],
  );
  return rows[0] ? offerNext(rows[0].id) : null;
}

/**
 * Accepts an offer, or a direct admin assignment: the rider becomes the one
 * rider for the whole delivery; pickup codes and the customer's PIN are created.
 */
async function assignRider(c, d, riderId, { assignmentId = null, assignedBy = null, reason = null } = {}) {
  if (assignmentId) {
    // The rider accepted an offer: that offer becomes the assignment.
    await c.query(`UPDATE rider_assignments SET status = 'ACCEPTED', responded_at = now() WHERE id = $1`, [
      assignmentId,
    ]);
  } else {
    await c.query(
      `INSERT INTO rider_assignments (delivery_id, rider_id, status, assigned_by, reason, responded_at)
       VALUES ($1, $2, 'ACCEPTED', $3, $4, now())`,
      [d.id, riderId, assignedBy, reason],
    );
  }
  await c.query(`UPDATE riders SET availability = 'ON_DELIVERY' WHERE user_id = $1`, [riderId]);
  await c.query('UPDATE deliveries SET current_rider_id = $2, assigned_at = now() WHERE id = $1', [d.id, riderId]);

  // Codes are created once per delivery and survive a reassignment (the customer already has the PIN).
  await c.query(`UPDATE deliveries SET delivery_pin_encrypted = coalesce(delivery_pin_encrypted, $2) WHERE id = $1`, [
    d.id,
    encryptField(fourDigits()),
  ]);
  const { rows: parts } = await c.query(
    `SELECT id FROM order_vendors WHERE order_id = $1 AND pickup_code_encrypted IS NULL`,
    [d.order_id],
  );
  for (const p of parts) {
    await c.query('UPDATE order_vendors SET pickup_code_encrypted = $2 WHERE id = $1', [
      p.id,
      encryptField(fourDigits()),
    ]);
  }
}

async function notifyAssigned(c, d, riderId) {
  const { rows } = await c.query(
    `SELECT u.full_name, r.plate_number, o.customer_id, o.order_number
       FROM users u JOIN riders r ON r.user_id = u.id JOIN orders o ON o.id = $2 WHERE u.id = $1`,
    [riderId, d.order_id],
  );
  const r = rows[0];
  await notifications.notifyUser(c, r.customer_id, {
    app: 'CUSTOMER',
    type: 'RIDER_ASSIGNED',
    title: 'Rider assigned',
    body: `${r.full_name.split(' ')[0]} (${r.plate_number || 'bicycle'}) will collect order ${r.order_number}.`,
    data: { orderId: d.order_id },
  });
  const { rows: vendors } = await c.query(
    'SELECT s.vendor_id, ov.id FROM order_vendors ov JOIN shops s ON s.id = ov.shop_id WHERE ov.order_id = $1 AND ov.status NOT IN ($2, $3)',
    [d.order_id, 'REJECTED', 'CANCELLED'],
  );
  for (const v of vendors) {
    await notifications.notifyUser(c, v.vendor_id, {
      app: 'VENDOR',
      type: 'RIDER_ASSIGNED',
      title: 'Rider assigned',
      body: `${r.full_name} will collect order ${r.order_number}. Check the pickup code in the order.`,
      data: { orderVendorId: v.id },
    });
  }
}

async function moveOrderToRiderAssigned(c, orderId, actor) {
  const { rows } = await c.query('SELECT status FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
  if (DISPATCHABLE_ORDER.includes(rows[0].status)) {
    await transition(c, { scope: 'ORDER', id: orderId, orderId, from: rows[0].status, to: 'RIDER_ASSIGNED', actor });
  }
}

async function acceptOffer(riderId, assignmentId) {
  const deliveryId = await db.withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT a.id, a.status, a.offer_expires_at < now() AS expired, d.id AS delivery_id, d.status AS delivery_status, d.order_id,
              r.account_status, r.availability
         FROM rider_assignments a
         JOIN deliveries d ON d.id = a.delivery_id
         JOIN riders r ON r.user_id = a.rider_id
        WHERE a.id = $1 AND a.rider_id = $2
        FOR UPDATE OF a, d`,
      [assignmentId, riderId],
    );
    const a = rows[0];
    if (!a) throw new AppError('NOT_FOUND', 'Offer not found.');
    if (a.status !== 'OFFERED' || a.expired || a.delivery_status !== 'OFFERED') throw new AppError('OFFER_EXPIRED');
    if (a.account_status !== 'ACTIVE' || a.availability !== 'ONLINE')
      throw new AppError('RIDER_NOT_AVAILABLE', 'Go online to accept deliveries.');

    const d = { id: a.delivery_id, order_id: a.order_id };
    await assignRider(c, d, riderId, { assignmentId: a.id });
    await transition(c, {
      scope: 'DELIVERY',
      id: d.id,
      orderId: d.order_id,
      from: 'OFFERED',
      to: 'ASSIGNED',
      actor: { type: 'RIDER', id: riderId },
    });
    await moveOrderToRiderAssigned(c, d.order_id, SYSTEM);
    await notifyAssigned(c, d, riderId);
    return d.id;
  });
  return deliveryId;
}

async function declineOffer(riderId, assignmentId, { reason } = {}) {
  const deliveryId = await db.withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT a.id, a.status, d.id AS delivery_id, d.status AS delivery_status, d.order_id
         FROM rider_assignments a JOIN deliveries d ON d.id = a.delivery_id
        WHERE a.id = $1 AND a.rider_id = $2 FOR UPDATE OF a, d`,
      [assignmentId, riderId],
    );
    const a = rows[0];
    if (!a) throw new AppError('NOT_FOUND', 'Offer not found.');
    if (a.status !== 'OFFERED') throw new AppError('OFFER_EXPIRED');
    await c.query(
      `UPDATE rider_assignments SET status = 'DECLINED', responded_at = now(), ended_at = now(), reason = $2 WHERE id = $1`,
      [a.id, reason ?? null],
    );
    if (a.delivery_status === 'OFFERED') {
      await transition(c, {
        scope: 'DELIVERY',
        id: a.delivery_id,
        orderId: a.order_id,
        from: 'OFFERED',
        to: 'PENDING_ASSIGNMENT',
        actor: { type: 'RIDER', id: riderId },
        note: 'Rider declined the offer',
      });
    }
    return a.delivery_id;
  });
  await offerNext(deliveryId); // straight on to the next rider
}

/** Job: expire unanswered offers and pass them on. */
async function expireOffers({ batch = 100 } = {}) {
  const expired = await db.withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT a.id, a.delivery_id, d.order_id, d.status AS delivery_status
         FROM rider_assignments a JOIN deliveries d ON d.id = a.delivery_id
        WHERE a.status = 'OFFERED' AND a.offer_expires_at < now()
        ORDER BY a.offer_expires_at LIMIT $1
        FOR UPDATE OF a, d SKIP LOCKED`,
      [batch],
    );
    for (const a of rows) {
      await c.query(`UPDATE rider_assignments SET status = 'EXPIRED', ended_at = now() WHERE id = $1`, [a.id]);
      if (a.delivery_status === 'OFFERED') {
        await transition(c, {
          scope: 'DELIVERY',
          id: a.delivery_id,
          orderId: a.order_id,
          from: 'OFFERED',
          to: 'PENDING_ASSIGNMENT',
          actor: SYSTEM,
          note: 'Offer not answered in time',
        });
      }
    }
    return rows.map((r) => r.delivery_id);
  });
  for (const id of new Set(expired)) await offerNext(id);
  return expired.length;
}

/** Job: offer every waiting delivery; alert admins about ones that have waited too long. */
async function dispatchPending({ batch = 50, alertAfterMinutes } = {}) {
  const { rows } = await db.query(
    `SELECT d.id FROM deliveries d JOIN orders o ON o.id = d.order_id
      WHERE d.status = 'PENDING_ASSIGNMENT' AND o.payment_status = 'SUCCESSFUL' AND o.status = ANY($1::order_status[])
        AND (o.scheduled_for IS NULL OR o.scheduled_for - make_interval(mins => $3) <= now())
      ORDER BY d.created_at LIMIT $2`,
    [DISPATCHABLE_ORDER, batch, Number(await settings.get('delivery.scheduled_dispatch_lead_minutes'))],
  );
  let offered = 0;
  for (const { id } of rows) if (await offerNext(id)) offered += 1;

  const minutes = alertAfterMinutes ?? Number(await settings.get('delivery.no_rider_alert_minutes'));
  await db.withTransaction(async (c) => {
    const { rows: waiting } = await c.query(
      `SELECT d.id, o.order_number FROM deliveries d JOIN orders o ON o.id = d.order_id
        WHERE d.status = 'PENDING_ASSIGNMENT' AND d.no_rider_alerted_at IS NULL AND o.payment_status = 'SUCCESSFUL'
          AND o.status = ANY($1::order_status[])
          AND EXISTS (SELECT 1 FROM order_status_history h WHERE h.order_id = o.id AND h.to_status = 'PAYMENT_CONFIRMED'
                        AND h.created_at < now() - make_interval(mins => $2))
          -- A scheduled delivery is only late once its riders were due to be asked.
          AND (o.scheduled_for IS NULL OR o.scheduled_for - make_interval(mins => $3) < now() - make_interval(mins => $2))
        FOR UPDATE OF d SKIP LOCKED`,
      [DISPATCHABLE_ORDER, minutes, Number(await settings.get('delivery.scheduled_dispatch_lead_minutes', c))],
    );
    for (const w of waiting) {
      await c.query('UPDATE deliveries SET no_rider_alerted_at = now() WHERE id = $1', [w.id]);
      await notifications.notifyPermissionHolders(c, 'deliveries.reassign', {
        type: 'NO_RIDER_AVAILABLE',
        title: 'No rider found',
        body: `Order ${w.order_number} has been waiting over ${minutes} minutes for a rider. Assign one manually.`,
        data: { deliveryId: w.id },
      });
    }
  });
  return offered;
}

/**
 * Admin assigns or reassigns a rider (rule 6). The previous rider (if any) is
 * released; everything is audited with the reason (rule 7).
 */
async function adminAssign(deliveryId, auth, { riderId, reason }, ctx) {
  await db.withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT d.id, d.status, d.order_id, d.current_rider_id, o.status AS order_status, o.order_number,
              pu.full_name AS previous_name
         FROM deliveries d JOIN orders o ON o.id = d.order_id
         LEFT JOIN users pu ON pu.id = d.current_rider_id
        WHERE d.id = $1 FOR UPDATE OF d`,
      [deliveryId],
    );
    const d = rows[0];
    if (!d) throw new AppError('NOT_FOUND', 'Delivery not found.');
    if (['DELIVERED', 'FAILED', 'CANCELLED'].includes(d.status))
      throw new AppError('INVALID_STATE', `This delivery is ${d.status}.`);
    if (d.current_rider_id === riderId) throw new AppError('INVALID_STATE', 'This rider is already assigned.');

    const { rows: rider } = await c.query(
      `SELECT u.full_name, r.account_status, r.availability FROM riders r JOIN users u ON u.id = r.user_id
        WHERE r.user_id = $1 FOR UPDATE OF r`,
      [riderId],
    );
    if (!rider[0] || rider[0].account_status !== 'ACTIVE' || rider[0].availability !== 'ONLINE') {
      throw new AppError('RIDER_NOT_AVAILABLE', 'Choose a verified rider who is online and not on another delivery.');
    }
    const { rows: openOffer } = await c.query(
      `SELECT delivery_id FROM rider_assignments WHERE rider_id = $1 AND status = 'OFFERED'`,
      [riderId],
    );
    if (openOffer.length && openOffer[0].delivery_id !== deliveryId) {
      throw new AppError('RIDER_NOT_AVAILABLE', 'This rider is considering another delivery offer.');
    }

    const actor = { type: 'ADMIN', id: auth.userId };
    const previous = d.current_rider_id;
    const released = await releaseRider(c, d.id, 'REASSIGNED', reason);
    await assignRider(c, d, riderId, { assignedBy: auth.userId, reason });

    // Before anyone collected: the delivery restarts with the new rider. Mid-route: it carries on.
    if (['PENDING_ASSIGNMENT', 'OFFERED'].includes(d.status)) {
      if (d.status === 'OFFERED') {
        await transition(c, {
          scope: 'DELIVERY',
          id: d.id,
          orderId: d.order_id,
          from: 'OFFERED',
          to: 'ASSIGNED',
          actor,
        });
      } else {
        await transition(c, {
          scope: 'DELIVERY',
          id: d.id,
          orderId: d.order_id,
          from: 'PENDING_ASSIGNMENT',
          to: 'ASSIGNED',
          actor,
        });
      }
      await moveOrderToRiderAssigned(c, d.order_id, actor);
    }

    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: previous ? 'RIDER_REASSIGNED' : 'RIDER_ASSIGNED_MANUALLY',
      targetType: 'DELIVERY',
      targetId: d.id,
      targetLabel: d.order_number,
      previous: previous
        ? { riderId: previous, riderName: d.previous_name, deliveryStatus: d.status }
        : { deliveryStatus: d.status },
      next: { riderId, riderName: rider[0].full_name },
      reason,
      ctx,
    });
    for (const oldRider of released) {
      await notifications.notifyUser(c, oldRider, {
        app: 'RIDER',
        type: 'DELIVERY_REASSIGNED',
        title: 'Delivery reassigned',
        body: `Order ${d.order_number} was given to another rider by AfriCart: ${reason}`,
        data: { deliveryId: d.id },
      });
    }
    await notifications.notifyUser(c, riderId, {
      app: 'RIDER',
      type: 'DELIVERY_ASSIGNED',
      title: 'Delivery assigned to you',
      body: `AfriCart assigned order ${d.order_number} to you.`,
      data: { deliveryId: d.id },
    });
    await notifyAssigned(c, d, riderId);
  });
}

module.exports = { offerNext, dispatchOrder, acceptOffer, declineOffer, expireOffers, dispatchPending, adminAssign };
