'use strict';

/** SQL for refresh-token sessions (user_sessions). */

async function create(q, { userId, familyId, tokenHash, app, ip, userAgent, deviceId, expiresAt }) {
  const { rows } = await q.query(
    `INSERT INTO user_sessions (user_id, family_id, refresh_token_hash, app, ip, user_agent, device_id, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, user_id, family_id, app, created_at, expires_at`,
    [userId, familyId, tokenHash, app, ip, userAgent, deviceId, expiresAt],
  );
  return rows[0];
}

/** Locks the session row so two refreshes of the same token cannot both succeed. */
async function findByTokenHashForUpdate(q, tokenHash) {
  const { rows } = await q.query(
    `SELECT id, user_id, family_id, app, expires_at, revoked_at, revoked_reason
       FROM user_sessions WHERE refresh_token_hash = $1 FOR UPDATE`,
    [tokenHash],
  );
  return rows[0] || null;
}

/** Everything `authenticate` needs in one indexed query: session, account state and live roles. */
async function findForAuth(q, sessionId) {
  const { rows } = await q.query(
    `SELECT s.id, s.user_id, s.app, s.revoked_at, s.expires_at,
            u.status AS user_status, u.deleted_at, u.email_verified_at, u.phone_verified_at,
            coalesce(array_agg(r.code ORDER BY r.code) FILTER (WHERE r.code IS NOT NULL), '{}') AS roles
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN user_roles ur ON ur.user_id = u.id
       LEFT JOIN roles r ON r.id = ur.role_id
      WHERE s.id = $1
      GROUP BY s.id, u.id`,
    [sessionId],
  );
  return rows[0] || null;
}

async function revoke(q, sessionId, reason, replacedBy = null) {
  await q.query(
    `UPDATE user_sessions SET revoked_at = now(), revoked_reason = $2, replaced_by = $3, last_used_at = now()
      WHERE id = $1 AND revoked_at IS NULL`,
    [sessionId, reason, replacedBy],
  );
}

async function revokeFamily(q, familyId, reason) {
  const { rowCount } = await q.query(
    `UPDATE user_sessions SET revoked_at = now(), revoked_reason = $2 WHERE family_id = $1 AND revoked_at IS NULL`,
    [familyId, reason],
  );
  return rowCount;
}

async function revokeAllForUser(q, userId, reason, { exceptSessionId = null } = {}) {
  const { rowCount } = await q.query(
    `UPDATE user_sessions SET revoked_at = now(), revoked_reason = $2
      WHERE user_id = $1 AND revoked_at IS NULL AND ($3::uuid IS NULL OR id <> $3)`,
    [userId, reason, exceptSessionId],
  );
  return rowCount;
}

async function listActive(q, userId) {
  const { rows } = await q.query(
    `SELECT id, app, ip, user_agent, device_id, created_at, last_used_at, expires_at, family_id
       FROM user_sessions
      WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
      ORDER BY last_used_at DESC
      LIMIT 50`,
    [userId],
  );
  return rows;
}

/** Revokes a session only if it belongs to the user (ownership is part of the WHERE clause). */
async function revokeOwned(q, userId, sessionId, reason) {
  const { rowCount } = await q.query(
    `UPDATE user_sessions SET revoked_at = now(), revoked_reason = $3
      WHERE id = $2 AND user_id = $1 AND revoked_at IS NULL`,
    [userId, sessionId, reason],
  );
  return rowCount;
}

module.exports = {
  create,
  findByTokenHashForUpdate,
  findForAuth,
  revoke,
  revokeFamily,
  revokeAllForUser,
  listActive,
  revokeOwned,
};
