'use strict';

/**
 * Rider <-> customer chat and masked calls (UPDATE-11). Neither sees the other's real
 * phone number: messages stay in the apps, and calls go through a virtual number.
 *
 * Open while a rider is assigned to the delivery, and for an hour after it is delivered
 * (to sort out a missing item). Closed for cancelled or failed deliveries.
 */

const db = require('../config/database');
const config = require('../config');
const realtime = require('../realtime');
const notifications = require('./notification.service');
const voice = require('../providers/voice');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');

const AFTER_DELIVERY_MINUTES = 60;
const CALLS_PER_10_MINUTES = 5;
const CLOSED_STATUSES = ['PENDING_ASSIGNMENT', 'OFFERED', 'CANCELLED', 'FAILED'];
const firstName = (name) =>
  String(name || '')
    .trim()
    .split(/\s+/)[0] || null;

/**
 * The delivery as seen by one side. `ref` is the order id (customer app) or the
 * delivery id (rider app). Anyone else gets NOT_FOUND.
 */
async function access(q, auth, ref, { forUpdate = false } = {}) {
  const { rows } = await q.query(
    `SELECT d.id AS delivery_id, d.status, d.current_rider_id, o.id AS order_id, o.customer_id, o.order_number,
            o.delivered_at, cu.full_name AS customer_name, cu.phone_e164 AS customer_phone,
            ru.full_name AS rider_name, ru.phone_e164 AS rider_phone
       FROM deliveries d
       JOIN orders o ON o.id = d.order_id
       JOIN users cu ON cu.id = o.customer_id
       LEFT JOIN users ru ON ru.id = d.current_rider_id
      WHERE ${auth.app === 'RIDER' ? 'd.id' : 'o.id'} = $1 ${forUpdate ? 'FOR UPDATE OF d' : ''}`,
    [ref],
  );
  const d = rows[0];
  const mine =
    d &&
    ((auth.app === 'CUSTOMER' && d.customer_id === auth.userId) ||
      (auth.app === 'RIDER' && d.current_rider_id === auth.userId));
  if (!mine) throw new AppError('NOT_FOUND', auth.app === 'RIDER' ? 'Delivery not found.' : 'Order not found.');
  const role = auth.app === 'RIDER' ? 'RIDER' : 'CUSTOMER';
  const recentlyDelivered =
    d.status !== 'DELIVERED' ||
    (d.delivered_at && new Date(d.delivered_at).getTime() > Date.now() - AFTER_DELIVERY_MINUTES * 60_000);
  return {
    ...d,
    role,
    open: Boolean(d.current_rider_id) && !CLOSED_STATUSES.includes(d.status) && recentlyDelivered,
    other:
      role === 'RIDER'
        ? { id: d.customer_id, app: 'CUSTOMER', name: firstName(d.customer_name), phone: d.customer_phone }
        : { id: d.current_rider_id, app: 'RIDER', name: firstName(d.rider_name), phone: d.rider_phone },
    me: { phone: role === 'RIDER' ? d.rider_phone : d.customer_phone },
  };
}

function messageView(m, role) {
  return {
    id: m.id,
    from: m.sender_role === role ? 'ME' : 'THEM',
    body: m.body,
    createdAt: m.created_at,
    readAt: m.read_at,
  };
}

/** The conversation; the other side's messages are marked read. */
async function conversation(auth, ref) {
  const a = await access(db, auth, ref);
  await db.query(
    `UPDATE delivery_messages SET read_at = now() WHERE delivery_id = $1 AND sender_role <> $2 AND read_at IS NULL`,
    [a.delivery_id, a.role],
  );
  const { rows } = await db.query('SELECT * FROM delivery_messages WHERE delivery_id = $1 ORDER BY created_at', [
    a.delivery_id,
  ]);
  return {
    orderId: a.order_id,
    deliveryId: a.delivery_id,
    open: a.open,
    canCall: a.open && config.voice.enabled,
    // Only a first name: no phone numbers either way.
    with: { name: a.other.name, role: a.other.app },
    messages: rows.map((m) => messageView(m, a.role)),
  };
}

async function send(auth, ref, body) {
  return db.withTransaction(async (c) => {
    const a = await access(c, auth, ref, { forUpdate: true });
    if (!a.open) throw new AppError('CONTACT_CLOSED');
    const { rows } = await c.query(
      `INSERT INTO delivery_messages (delivery_id, sender_role, sender_id, body) VALUES ($1, $2, $3, $4) RETURNING *`,
      [a.delivery_id, a.role, auth.userId, body.trim()],
    );
    const m = rows[0];
    // Live to the other app (the chat screen), and as a phone notification.
    realtime.emitAfterCommit(c, `user:${a.other.id}:${a.other.app}`, 'delivery:message', {
      orderId: a.order_id,
      deliveryId: a.delivery_id,
      message: messageView(m, a.other.app),
    });
    await notifications.notifyUser(c, a.other.id, {
      app: a.other.app,
      type: 'DELIVERY_MESSAGE',
      title:
        a.role === 'RIDER' ? 'Message from your rider' : `Message from ${firstName(a.customer_name) || 'the customer'}`,
      body: m.body.length > 120 ? `${m.body.slice(0, 117)}...` : m.body,
      data: { orderId: a.order_id, deliveryId: a.delivery_id },
    });
    return messageView(m, a.role);
  });
}

