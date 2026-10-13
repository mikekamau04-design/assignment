'use strict';

/**
 * Real-time events (Section 36) over Socket.IO, path /socket.io.
 *
 * Connecting: the app sends its access token in the handshake (`auth: { token }`).
 * It is checked exactly like an HTTP request (live session, account status,
 * app access). Every 60 s each connection's session is re-checked, so signing
 * out, suspension or deactivation also ends live connections.
 *
 * Rooms (all joins are decided by the SERVER; a client can only ask):
 *   user:{userId}            notifications for this person (any app)
 *   user:{userId}:{app}      notifications for this person in one app
 *   order:{orderId}          the customer, the order's rider, admins watching
 *   order:{orderId}:shops    the order's shops (no other shop's part details)
 *   part:{orderVendorId}     one shop's part of an order
 *   admin:ops                admins with orders.monitor (live operations feed)
 *   admin:security           admins with security.view (Security Center: security:event)
 *   admin:support            admins with support.manage (Support inbox: support:message, support:status)
 *
 * Events (server -> app):
 *   notification:new   { id, type, title, body, data, createdAt }
 *   order:status       { orderId, scope, id, from, to, at }
 *   rider:location     { orderId, deliveryId, lat, lng, recordedAt }
 *   ops:order          summary of every status change (admins)
 *   support:message    { conversationId, status, message } (the person's app and admin:support)
 *   support:status     { conversationId, status }
 *   session:ended      the session was signed out / suspended (then disconnect)
 *
 * With REDIS_URL set, events reach clients connected to any API server.
 */

const { Server } = require('socket.io');
const config = require('../config');
const db = require('../config/database');
const logger = require('../utils/logger');
const sessions = require('../models/session.model');
const users = require('../models/user.model');
const AppError = require('../utils/AppError');

let io = null;
let sweep = null;
let redisClients = [];

// ---- Emitting -------------------------------------------------------------------------------
function emit(room, event, payload) {
  if (io) io.to(room).emit(event, payload);
}

/**
 * Emits once the transaction `q` commits (never for a rolled-back change).
 * Outside a transaction it emits immediately.
 */
function emitAfterCommit(q, rooms, event, payload) {
  const list = Array.isArray(rooms) ? rooms : [rooms];
  const send = () => list.forEach((room) => emit(room, event, payload));
  if (q && typeof q.afterCommit === 'function') q.afterCommit(send);
  else send();
}

