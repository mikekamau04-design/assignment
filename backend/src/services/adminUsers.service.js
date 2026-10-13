'use strict';

/**
 * User management for the admin dashboard (Section 25: view, search, suspend,
 * reactivate, edit permitted information). Every change is audited.
 *
 * Two kinds of suspension:
 *   CUSTOMER  the person can still sign in and see their orders, but cannot do
 *             restricted things (checkout, pay, rate) - business rule 10
 *   ACCOUNT   the account cannot sign in to any app; every session ends now
 * Vendor and rider suspensions have their own screens, because they also close
 * the shop or take the rider offline (Phases 5 and 6).
 *
 * Admin and Super Admin accounts are not managed here: that is the Super Admin's
 * "Admin Management" (Phase 14).
 */

const db = require('../config/database');
const audit = require('./audit.service');
const notifications = require('./notification.service');
const sessions = require('../models/session.model');
const AppError = require('../utils/AppError');
const { publicUrl } = require('../utils/media');
const { isStaff } = require('../utils/roles');

function listView(u) {
  return {
    id: u.id,
    fullName: u.full_name,
    email: u.email,
    phone: u.phone_e164,
    roles: u.roles,
    status: u.status,
    emailVerified: Boolean(u.email_verified_at),
    phoneVerified: Boolean(u.phone_verified_at),
    activeSuspensions: u.active_suspensions || [],
    lastLoginAt: u.last_login_at,
    createdAt: u.created_at,
  };
}

const USER_COLUMNS = `
  u.id, u.full_name, u.email::text, u.phone_e164, u.status, u.email_verified_at, u.phone_verified_at,
  u.last_login_at, u.created_at, u.profile_photo_key, u.locked_until,
  coalesce((SELECT array_agg(r.code ORDER BY r.code) FROM user_roles ur JOIN roles r ON r.id = ur.role_id
             WHERE ur.user_id = u.id), '{}') AS roles,
  coalesce((SELECT array_agg(s.subject_type::text) FROM suspensions s
             WHERE s.user_id = u.id AND s.status = 'ACTIVE' AND (s.expires_at IS NULL OR s.expires_at > now())), '{}')
    AS active_suspensions`;

async function list({ q, role, status, page, limit }) {
  const term = q ? q.trim() : null;
  // Phone numbers are matched only when the text looks like one, so searching for
  // "jane2024@gmail.com" does not also list everyone whose number contains 2024.
  const digits = term && /^[+\d\s()-]+$/.test(term) ? term.replace(/\D/g, '') : '';
  const { rows } = await db.query(
    `SELECT ${USER_COLUMNS}, count(*) OVER () AS total
       FROM users u
      WHERE u.deleted_at IS NULL
        AND ($1::text IS NULL OR u.full_name ILIKE '%' || $1 || '%' OR u.email::text ILIKE '%' || $1 || '%'
             OR (length($6::text) >= 4 AND u.phone_e164 LIKE '%' || $6::text || '%'))
        AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                                          WHERE ur.user_id = u.id AND r.code = $2))
        AND ($3::user_status IS NULL OR u.status = $3)
      ORDER BY u.created_at DESC LIMIT $4 OFFSET $5`,
    [term, role ?? null, status ?? null, limit, (page - 1) * limit, digits],
  );
  return { items: rows.map(listView), meta: { page, limit, total: rows[0] ? Number(rows[0].total) : 0 } };
}

async function load(q, userId, { forUpdate = false } = {}) {
  const { rows } = await q.query(
    `SELECT ${USER_COLUMNS} FROM users u WHERE u.id = $1 AND u.deleted_at IS NULL ${forUpdate ? 'FOR UPDATE OF u' : ''}`,
    [userId],
  );
  if (!rows.length) throw new AppError('NOT_FOUND', 'User not found.');
  return rows[0];
}

function assertNotStaff(user) {
  if (isStaff(user.roles)) {
    throw new AppError('FORBIDDEN', 'Admin accounts are managed by the Super Admin (Admin Management).');
  }
}

