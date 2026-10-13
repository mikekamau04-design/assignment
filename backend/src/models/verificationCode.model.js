'use strict';

/** SQL for one-time verification codes (email, SMS, password reset). */

/** Creates a code and invalidates any earlier open code for the same purpose. */
async function create(q, { userId, channel, purpose, codeHash, maxAttempts, ttlMinutes }) {
  await q.query(
    `UPDATE verification_codes SET consumed_at = now()
      WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL`,
    [userId, purpose],
  );
  const { rows } = await q.query(
    `INSERT INTO verification_codes (user_id, channel, purpose, code_hash, max_attempts, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(mins => $6))
     RETURNING id, expires_at`,
    [userId, channel, purpose, codeHash, maxAttempts, ttlMinutes],
  );
  return rows[0];
}

async function findOpenForUpdate(q, userId, purpose) {
  const { rows } = await q.query(
    `SELECT id, code_hash, attempts, max_attempts, expires_at, expires_at <= now() AS expired
       FROM verification_codes
      WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL
      ORDER BY created_at DESC
      LIMIT 1
      FOR UPDATE`,
    [userId, purpose],
  );
  return rows[0] || null;
}

async function incrementAttempts(q, id) {
  const { rows } = await q.query(
    'UPDATE verification_codes SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts, max_attempts',
    [id],
  );
  return rows[0];
}

async function consume(q, id) {
  await q.query('UPDATE verification_codes SET consumed_at = now() WHERE id = $1', [id]);
}

/** How many codes were issued recently, and how long ago the latest was (for resend throttling). */
async function recentIssueStats(q, userId, purpose) {
  const { rows } = await q.query(
    `SELECT count(*) FILTER (WHERE created_at > now() - interval '1 hour') AS last_hour,
            extract(epoch FROM (now() - max(created_at)))::int AS seconds_since_last
       FROM verification_codes
      WHERE user_id = $1 AND purpose = $2`,
    [userId, purpose],
  );
  return rows[0];
}

module.exports = { create, findOpenForUpdate, incrementAttempts, consume, recentIssueStats };
