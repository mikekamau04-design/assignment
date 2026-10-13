'use strict';

/**
 * Notifications (Section 33): the in-app inbox, live delivery to open apps, and
 * the push outbox.
 *
 * A notification row is written inside the caller's transaction, so it exists
 * only if the event it describes was committed. Then:
 *   - open apps get it instantly over the live connection (after the commit)
 *   - the push job (jobs/scheduler -> pushNotifications) sends it to the
 *     person's phones with Firebase Cloud Messaging and records the outcome
 *
 * `app` targets one app (e.g. a vendor's "New order" should not appear in the
 * same person's customer app). NULL = every app the person uses.
 */

const db = require('../config/database');
const settings = require('./settings.service');
const push = require('../providers/push');
const realtime = require('../realtime');
const logger = require('../utils/logger');

const view = (n) => ({
  id: n.id,
  type: n.type,
  title: n.title,
  body: n.body,
  data: n.data,
  app: n.app,
  readAt: n.read_at,
  createdAt: n.created_at,
});

function announce(q, n) {
  const room = n.app ? `user:${n.user_id}:${n.app}` : `user:${n.user_id}`;
  realtime.emitAfterCommit(q, room, 'notification:new', view(n));
}

async function notifyUser(q, userId, { type, title, body, data = {}, app = null }) {
  const { rows } = await q.query(
    `INSERT INTO notifications (user_id, type, title, body, data, app, push_status)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [userId, type, title, body, data, app, push.enabled() ? 'PENDING' : 'SKIPPED'],
  );
  announce(q, rows[0]);
  return rows[0];
}

/** Notifies every active admin holding `permission` (e.g. new vendor to approve). */
async function notifyPermissionHolders(q, permission, { type, title, body, data = {} }) {
  const { rows } = await q.query(
    `INSERT INTO notifications (user_id, type, title, body, data, app, push_status)
     SELECT DISTINCT u.id, $2, $3, $4, $5::jsonb, 'ADMIN'::app_client, $6
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN role_permissions rp ON rp.role_id = ur.role_id
       JOIN permissions p ON p.id = rp.permission_id
      WHERE p.code = $1 AND u.status = 'ACTIVE' AND u.deleted_at IS NULL
     RETURNING *`,
    [permission, type, title, body, data, push.enabled() ? 'PENDING' : 'SKIPPED'],
  );
  for (const n of rows) announce(q, n);
  return rows.length;
}

// ---- Inbox (any app) --------------------------------------------------------------------------
const FOR_APP = '(user_id = $1 AND (app IS NULL OR app = $2))';

async function inbox(auth, { unreadOnly, page, limit }) {
  const { rows } = await db.query(
    `SELECT *, count(*) OVER () AS total FROM notifications
      WHERE ${FOR_APP} AND (NOT $3 OR read_at IS NULL)
      ORDER BY created_at DESC LIMIT $4 OFFSET $5`,
    [auth.userId, auth.app, Boolean(unreadOnly), limit, (page - 1) * limit],
  );
  const { rows: unread } = await db.query(
    `SELECT count(*)::int AS n FROM notifications WHERE ${FOR_APP} AND read_at IS NULL`,
    [auth.userId, auth.app],
  );
  return {
    items: rows.map(view),
    unread: unread[0].n,
    meta: { page, limit, total: rows[0] ? Number(rows[0].total) : 0 },
  };
}

async function markRead(auth, ids) {
  const { rowCount } = await db.query(
    `UPDATE notifications SET read_at = now() WHERE ${FOR_APP} AND id = ANY($3::uuid[]) AND read_at IS NULL`,
    [auth.userId, auth.app, ids],
  );
  return { marked: rowCount };
}

async function markAllRead(auth) {
  const { rowCount } = await db.query(`UPDATE notifications SET read_at = now() WHERE ${FOR_APP} AND read_at IS NULL`, [
    auth.userId,
    auth.app,
  ]);
  return { marked: rowCount };
}

// ---- Push outbox (background job) ---------------------------------------------------------------
/**
 * Notifications that need someone to act within minutes: they ring on the phone's
 * "urgent" channel (sound, heads-up). Everything else uses the normal channel.
 */
const URGENT_TYPES = new Set([
  'DELIVERY_OFFER',
  'DELIVERY_ASSIGNED',
  'DELIVERY_REASSIGNED',
  'NEW_ORDER',
  'PICKUP_REMINDER',
]);

/**
 * Sends pending notifications to the recipients' devices. Safe on several API
 * servers at once (SKIP LOCKED). Tokens Firebase reports as invalid are deleted.
 */
async function pushNotifications({ batch = 100 } = {}) {
  const maxAttempts = Number(await settings.get('notifications.push_max_attempts'));
  const { rows } = await db.query(
    `UPDATE notifications SET push_attempts = push_attempts + 1
      WHERE id IN (SELECT id FROM notifications
                    WHERE push_status = 'PENDING' AND created_at > now() - interval '1 day'
                    ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING *`,
    [batch],
  );
  for (const n of rows) {
    // A delivery request that has already expired went to another rider: do not ring for it.
    const expiresAt = n.data && n.data.expiresAt ? new Date(n.data.expiresAt) : null;
    if (expiresAt && expiresAt <= new Date()) {
      await db.query(
        `UPDATE notifications SET push_status = 'SKIPPED', push_error = 'Expired before sending' WHERE id = $1`,
        [n.id],
      );
      continue;
    }
    const { rows: devices } = await db.query(
      `SELECT fcm_token FROM device_tokens WHERE user_id = $1 AND ($2::app_client IS NULL OR app = $2)`,
      [n.user_id, n.app],
    );
    if (!devices.length) {
      await db.query(`UPDATE notifications SET push_status = 'NO_DEVICE' WHERE id = $1`, [n.id]);
      continue;
    }
    let delivered = 0;
    let lastError = null;
    for (const d of devices) {
      let r;
      try {
        r = await push.send({
          token: d.fcm_token,
          title: n.title,
          body: n.body,
          data: { notificationId: n.id, type: n.type, ...n.data },
          urgent: URGENT_TYPES.has(n.type),
          expiresAt,
        });
      } catch (err) {
        r = { ok: false, error: err.message };
      }
      if (r.ok) delivered += 1;
      else {
        lastError = r.error;
        if (r.invalidToken) await db.query('DELETE FROM device_tokens WHERE fcm_token = $1', [d.fcm_token]);
      }
    }
    if (delivered) {
      await db.query(
        `UPDATE notifications SET push_status = 'SENT', pushed_at = now(), push_error = NULL WHERE id = $1`,
        [n.id],
      );
    } else {
      const stillHasDevices = (await db.query('SELECT 1 FROM device_tokens WHERE user_id = $1 LIMIT 1', [n.user_id]))
        .rows.length;
      const final = !stillHasDevices || n.push_attempts >= maxAttempts;
      await db.query(`UPDATE notifications SET push_status = $2, push_error = $3 WHERE id = $1`, [
        n.id,
        final ? (stillHasDevices ? 'FAILED' : 'NO_DEVICE') : 'PENDING',
        lastError,
      ]);
      if (final && stillHasDevices) logger.warn({ notificationId: n.id, error: lastError }, 'Push notification failed');
    }
  }
  return rows.length;
}

module.exports = {
  notifyUser,
  notifyPermissionHolders,
  inbox,
  markRead,
  markAllRead,
  pushNotifications,
  view,
  URGENT_TYPES,
};
