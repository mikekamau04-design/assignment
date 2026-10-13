'use strict';

/**
 * Security Center (Sections 55.1, 55.5): the overview, the incident log, and
 * triage. Events themselves are immutable; only their status, classification
 * and resolution change, and every change is audited.
 */

const db = require('../../config/database');
const audit = require('../audit.service');
const AppError = require('../../utils/AppError');

// Which event types feed each dashboard tile (Section 55.1).
const GROUPS = {
  authenticationAlerts: [
    'INVALID_TOKEN',
    'REFRESH_TOKEN_REUSE',
    'ADMIN_ACCESS_DENIED',
    'PASSWORD_GUESSING_SUSPECTED',
    'TOKEN_TAMPERING_SUSPECTED',
    'TOKEN_TAMPERING_SUSPECTED_BLOCKED',
    'REPEATED_PASSWORD_RESET',
    'PASSWORD_RESET_COMPLETED',
  ],
  apiAbuse: [
    'API_ABUSE_SUSPECTED',
    'RESTRICTED_ENDPOINT_PROBING',
    'RESTRICTED_ENDPOINT_PROBING_BLOCKED',
    'TRAFFIC_SPIKE',
    'FORBIDDEN_ACCESS',
    'SUSPICIOUS_UPLOAD',
    'FORGED_PAYMENT_CALLBACK',
    'PAYMENT_AMOUNT_MISMATCH',
  ],
  adminSecurityEvents: ['ABNORMAL_ADMIN_ACTIVITY', 'ADMIN_SIGN_IN_NEW_ADDRESS', 'ADMIN_ACCESS_DENIED'],
};

function status(open) {
  if (open.CRITICAL) return { level: 'CRITICAL', label: 'Critical: act now' };
  if (open.HIGH) return { level: 'ELEVATED', label: 'Elevated: high-severity events need review' };
  if (open.MEDIUM) return { level: 'WATCH', label: 'Watch: suspicious activity to review' };
  return { level: 'NORMAL', label: 'Normal' };
}

