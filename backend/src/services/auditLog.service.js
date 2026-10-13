'use strict';

/**
 * Reading the audit log (Section 27 / 55.6): who did what, to what, when and
 * from where. The log itself is append-only and hash-chained (migration 0004);
 * verify() re-checks the whole chain, so any edit or deletion is detected.
 */

const db = require('../config/database');
const audit = require('./audit.service');
const AppError = require('../utils/AppError');
const { toCsv } = require('../utils/csv');

const FILTER = `
  WHERE ($1::uuid IS NULL OR a.actor_user_id = $1)
    AND ($2::text IS NULL OR a.action = $2)
    AND ($3::text IS NULL OR a.target_type = $3)
    AND ($4::text IS NULL OR a.target_id = $4)
    AND ($5::text IS NULL OR a.target_label ILIKE '%' || $5 || '%' OR a.actor_name ILIKE '%' || $5 || '%'
         OR a.reason ILIKE '%' || $5 || '%')
    AND ($6::timestamptz IS NULL OR a.created_at >= $6)
    AND ($7::timestamptz IS NULL OR a.created_at < $7)`;
const params = (f) => [
  f.actorId ?? null,
  f.action ?? null,
  f.targetType ?? null,
  f.targetId ?? null,
  f.q ?? null,
  f.from ?? null,
  f.to ?? null,
];

function view(a) {
  return {
    id: Number(a.id),
    createdAt: a.created_at,
    actor: { id: a.actor_user_id, name: a.actor_name, role: a.actor_role },
    action: a.action,
    target: { type: a.target_type, id: a.target_id, label: a.target_label },
    previousValue: a.previous_value,
    newValue: a.new_value,
    reason: a.reason,
    ip: a.ip,
    userAgent: a.user_agent,
    requestId: a.request_id,
  };
}

async function list(f) {
  const { page, limit } = f;
  const { rows } = await db.query(
    `SELECT a.*, host(a.ip) AS ip, count(*) OVER () AS total FROM audit_logs a ${FILTER}
      ORDER BY a.id DESC LIMIT $8 OFFSET $9`,
    [...params(f), limit, (page - 1) * limit],
  );
  return { items: rows.map(view), meta: { page, limit, total: rows[0] ? Number(rows[0].total) : 0 } };
}

/** The distinct actions and target types, for the dashboard's filter drop-downs. */
async function facets() {
  const [actions, types] = await Promise.all([
    db.query('SELECT DISTINCT action FROM audit_logs ORDER BY action'),
    db.query('SELECT DISTINCT target_type FROM audit_logs ORDER BY target_type'),
  ]);
  return { actions: actions.rows.map((r) => r.action), targetTypes: types.rows.map((r) => r.target_type) };
}

/** Re-computes every row's hash and link. `intact: false` means rows were altered or removed. */
async function verify() {
  const [{ rows: broken }, { rows: count }] = await Promise.all([
    db.query('SELECT broken_id, problem FROM verify_audit_chain() ORDER BY broken_id LIMIT 50'),
    db.query('SELECT count(*)::int AS n, max(id) AS last_id FROM audit_logs'),
  ]);
  return {
    intact: broken.length === 0,
    rowsChecked: count[0].n,
    lastId: count[0].last_id === null ? null : Number(count[0].last_id),
    problems: broken.map((b) => ({ id: Number(b.broken_id), problem: b.problem })),
    checkedAt: new Date().toISOString(),
  };
}

const EXPORT_LIMIT = 50_000;

/** CSV export of the filtered log. The export itself is audited. */
async function exportCsv(f, auth, ctx) {
  const { rows } = await db.query(
    `SELECT a.*, host(a.ip) AS ip FROM audit_logs a ${FILTER} ORDER BY a.id LIMIT ${EXPORT_LIMIT + 1}`,
    params(f),
  );
  if (rows.length > EXPORT_LIMIT) {
    throw new AppError('VALIDATION_ERROR', `More than ${EXPORT_LIMIT} rows match. Narrow the filters.`);
  }
  const csv = toCsv(
    [
      'id',
      'created_at',
      'actor_id',
      'actor_name',
      'actor_role',
      'action',
      'target_type',
      'target_id',
      'target_label',
      'previous_value',
      'new_value',
      'reason',
      'ip',
      'request_id',
    ],
    rows.map((a) => [
      a.id,
      a.created_at,
      a.actor_user_id,
      a.actor_name,
      a.actor_role,
      a.action,
      a.target_type,
      a.target_id,
      a.target_label,
      a.previous_value && JSON.stringify(a.previous_value),
      a.new_value && JSON.stringify(a.new_value),
      a.reason,
      a.ip,
      a.request_id,
    ]),
  );
  await db.withTransaction(async (c) =>
    audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'AUDIT_LOG_EXPORTED',
      targetType: 'AUDIT_LOG',
      targetLabel: `${rows.length} rows`,
      next: { filters: { ...f, page: undefined, limit: undefined }, rows: rows.length },
      ctx,
    }),
  );
  return csv;
}

module.exports = { list, facets, verify, exportCsv };