// ---- Room authorisation -----------------------------------------------------------------------
/** The rooms this identity may join for an order (empty = not allowed). */
async function orderRooms(auth, orderId) {
  const { rows } = await db.query(
    `SELECT o.customer_id, d.current_rider_id,
            coalesce((SELECT array_agg(ov.id) FROM order_vendors ov JOIN shops s ON s.id = ov.shop_id
                       WHERE ov.order_id = o.id AND s.vendor_id = $2), '{}') AS my_parts
       FROM orders o LEFT JOIN deliveries d ON d.order_id = o.id WHERE o.id = $1`,
    [orderId, auth.userId],
  );
  const o = rows[0];
  if (!o) return [];
  switch (auth.app) {
    case 'CUSTOMER':
      return o.customer_id === auth.userId ? [`order:${orderId}`] : [];
    case 'RIDER':
      return o.current_rider_id === auth.userId ? [`order:${orderId}`] : [];
    case 'VENDOR':
      return o.my_parts.length ? [`order:${orderId}:shops`, ...o.my_parts.map((id) => `part:${id}`)] : [];
    case 'ADMIN':
      return (await users.hasPermissions(db, auth.userId, ['orders.view'])) ? [`order:${orderId}`] : [];
    default:
      return [];
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function onConnection(socket) {
  const auth = socket.data.auth;
  socket.join([`user:${auth.userId}`, `user:${auth.userId}:${auth.app}`]);
  if (socket.data.ops) socket.join('admin:ops');
  if (socket.data.security) socket.join('admin:security');
  if (socket.data.support) socket.join('admin:support');

  socket.on('subscribe', async (msg, ack = () => {}) => {
    try {
      const orderId = msg && msg.orderId;
      if (!UUID.test(String(orderId))) return ack({ ok: false, error: 'VALIDATION_ERROR' });
      const rooms = await orderRooms(auth, orderId);
      if (!rooms.length) return ack({ ok: false, error: 'FORBIDDEN' });
      socket.join(rooms);
      return ack({ ok: true, rooms: rooms.length });
    } catch (err) {
      logger.error({ err }, 'Socket subscribe failed');
      return ack({ ok: false, error: 'INTERNAL_ERROR' });
    }
  });

  socket.on('unsubscribe', (msg, ack = () => {}) => {
    const orderId = msg && msg.orderId;
    if (!UUID.test(String(orderId))) return ack({ ok: false });
    for (const room of socket.rooms) {
      if (room === `order:${orderId}` || room === `order:${orderId}:shops`) socket.leave(room);
    }
    return ack({ ok: true });
  });
}

/** Ends live connections whose session was signed out, revoked or suspended. */
async function sweepSessions() {
  if (!io) return;
  const sockets = await io.local.fetchSockets();
  const ids = [...new Set(sockets.map((s) => s.data.auth.sessionId))];
  if (!ids.length) return;
  const alive = new Set();
  for (const id of ids) {
    const s = await sessions.findForAuth(db, id);
    if (s && !s.revoked_at && !s.deleted_at && s.user_status === 'ACTIVE') alive.add(id);
  }
  for (const socket of sockets) {
    if (!alive.has(socket.data.auth.sessionId)) {
      socket.emit('session:ended', { reason: 'SESSION_REVOKED' });
      socket.disconnect(true);
    }
  }
}

// ---- Server -------------------------------------------------------------------------------------
async function attach(httpServer, { sweepMs = 60_000 } = {}) {
  // Required here (not at the top) to avoid a require cycle with the HTTP middleware.
  const { resolveAccessToken } = require('../middleware/authenticate');
  io = new Server(httpServer, {
    path: '/socket.io',
    serveClient: false,
    cors: { origin: config.corsOrigins.length ? config.corsOrigins : false, credentials: true },
    pingInterval: 25_000,
    pingTimeout: 20_000,
    maxHttpBufferSize: 16 * 1024, // clients send tiny control messages only
  });

  if (config.realtime.redisUrl) {
    const { createClient } = require('redis');
    const { createAdapter } = require('@socket.io/redis-adapter');
    const pub = createClient({ url: config.realtime.redisUrl });
    const sub = pub.duplicate();
    await Promise.all([pub.connect(), sub.connect()]);
    io.adapter(createAdapter(pub, sub));
    redisClients = [pub, sub];
    logger.info('Real-time: Redis adapter enabled (multi-server)');
  }

  io.use(async (socket, next) => {
    try {
      const { isBlocked } = require('../services/security/ipRules.service');
      if (await isBlocked(socket.handshake.address)) throw new AppError('IP_BLOCKED');
      const token = socket.handshake.auth && socket.handshake.auth.token;
      const ctx = { ip: socket.handshake.address, userAgent: socket.handshake.headers['user-agent'] };
      const auth = await resolveAccessToken(token, ctx);
      socket.data.auth = auth;
      socket.data.ops = auth.app === 'ADMIN' && (await users.hasPermissions(db, auth.userId, ['orders.monitor']));
      socket.data.security = auth.app === 'ADMIN' && (await users.hasPermissions(db, auth.userId, ['security.view']));
      socket.data.support = auth.app === 'ADMIN' && (await users.hasPermissions(db, auth.userId, ['support.manage']));
      next();
    } catch (err) {
      const e = new Error(err instanceof AppError ? err.errorCode : 'UNAUTHENTICATED');
      e.data = { errorCode: e.message };
      next(e);
    }
  });
  io.on('connection', onConnection);

  sweep = setInterval(
    () => sweepSessions().catch((err) => logger.error({ err }, 'Socket session sweep failed')),
    sweepMs,
  );
  sweep.unref();
  return io;
}

async function close() {
  if (sweep) clearInterval(sweep);
  // Disconnect clients; the HTTP server itself is closed by its owner (server.js / tests).
  if (io) io.disconnectSockets(true);
  io = null;
  for (const c of redisClients) await c.quit().catch(() => {});
  redisClients = [];
}

module.exports = { attach, close, emit, emitAfterCommit, sweepSessions, orderRooms };