async function overview({ hours = 24 }) {
  const since = `now() - make_interval(hours => ${Number(hours)})`;
  const q = async (sql, params = []) => (await db.query(sql, params)).rows;
  const [openBySeverity, counts, groups, logins, blocked, hourly, topIps, topTypes, recent] = await Promise.all([
    q(`SELECT severity::text, count(*)::int AS n FROM security_events WHERE status = 'OPEN' GROUP BY severity`),
    q(`SELECT
         count(*) FILTER (WHERE status = 'OPEN' AND classification IN ('POTENTIAL_THREAT', 'CONFIRMED_INCIDENT'))::int AS active_threats,
         count(*) FILTER (WHERE status = 'OPEN' AND classification = 'SUSPICIOUS')::int AS suspicious_open,
         count(*) FILTER (WHERE created_at > ${since} AND classification IN ('SUSPICIOUS', 'POTENTIAL_THREAT'))::int AS suspicious_requests,
         count(*) FILTER (WHERE created_at > ${since} AND type = 'RATE_LIMIT_EXCEEDED')::int AS rate_limit_events,
         count(*) FILTER (WHERE created_at > ${since} AND type = 'ACCOUNT_LOCKOUT')::int AS account_lockouts,
         count(*) FILTER (WHERE created_at > ${since} AND classification = 'CONFIRMED_INCIDENT')::int AS confirmed_incidents
       FROM security_events`),
    q(
      `SELECT g.name, count(e.id)::int AS n
         FROM (SELECT * FROM jsonb_each($1::jsonb)) g(name, types)
         LEFT JOIN security_events e ON e.type IN (SELECT jsonb_array_elements_text(g.types)) AND e.created_at > ${since}
        GROUP BY g.name`,
      [JSON.stringify(GROUPS)],
    ),
    q(`SELECT count(*) FILTER (WHERE NOT success)::int AS failed, count(*) FILTER (WHERE success)::int AS ok,
              count(DISTINCT ip) FILTER (WHERE NOT success)::int AS failed_sources
         FROM login_attempts WHERE created_at > ${since}`),
    q(`SELECT count(*)::int AS n, count(*) FILTER (WHERE source = 'AUTOMATIC')::int AS automatic
         FROM ip_rules WHERE list = 'BLOCK' AND removed_at IS NULL AND (expires_at IS NULL OR expires_at > now())`),
    q(`WITH hours AS (SELECT generate_series(date_trunc('hour', ${since}), date_trunc('hour', now()), interval '1 hour') AS h)
       SELECT to_char(h AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD"T"HH24:00') AS hour, count(e.id)::int AS events,
              count(e.id) FILTER (WHERE e.severity IN ('HIGH', 'CRITICAL'))::int AS high
         FROM hours LEFT JOIN security_events e ON e.created_at >= h AND e.created_at < h + interval '1 hour'
        GROUP BY h ORDER BY h`),
    q(`SELECT host(source_ip) AS ip, count(*)::int AS events, max(severity)::text AS worst,
              bool_or(EXISTS (SELECT 1 FROM ip_rules r WHERE r.ip_range >>= e.source_ip AND r.list = 'BLOCK'
                                AND r.removed_at IS NULL AND (r.expires_at IS NULL OR r.expires_at > now()))) AS blocked
         FROM security_events e WHERE created_at > ${since} AND source_ip IS NOT NULL
        GROUP BY source_ip ORDER BY events DESC LIMIT 10`),
    q(
      `SELECT type, count(*)::int AS n FROM security_events WHERE created_at > ${since} GROUP BY type ORDER BY n DESC LIMIT 12`,
    ),
    q(`SELECT id, type, severity::text, classification::text, status::text, host(source_ip) AS ip, description, action_taken, created_at
         FROM security_events WHERE severity IN ('MEDIUM', 'HIGH', 'CRITICAL') ORDER BY id DESC LIMIT 10`),
  ]);
  const open = Object.fromEntries(openBySeverity.map((r) => [r.severity, r.n]));
  const c = counts[0];
  const g = Object.fromEntries(groups.map((r) => [r.name, r.n]));
  return {
    hours: Number(hours),
    status: status(open),
    openBySeverity: { INFO: 0, LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0, ...open },
    tiles: {
      activeThreats: c.active_threats,
      suspiciousOpen: c.suspicious_open,
      suspiciousRequests: c.suspicious_requests,
      blockedIps: blocked[0].n,
      blockedAutomatically: blocked[0].automatic,
      failedLogins: logins[0].failed,
      failedLoginSources: logins[0].failed_sources,
      successfulLogins: logins[0].ok,
      rateLimitEvents: c.rate_limit_events,
      accountLockouts: c.account_lockouts,
      apiAbuse: g.apiAbuse ?? 0,
      authenticationAlerts: g.authenticationAlerts ?? 0,
      adminSecurityEvents: g.adminSecurityEvents ?? 0,
      confirmedIncidents: c.confirmed_incidents,
    },
    hourly,
    topSources: topIps,
    topTypes,
    recentIncidents: recent.map((r) => ({ ...r, id: Number(r.id) })),
  };
}

function view(e) {
  return {
    id: Number(e.id),
    createdAt: e.created_at,
    type: e.type,
    severity: e.severity,
    classification: e.classification,
    status: e.status,
    ip: e.ip,
    method: e.method,
    endpoint: e.endpoint,
    account: e.user_id ? { id: e.user_id, name: e.user_name } : null,
    description: e.description,
    metadata: e.metadata,
    actionTaken: e.action_taken,
    classifiedBy: e.classified_by_name ?? null,
    resolvedBy: e.resolved_by_name ?? null,
    resolvedAt: e.resolved_at,
    resolutionNote: e.resolution_note,
  };
}

const SELECT = `
  SELECT e.*, host(e.source_ip) AS ip, u.full_name AS user_name, cb.full_name AS classified_by_name, rb.full_name AS resolved_by_name
    FROM security_events e
    LEFT JOIN users u ON u.id = e.user_id
    LEFT JOIN users cb ON cb.id = e.classified_by
    LEFT JOIN users rb ON rb.id = e.resolved_by`;

