'use strict';

/**
 * SQL for users and their roles. Every function takes `q` (the pool or a
 * transaction client) as its first argument so it can join a caller's transaction.
 */

const USER_COLUMNS = `
  id, full_name, email, phone_e164, password_hash, email_verified_at, phone_verified_at,
  status, failed_login_count, locked_until, last_login_at, password_changed_at, created_at`;

async function findById(q, id) {
  const { rows } = await q.query(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1 AND deleted_at IS NULL`, [id]);
  return rows[0] || null;
}

async function findByEmail(q, email) {
  const { rows } = await q.query(`SELECT ${USER_COLUMNS} FROM users WHERE email = $1 AND deleted_at IS NULL`, [email]);
  return rows[0] || null;
}

async function findByPhone(q, phone) {
  const { rows } = await q.query(`SELECT ${USER_COLUMNS} FROM users WHERE phone_e164 = $1 AND deleted_at IS NULL`, [
    phone,
  ]);
  return rows[0] || null;
}

async function create(q, { fullName, email, phone, passwordHash, emailVerified = false }) {
  const { rows } = await q.query(
    `INSERT INTO users (full_name, email, phone_e164, password_hash, email_verified_at)
     VALUES ($1, $2, $3, $4, CASE WHEN $5 THEN now() END)
     RETURNING ${USER_COLUMNS}`,
    [fullName, email, phone, passwordHash, emailVerified],
  );
  return rows[0];
}

async function addRole(q, userId, roleCode, grantedBy = null) {
  const { rowCount } = await q.query(
    `INSERT INTO user_roles (user_id, role_id, granted_by)
     SELECT $1, id, $3 FROM roles WHERE code = $2
     ON CONFLICT DO NOTHING`,
    [userId, roleCode, grantedBy],
  );
  return rowCount;
}

async function getRoles(q, userId) {
  const { rows } = await q.query(
    `SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 ORDER BY r.code`,
    [userId],
  );
  return rows.map((r) => r.code);
}

async function hasPermissions(q, userId, permissionCodes) {
  const { rows } = await q.query(
    `SELECT count(DISTINCT p.code) AS granted
       FROM user_roles ur
       JOIN role_permissions rp ON rp.role_id = ur.role_id
       JOIN permissions p ON p.id = rp.permission_id
      WHERE ur.user_id = $1 AND p.code = ANY($2::text[])`,
    [userId, permissionCodes],
  );
  return rows[0].granted === new Set(permissionCodes).size;
}

async function getPermissions(q, userId) {
  const { rows } = await q.query(
    `SELECT DISTINCT p.code
       FROM user_roles ur
       JOIN role_permissions rp ON rp.role_id = ur.role_id
       JOIN permissions p ON p.id = rp.permission_id
      WHERE ur.user_id = $1
      ORDER BY p.code`,
    [userId],
  );
  return rows.map((r) => r.code);
}

/**
 * Count a failed sign-in. When the count reaches `maxFailures` the account is
 * locked for `lockMinutes` and the counter restarts for after the lock expires.
 */
async function recordLoginFailure(q, userId, maxFailures, lockMinutes) {
  const { rows } = await q.query(
    `UPDATE users
        SET failed_login_count = CASE WHEN failed_login_count + 1 >= $2 THEN 0 ELSE failed_login_count + 1 END,
            locked_until       = CASE WHEN failed_login_count + 1 >= $2
                                      THEN now() + make_interval(mins => $3) ELSE locked_until END
      WHERE id = $1
      RETURNING failed_login_count, locked_until`,
    [userId, maxFailures, lockMinutes],
  );
  return rows[0];
}

async function recordLoginSuccess(q, userId) {
  await q.query(`UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = now() WHERE id = $1`, [
    userId,
  ]);
}

async function markEmailVerified(q, userId) {
  await q.query('UPDATE users SET email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1', [userId]);
}

async function markPhoneVerified(q, userId) {
  await q.query('UPDATE users SET phone_verified_at = coalesce(phone_verified_at, now()) WHERE id = $1', [userId]);
}

async function updatePasswordHash(q, userId, passwordHash, { changed = true } = {}) {
  await q.query(
    `UPDATE users SET password_hash = $2,
            password_changed_at = CASE WHEN $3 THEN now() ELSE password_changed_at END,
            failed_login_count = CASE WHEN $3 THEN 0 ELSE failed_login_count END,
            locked_until = CASE WHEN $3 THEN NULL ELSE locked_until END
      WHERE id = $1`,
    [userId, passwordHash, changed],
  );
}

async function addConsents(q, userId, consents, ip) {
  for (const { type, version } of consents) {
    await q.query('INSERT INTO consents (user_id, type, version, ip) VALUES ($1, $2, $3, $4)', [
      userId,
      type,
      version,
      ip,
    ]);
  }
}

async function activeSuspensions(q, userId) {
  const { rows } = await q.query(
    `SELECT subject_type, reason, starts_at, expires_at
       FROM suspensions
      WHERE user_id = $1 AND status = 'ACTIVE' AND (expires_at IS NULL OR expires_at > now())`,
    [userId],
  );
  return rows;
}

module.exports = {
  findById,
  findByEmail,
  findByPhone,
  create,
  addRole,
  getRoles,
  hasPermissions,
  getPermissions,
  recordLoginFailure,
  recordLoginSuccess,
  markEmailVerified,
  markPhoneVerified,
  updatePasswordHash,
  addConsents,
  activeSuspensions,
};
