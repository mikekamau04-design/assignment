'use strict';

/**
 * Admin Management (Section 41): staff accounts for the dashboard.
 *
 *   - A new admin never gets a password from anyone. The account is created with
 *     an unusable random password and an emailed 6-digit code lets them set their
 *     own (the same flow as "Forgot password").
 *   - Roles decide permissions; a staff member can hold several roles.
 *   - Only a Super Admin can grant the SUPER_ADMIN role, and there must always be
 *     at least one active Super Admin.
 *   - Deactivating an admin ends all their sessions immediately.
 *   - Every change is audited.
 */

const crypto = require('node:crypto');
const db = require('../../config/database');
const audit = require('../audit.service');
const authService = require('../auth.service');
const users = require('../../models/user.model');
const sessions = require('../../models/session.model');
const { hashPassword } = require('../../utils/password');
const { isStaffRole } = require('../../utils/roles');
const AppError = require('../../utils/AppError');

function view(u) {
  return {
    id: u.id,
    fullName: u.full_name,
    email: u.email,
    phone: u.phone_e164,
    status: u.status,
    roles: u.roles,
    emailVerified: Boolean(u.email_verified_at),
    lastLoginAt: u.last_login_at,
    createdAt: u.created_at,
    activeSessions: u.active_sessions,
  };
}

const SELECT = `
  SELECT u.id, u.full_name, u.email::text, u.phone_e164, u.status, u.email_verified_at, u.last_login_at, u.created_at,
         array_agg(r.code ORDER BY r.code) AS roles,
         (SELECT count(*)::int FROM user_sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL
             AND s.expires_at > now() AND s.app = 'ADMIN') AS active_sessions
    FROM users u
    JOIN user_roles ur ON ur.user_id = u.id
    JOIN roles r ON r.id = ur.role_id`;
const STAFF_ONLY = `r.code NOT IN ('CUSTOMER', 'VENDOR', 'RIDER')`;

async function list() {
  const { rows } = await db.query(
    `${SELECT} WHERE u.deleted_at IS NULL AND EXISTS (
        SELECT 1 FROM user_roles x JOIN roles xr ON xr.id = x.role_id WHERE x.user_id = u.id AND xr.code NOT IN ('CUSTOMER', 'VENDOR', 'RIDER'))
      AND ${STAFF_ONLY}
      GROUP BY u.id ORDER BY u.full_name`,
  );
  return rows.map(view);
}

async function load(q, id) {
  const { rows } = await q.query(`${SELECT} WHERE u.id = $1 AND u.deleted_at IS NULL AND ${STAFF_ONLY} GROUP BY u.id`, [
    id,
  ]);
  if (!rows.length) throw new AppError('NOT_FOUND', 'Admin not found.');
  return rows[0];
}

/** Roles requested must exist, be staff roles, and SUPER_ADMIN only by a Super Admin. */
async function checkRoles(q, roleCodes, auth) {
  if (!roleCodes.length) throw new AppError('VALIDATION_ERROR', 'Give the admin at least one role.');
  const { rows } = await q.query('SELECT code FROM roles WHERE code = ANY($1::text[])', [roleCodes]);
  const known = new Set(rows.map((r) => r.code));
  const missing = roleCodes.filter((c) => !known.has(c));
  if (missing.length) throw new AppError('VALIDATION_ERROR', `Unknown role: ${missing.join(', ')}.`);
  const notStaff = roleCodes.filter((c) => !isStaffRole(c));
  if (notStaff.length) {
    throw new AppError('VALIDATION_ERROR', `${notStaff.join(', ')} is an app role, not a dashboard role.`);
  }
  if (roleCodes.includes('SUPER_ADMIN') && !auth.roles.includes('SUPER_ADMIN')) {
    throw new AppError('FORBIDDEN', 'Only a Super Admin can make someone a Super Admin.');
  }
}

async function activeSuperAdmins(q) {
  const { rows } = await q.query(
    `SELECT count(*)::int AS n FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
      WHERE r.code = 'SUPER_ADMIN' AND u.status = 'ACTIVE' AND u.deleted_at IS NULL`,
  );
  return rows[0].n;
}

async function create(auth, { fullName, email, phone, roles }, ctx) {
  const unusable = await hashPassword(crypto.randomBytes(32).toString('base64url'));
  const created = await db.withTransaction(async (c) => {
    await checkRoles(c, roles, auth);
    if (await users.findByEmail(c, email)) throw new AppError('EMAIL_TAKEN');
    if (await users.findByPhone(c, phone)) throw new AppError('PHONE_TAKEN');
    const u = await users.create(c, { fullName, email, phone, passwordHash: unusable });
    for (const role of roles) await users.addRole(c, u.id, role, auth.userId);
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'ADMIN_CREATED',
      targetType: 'USER',
      targetId: u.id,
      targetLabel: `${fullName} <${email}>`,
      next: { fullName, email, phone, roles },
      ctx,
    });
    return u;
  });
  // The invitation: a code to set their own password (and prove the email is theirs).
  await authService.forgotPassword(email, ctx);
  return view(await load(db, created.id));
}