async function detail(userId) {
  const u = await load(db, userId);
  const [suspensions, orders, customer, vendor, rider, sessionCount] = await Promise.all([
    db.query(
      `SELECT s.id, s.subject_type, s.reason, s.status, s.starts_at, s.expires_at, s.lifted_at, s.lift_reason,
              sb.full_name AS suspended_by, lb.full_name AS lifted_by
         FROM suspensions s JOIN users sb ON sb.id = s.suspended_by LEFT JOIN users lb ON lb.id = s.lifted_by
        WHERE s.user_id = $1 ORDER BY s.created_at DESC`,
      [userId],
    ),
    db.query(
      `SELECT count(*)::int AS orders,
              count(*) FILTER (WHERE status = 'DELIVERED')::int AS delivered,
              coalesce(sum(total_cents) FILTER (WHERE payment_status IN ('SUCCESSFUL', 'REFUNDED')), 0)::bigint AS spent_cents,
              max(placed_at) AS last_order_at
         FROM orders WHERE customer_id = $1`,
      [userId],
    ),
    db.query(
      `SELECT c.county_id, co.name AS county FROM customers c LEFT JOIN counties co ON co.id = c.county_id
        WHERE c.user_id = $1`,
      [userId],
    ),
    db.query(
      `SELECT v.account_status, s.id AS shop_id, s.name::text AS shop_name FROM vendors v
         LEFT JOIN shops s ON s.vendor_id = v.user_id WHERE v.user_id = $1 ORDER BY s.created_at LIMIT 1`,
      [userId],
    ),
    db.query('SELECT account_status, availability FROM riders WHERE user_id = $1', [userId]),
    db.query(
      'SELECT count(*)::int AS n FROM user_sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()',
      [userId],
    ),
  ]);
  const o = orders.rows[0];
  return {
    ...listView(u),
    photoUrl: publicUrl(u.profile_photo_key),
    lockedUntil: u.locked_until,
    activeSessions: sessionCount.rows[0].n,
    customer: customer.rows[0]
      ? {
          county: customer.rows[0].county,
          orders: o.orders,
          delivered: o.delivered,
          spentCents: o.spent_cents,
          lastOrderAt: o.last_order_at,
        }
      : null,
    vendor: vendor.rows[0]
      ? { status: vendor.rows[0].account_status, shopId: vendor.rows[0].shop_id, shopName: vendor.rows[0].shop_name }
      : null,
    rider: rider.rows[0] ? { status: rider.rows[0].account_status, availability: rider.rows[0].availability } : null,
    suspensions: suspensions.rows.map((s) => ({
      id: s.id,
      scope: s.subject_type,
      reason: s.reason,
      status: s.status === 'ACTIVE' && s.expires_at && new Date(s.expires_at) <= new Date() ? 'EXPIRED' : s.status,
      startsAt: s.starts_at,
      expiresAt: s.expires_at,
      suspendedBy: s.suspended_by,
      liftedAt: s.lifted_at,
      liftedBy: s.lifted_by,
      liftReason: s.lift_reason,
    })),
  };
}

/** Only the name can be corrected by an admin. Email and phone belong to the user (account-takeover risk). */
async function update(userId, auth, { fullName, reason }, ctx) {
  await db.withTransaction(async (c) => {
    const u = await load(c, userId, { forUpdate: true });
    assertNotStaff(u);
    if (u.full_name === fullName) return;
    await c.query('UPDATE users SET full_name = $2 WHERE id = $1', [userId, fullName]);
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'USER_UPDATED',
      targetType: 'USER',
      targetId: userId,
      targetLabel: u.email,
      previous: { fullName: u.full_name },
      next: { fullName },
      reason,
      ctx,
    });
  });
  return detail(userId);
}