/**
 * A masked call: the caller's phone rings from the virtual number; answering connects
 * them to the other person. Returns at once; the call itself is driven by the provider.
 */
async function call(auth, ref) {
  if (!config.voice.enabled) throw new AppError('CALLS_UNAVAILABLE');
  const session = await db.withTransaction(async (c) => {
    const a = await access(c, auth, ref, { forUpdate: true });
    if (!a.open) throw new AppError('CONTACT_CLOSED');
    if (!a.me.phone || !a.other.phone)
      throw new AppError('CALLS_UNAVAILABLE', 'A phone number is missing for this call.');
    const { rows: recent } = await c.query(
      `SELECT count(*)::int AS n FROM call_sessions
        WHERE delivery_id = $1 AND caller_id = $2 AND created_at > now() - interval '10 minutes'`,
      [a.delivery_id, auth.userId],
    );
    if (recent[0].n >= CALLS_PER_10_MINUTES) throw new AppError('TOO_MANY_CALLS');
    const { rows } = await c.query(
      `INSERT INTO call_sessions (delivery_id, caller_role, caller_id, callee_id, provider)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [a.delivery_id, a.role, auth.userId, a.other.id, config.voice.provider],
    );
    return { ...rows[0], callerPhone: a.me.phone, otherName: a.other.name };
  });

  try {
    const placed = await voice.ringCaller({ to: session.callerPhone, sessionRef: session.id });
    await db.query(`UPDATE call_sessions SET status = 'CALLING_YOU', provider_session_id = $2 WHERE id = $1`, [
      session.id,
      placed.providerSessionId,
    ]);
  } catch (err) {
    logger.error({ err, callId: session.id }, 'Masked call could not be placed');
    await db.query(`UPDATE call_sessions SET status = 'FAILED', failure_reason = $2, ended_at = now() WHERE id = $1`, [
      session.id,
      'The call service did not place the call',
    ]);
    throw new AppError('CALL_FAILED');
  }
  return {
    callId: session.id,
    status: 'CALLING_YOU',
    message: `We are calling your phone now. Answer, and we will connect you to ${session.otherName || 'them'}. Your numbers stay private.`,
  };
}

/**
 * The voice provider asks what to do with a call (it was answered) or reports its end.
 * Returns the XML to send back, or null when the request is not genuine.
 */
async function voiceCallback(token, body) {
  if (!voice.tokenMatches(token)) return null;
  const cb = voice.parseCallback(body);
  if (!cb) return voice.sayXml('Sorry, this call cannot be connected.');
  const { rows } = await db.query(
    `SELECT cs.*, d.status AS delivery_status, o.delivered_at, u.phone_e164 AS callee_phone
       FROM call_sessions cs
       JOIN deliveries d ON d.id = cs.delivery_id
       JOIN orders o ON o.id = d.order_id
       JOIN users u ON u.id = cs.callee_id
      WHERE cs.provider_session_id = $1`,
    [cb.providerSessionId],
  );
  const s = rows[0];
  if (!s) return voice.sayXml('Sorry, this call cannot be connected.');

  if (!cb.active) {
    await db.query(
      `UPDATE call_sessions SET status = CASE WHEN status = 'CONNECTED' THEN 'COMPLETED' ELSE 'FAILED' END,
              duration_seconds = $2, ended_at = now(),
              failure_reason = CASE WHEN status = 'CONNECTED' THEN NULL ELSE 'Not answered' END
        WHERE id = $1 AND ended_at IS NULL`,
      [s.id, cb.durationSeconds],
    );
    return '<?xml version="1.0" encoding="UTF-8"?><Response/>';
  }
  // Answered by the caller: connect them, while the delivery is still open.
  const stillOpen =
    !CLOSED_STATUSES.includes(s.delivery_status) &&
    (s.delivery_status !== 'DELIVERED' ||
      (s.delivered_at && new Date(s.delivered_at).getTime() > Date.now() - AFTER_DELIVERY_MINUTES * 60_000));
  if (!stillOpen || !s.callee_phone) {
    await db.query(
      `UPDATE call_sessions SET status = 'FAILED', failure_reason = 'Delivery closed', ended_at = now() WHERE id = $1`,
      [s.id],
    );
    return voice.sayXml('This delivery has ended, so the call cannot be connected.');
  }
  await db.query(
    `UPDATE call_sessions SET status = 'CONNECTED' WHERE id = $1 AND status IN ('REQUESTED', 'CALLING_YOU')`,
    [s.id],
  );
  return voice.dialXml(s.callee_phone);
}

module.exports = { conversation, send, call, voiceCallback, AFTER_DELIVERY_MINUTES };