async function update(id, auth, { fullName, roles, reason }, ctx) {
  await db.withTransaction(async (c) => {
    const before = await load(c, id);
    const next = { fullName: fullName ?? before.full_name, roles: roles ?? before.roles };
    if (roles) {
      await checkRoles(c, roles, auth);
      if (id === auth.userId && before.roles.includes('SUPER_ADMIN') && !roles.includes('SUPER_ADMIN')) {
        throw new AppError('FORBIDDEN', 'You cannot remove your own Super Admin role.');
      }
      if (
        before.roles.includes('SUPER_ADMIN') &&
        !roles.includes('SUPER_ADMIN') &&
        !auth.roles.includes('SUPER_ADMIN')
      ) {
        throw new AppError('FORBIDDEN', 'Only a Super Admin can change a Super Admin.');
      }
      if (before.roles.includes('SUPER_ADMIN') && !roles.includes('SUPER_ADMIN') && (await activeSuperAdmins(c)) <= 1) {
        throw new AppError('INVALID_STATE', 'There must always be at least one Super Admin.');
      }
      // Replace the staff roles; any app roles the person also has (e.g. CUSTOMER) are kept.
      await c.query(
        `DELETE FROM user_roles ur USING roles r
          WHERE ur.role_id = r.id AND ur.user_id = $1 AND r.code NOT IN ('CUSTOMER', 'VENDOR', 'RIDER')`,
        [id],
      );
      for (const role of roles) await users.addRole(c, id, role, auth.userId);
    }
    if (fullName && fullName !== before.full_name) {
      await c.query('UPDATE users SET full_name = $2 WHERE id = $1', [id, fullName]);
    }
    const changedRoles = JSON.stringify([...next.roles].sort()) !== JSON.stringify([...before.roles].sort());
    if (!changedRoles && next.fullName === before.full_name) return;
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: changedRoles ? 'ADMIN_ROLES_CHANGED' : 'ADMIN_UPDATED',
      targetType: 'USER',
      targetId: id,
      targetLabel: `${before.full_name} <${before.email}>`,
      previous: { fullName: before.full_name, roles: before.roles },
      next: { fullName: next.fullName, roles: [...next.roles].sort() },
      reason: reason ?? null,
      ctx,
    });
  });
  return view(await load(db, id));
}

async function setActive(id, active, auth, { reason }, ctx) {
  if (id === auth.userId) throw new AppError('FORBIDDEN', 'You cannot deactivate your own account.');
  await db.withTransaction(async (c) => {
    const before = await load(c, id);
    if (before.roles.includes('SUPER_ADMIN') && !auth.roles.includes('SUPER_ADMIN')) {
      throw new AppError('FORBIDDEN', 'Only a Super Admin can change a Super Admin.');
    }
    if (active) {
      if (before.status === 'ACTIVE') throw new AppError('INVALID_STATE', 'This admin is already active.');
      await c.query(`UPDATE users SET status = 'ACTIVE' WHERE id = $1`, [id]);
    } else {
      if (before.status !== 'ACTIVE') throw new AppError('INVALID_STATE', 'This admin is not active.');
      if (before.roles.includes('SUPER_ADMIN') && (await activeSuperAdmins(c)) <= 1) {
        throw new AppError('INVALID_STATE', 'There must always be at least one Super Admin.');
      }
      await c.query(`UPDATE users SET status = 'DEACTIVATED' WHERE id = $1`, [id]);
      await sessions.revokeAllForUser(c, id, 'ADMIN_DEACTIVATED');
    }
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: active ? 'ADMIN_REACTIVATED' : 'ADMIN_DEACTIVATED',
      targetType: 'USER',
      targetId: id,
      targetLabel: `${before.full_name} <${before.email}>`,
      previous: { status: before.status },
      next: { status: active ? 'ACTIVE' : 'DEACTIVATED' },
      reason,
      ctx,
    });
  });
  return view(await load(db, id));
}

/** Sends a fresh password-setup code (e.g. the invitation expired). */
async function resendInvite(id, auth, ctx) {
  const u = await load(db, id);
  await authService.forgotPassword(u.email, ctx);
  await db.withTransaction(async (c) =>
    audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'ADMIN_PASSWORD_CODE_SENT',
      targetType: 'USER',
      targetId: id,
      targetLabel: `${u.full_name} <${u.email}>`,
      ctx,
    }),
  );
  return { sent: true };
}

module.exports = { list, create, update, setActive, resendInvite };
