'use strict';

/** Short-retention record of sign-in attempts ("who logged in / who failed to"). */

async function record(q, { identifierHash, userId = null, ip, app, success, reason = null }) {
  await q.query(
    `INSERT INTO login_attempts (identifier_hash, user_id, ip, app, success, reason)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [identifierHash, userId, ip, app, success, reason],
  );
}

module.exports = { record };
