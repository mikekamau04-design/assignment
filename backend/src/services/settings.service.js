'use strict';

/**
 * Read access to the `settings` table (business rules).
 * Values are cached for a short time so hot paths (search radius, fees) do not
 * query the table on every request. Writes (Phase 14) call clearCache().
 *
 * Pass the transaction client as `q` when calling from inside a transaction:
 * borrowing a second pool connection while holding one can deadlock under load.
 */

const db = require('../config/database');

const CACHE_TTL_MS = 30_000;
const cache = new Map();

async function get(key, q = db) {
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value;

  const { rows } = await q.query('SELECT value FROM settings WHERE key = $1', [key]);
  if (!rows.length) throw new Error(`Setting "${key}" is missing. Run: npm run db:seed`);
  cache.set(key, { value: rows[0].value, expiresAt: Date.now() + CACHE_TTL_MS });
  return rows[0].value;
}

async function getMany(keys, q = db) {
  const result = {};
  for (const key of keys) result[key] = await get(key, q);
  return result;
}

function clearCache() {
  cache.clear();
}

/** Every setting with its metadata, for the dashboard's Settings page. */
async function listAll(q = db) {
  const { rows } = await q.query(
    `SELECT s.key, s.value, s.value_type, s.min_value, s.max_value, s.category, s.description, s.is_public,
            s.version, s.updated_at, u.full_name AS updated_by
       FROM settings s LEFT JOIN users u ON u.id = s.updated_by
      WHERE s.category <> 'Retired' -- replaced by versioned pricing rules (Finance)
      ORDER BY s.category, s.key`,
  );
  return rows.map((r) => ({
    key: r.key,
    value: r.value,
    type: r.value_type,
    min: r.min_value === null ? null : Number(r.min_value),
    max: r.max_value === null ? null : Number(r.max_value),
    category: r.category,
    description: r.description,
    isPublic: r.is_public,
    version: r.version,
    updatedAt: r.updated_at,
    updatedBy: r.updated_by,
  }));
}

/** The change history of one setting (newest first). */
async function history(key, q = db) {
  const { rows } = await q.query(
    `SELECT h.version, h.old_value, h.new_value, h.reason, h.changed_at, u.full_name AS changed_by
       FROM settings_history h LEFT JOIN users u ON u.id = h.changed_by
      WHERE h.setting_key = $1 ORDER BY h.version DESC`,
    [key],
  );
  return rows.map((r) => ({
    version: r.version,
    oldValue: r.old_value,
    newValue: r.new_value,
    reason: r.reason,
    changedAt: r.changed_at,
    changedBy: r.changed_by,
  }));
}

module.exports = { get, getMany, clearCache, listAll, history };