async function events({ severity, classification, status: st, type, ip, userId, q, from, to, page, limit }) {
  const p = [];
  const c = [];
  if (severity) c.push(`e.severity = ANY($${p.push(severity.split(','))}::security_severity[])`);
  if (classification) c.push(`e.classification = $${p.push(classification)}`);
  if (st) c.push(`e.status = $${p.push(st)}`);
  if (type) c.push(`e.type = $${p.push(type)}`);
  if (ip) c.push(`e.source_ip <<= $${p.push(ip)}::cidr`);
  if (userId) c.push(`e.user_id = $${p.push(userId)}`);
  if (q) c.push(`(e.description ILIKE $${p.push(`%${q}%`)} OR e.endpoint ILIKE $${p.length})`);
  if (from) c.push(`e.created_at >= $${p.push(from)}`);
  if (to) c.push(`e.created_at < $${p.push(to)}`);
  const { rows } = await db.query(
    `SELECT x.*, count(*) OVER () AS total FROM (${SELECT} ${c.length ? `WHERE ${c.join(' AND ')}` : ''}) x
      ORDER BY x.id DESC LIMIT $${p.push(limit)} OFFSET $${p.push((page - 1) * limit)}`,
    p,
  );
  return { items: rows.map(view), meta: { page, limit, total: rows[0] ? Number(rows[0].total) : 0 } };
}

async function eventTypes() {
  const { rows } = await db.query('SELECT DISTINCT type FROM security_events ORDER BY type');
  return rows.map((r) => r.type);
}

async function event(id) {
  const { rows } = await db.query(`${SELECT} WHERE e.id = $1`, [id]);
  if (!rows.length) throw new AppError('NOT_FOUND', 'Security event not found.');
  const e = view(rows[0]);
  const related = e.ip
    ? (
        await db.query(`${SELECT} WHERE e.source_ip = $1::inet AND e.id <> $2 ORDER BY e.id DESC LIMIT 20`, [e.ip, id])
      ).rows.map(view)
    : [];
  return { ...e, related };
}

/**
 * Triage. A person may acknowledge, resolve, mark as a false positive, re-open,
 * or reclassify (only a person can confirm an incident). Audited.
 */
async function triage(id, auth, { status: next, classification, note }, ctx) {
  return db.withTransaction(async (c) => {
    const { rows } = await c.query('SELECT * FROM security_events WHERE id = $1 FOR UPDATE', [id]);
    const e = rows[0];
    if (!e) throw new AppError('NOT_FOUND', 'Security event not found.');
    const closing = next === 'RESOLVED' || next === 'FALSE_POSITIVE';
    if (closing && !note) throw new AppError('VALIDATION_ERROR', 'Say what was found or done (resolution note).');
    const newStatus = next ?? e.status;
    const newClass = next === 'FALSE_POSITIVE' ? 'SECURITY_EVENT' : (classification ?? e.classification);
    await c.query(
      `UPDATE security_events
          SET status = $2::security_event_status, classification = $3::security_classification,
              classified_by = CASE WHEN $3::security_classification <> classification THEN $4::uuid ELSE classified_by END,
              resolved_by = CASE WHEN $5::boolean THEN $4::uuid WHEN $2::security_event_status = 'OPEN' THEN NULL ELSE resolved_by END,
              resolved_at = CASE WHEN $5::boolean THEN now() WHEN $2::security_event_status = 'OPEN' THEN NULL ELSE resolved_at END,
              resolution_note = coalesce($6::text, resolution_note)
        WHERE id = $1`,
      [id, newStatus, newClass, auth.userId, closing, note ?? null],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action:
        newClass === 'CONFIRMED_INCIDENT' && e.classification !== 'CONFIRMED_INCIDENT'
          ? 'SECURITY_INCIDENT_CONFIRMED'
          : 'SECURITY_EVENT_TRIAGED',
      targetType: 'SECURITY_EVENT',
      targetId: id,
      targetLabel: e.type,
      previous: { status: e.status, classification: e.classification },
      next: { status: newStatus, classification: newClass },
      reason: note ?? null,
      ctx,
    });
    const { rows: out } = await c.query(`${SELECT} WHERE e.id = $1`, [id]);
    return view(out[0]);
  });
}

module.exports = { overview, events, eventTypes, event, triage, GROUPS };
