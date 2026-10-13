'use strict';

/**
 * Idempotency for requests that must never run twice (checkout, payments,
 * withdrawals). The client sends a unique `Idempotency-Key` per intended action
 * and re-sends the SAME key when retrying after a timeout.
 *
 *   - First request: runs normally; a successful (2xx) response is stored.
 *   - Retry with the same key and body: the stored response is replayed.
 *   - Same key, different body: rejected (IDEMPOTENCY_KEY_REUSED).
 *   - Retry while the first is still running: REQUEST_IN_PROGRESS.
 *   - Errors are not stored, so the client can fix the problem and retry.
 * Keys are kept 24 hours.
 */

const { annotate } = require('../docs/annotate');
const crypto = require('node:crypto');
const db = require('../config/database');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const LOCK_SECONDS = 60;

function idempotent(endpoint) {
  const mw = async (req, res, next) => {
    const key = req.get('idempotency-key');
    if (!key) throw new AppError('IDEMPOTENCY_KEY_REQUIRED');
    if (!KEY_PATTERN.test(key))
      throw new AppError('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key must be 8-128 letters, digits, - or _.');

    const userId = req.auth.userId;
    const requestHash = crypto
      .createHash('sha256')
      .update(JSON.stringify({ body: req.valid ? req.valid.body : req.body, params: req.params }))
      .digest('hex');

    const { rows: inserted } = await db.query(
      `INSERT INTO idempotency_keys (user_id, endpoint, key, request_hash, locked_until)
       VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))
       ON CONFLICT (user_id, endpoint, key) DO NOTHING
       RETURNING key`,
      [userId, endpoint, key, requestHash, LOCK_SECONDS],
    );

    if (!inserted.length) {
      const { rows } = await db.query(
        `SELECT request_hash, status_code, response, locked_until > now() AS locked, created_at < now() - interval '24 hours' AS stale
           FROM idempotency_keys WHERE user_id = $1 AND endpoint = $2 AND key = $3`,
        [userId, endpoint, key],
      );
      const existing = rows[0];
      if (existing && !existing.stale) {
        if (existing.request_hash !== requestHash) throw new AppError('IDEMPOTENCY_KEY_REUSED');
        if (existing.response) {
          res.set('Idempotent-Replayed', 'true');
          return res.status(existing.status_code).json(existing.response);
        }
        if (existing.locked) throw new AppError('REQUEST_IN_PROGRESS');
      }
      // A previous attempt crashed (or the key expired): take it over.
      await db.query(
        `UPDATE idempotency_keys SET request_hash = $4, locked_until = now() + make_interval(secs => $5), created_at = now(),
                status_code = NULL, response = NULL
          WHERE user_id = $1 AND endpoint = $2 AND key = $3`,
        [userId, endpoint, key, requestHash, LOCK_SECONDS],
      );
    }

    req.idempotencyKey = key;
    const originalJson = res.json.bind(res);
    res.json = (body) => {
      const status = res.statusCode;
      const save =
        status >= 200 && status < 300
          ? db.query(
              `UPDATE idempotency_keys SET status_code = $4, response = $5, locked_until = NULL
                WHERE user_id = $1 AND endpoint = $2 AND key = $3`,
              [userId, endpoint, key, status, body],
            )
          : db.query('DELETE FROM idempotency_keys WHERE user_id = $1 AND endpoint = $2 AND key = $3', [
              userId,
              endpoint,
              key,
            ]);
      save
        .catch((err) => logger.error({ err }, 'Could not store idempotency result'))
        .finally(() => originalJson(body));
      return res;
    };
    return next();
  };
  return annotate(mw, { idempotencyKey: true, errors: ['IDEMPOTENCY_KEY_REQUIRED'] });
}

module.exports = { idempotent };