async function suspend(userId, auth, { scope, reason, expiresAt }, ctx) {
  if (userId === auth.userId) throw new AppError('FORBIDDEN', 'You cannot suspend your own account.');
  await db.withTransaction(async (c) => {
    const u = await load(c, userId, { forUpdate: true });
    assertNotStaff(u);
    if (scope === 'ACCOUNT') {
      if (u.status === 'SUSPENDED') throw new AppError('INVALID_STATE', 'This account is already suspended.');
      if (expiresAt)
        throw new AppError('VALIDATION_ERROR', 'Account suspensions have no end date; reactivate the account instead.');
      await c.query(`UPDATE users SET status = 'SUSPENDED' WHERE id = $1`, [userId]);
      await sessions.revokeAllForUser(c, userId, 'ACCOUNT_SUSPENDED');
    } else {
      if (!u.roles.includes('CUSTOMER')) throw new AppError('INVALID_STATE', 'This user is not a customer.');
      if (u.active_suspensions.includes('CUSTOMER')) {
        throw new AppError('INVALID_STATE', 'This customer is already suspended.');
      }
      // A suspension that has run out is closed before the new one starts.
      await c.query(
        `UPDATE suspensions SET status = 'EXPIRED' WHERE user_id = $1 AND subject_type = 'CUSTOMER' AND status = 'ACTIVE'`,
        [userId],
      );
      await c.query(
        `INSERT INTO suspensions (user_id, subject_type, reason, suspended_by, expires_at) VALUES ($1, 'CUSTOMER', $2, $3, $4)`,
        [userId, reason, auth.userId, expiresAt ?? null],
      );
      await notifications.notifyUser(c, userId, {
        type: 'ACCOUNT_SUSPENDED',
        title: 'Your account has been restricted',
        body: `You cannot place orders${expiresAt ? ` until ${new Date(expiresAt).toLocaleDateString('en-KE')}` : ''}. Reason: ${reason}`,
        data: { expiresAt: expiresAt ?? null },
      });
    }
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: scope === 'ACCOUNT' ? 'ACCOUNT_SUSPENDED' : 'CUSTOMER_SUSPENDED',
      targetType: 'USER',
      targetId: userId,
      targetLabel: `${u.full_name} <${u.email}>`,
      previous: { status: u.status, suspensions: u.active_suspensions },
      next: scope === 'ACCOUNT' ? { status: 'SUSPENDED' } : { suspension: 'CUSTOMER', expiresAt: expiresAt ?? null },
      reason,
      ctx,
    });
  });
  return detail(userId);
}

async function reactivate(userId, auth, { scope, reason }, ctx) {
  await db.withTransaction(async (c) => {
    const u = await load(c, userId, { forUpdate: true });
    assertNotStaff(u);
    if (scope === 'ACCOUNT') {
      if (u.status !== 'SUSPENDED') throw new AppError('INVALID_STATE', 'This account is not suspended.');
      await c.query(`UPDATE users SET status = 'ACTIVE' WHERE id = $1`, [userId]);
    } else {
      const { rowCount } = await c.query(
        `UPDATE suspensions SET status = 'LIFTED', lifted_by = $2, lifted_at = now(), lift_reason = $3
          WHERE user_id = $1 AND subject_type = 'CUSTOMER' AND status = 'ACTIVE'`,
        [userId, auth.userId, reason],
      );
      if (!rowCount) throw new AppError('INVALID_STATE', 'This customer is not suspended.');
      await notifications.notifyUser(c, userId, {
        type: 'ACCOUNT_REACTIVATED',
        title: 'Your account is fully active again',
        body: 'You can place orders again.',
      });
    }
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: scope === 'ACCOUNT' ? 'ACCOUNT_REACTIVATED' : 'CUSTOMER_REACTIVATED',
      targetType: 'USER',
      targetId: userId,
      targetLabel: `${u.full_name} <${u.email}>`,
      previous: { status: u.status, suspensions: u.active_suspensions },
      next: scope === 'ACCOUNT' ? { status: 'ACTIVE' } : { suspension: null },
      reason,
      ctx,
    });
  });
  return detail(userId);
}

/** Ends every session (e.g. a customer reports a lost phone). */
async function signOutEverywhere(userId, auth, { reason }, ctx) {
  const ended = await db.withTransaction(async (c) => {
    const u = await load(c, userId, { forUpdate: true });
    assertNotStaff(u);
    const n = await sessions.revokeAllForUser(c, userId, 'ADMIN_SIGNED_OUT');
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'USER_SIGNED_OUT',
      targetType: 'USER',
      targetId: userId,
      targetLabel: `${u.full_name} <${u.email}>`,
      next: { sessionsEnded: n },
      reason,
      ctx,
    });
    return n;
  });
  return { sessionsEnded: ended };
}

module.exports = { list, detail, update, suspend, reactivate, signOutEverywhere };
