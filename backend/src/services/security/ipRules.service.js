'use strict';

/**
 * IP allow / block rules (Section 55.3), checked on every request.
 *
 *   BLOCK  requests from the address (or range) are refused with IP_BLOCKED
 *   ALLOW  the address is never blocked automatically and skips rate limits
 *          (e.g. the office, or a partner's server)
 *
 * Temporary blocks are preferred: automatic blocks always expire, and manual
 * blocks have an expiry unless an authorised admin chooses "permanent".
 * Rules are cached in memory (node:net BlockList) and refreshed every 15 s, and
 * immediately on this server after a change.
 */

const net = require('node:net');
const db = require('../../config/database');
const audit = require('../audit.service');
const AppError = require('../../utils/AppError');
const logger = require('../../utils/logger');

const REFRESH_MS = 15_000;
let cache = { block: new net.BlockList(), allow: new net.BlockList(), loadedAt: 0 };
let loading = null;

/** "::ffff:1.2.3.4" (IPv4 seen through an IPv6 socket) -> "1.2.3.4". */
function normaliseIp(ip) {
  if (!ip) return null;
  const s = String(ip).trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(s);
  return mapped ? mapped[1] : s;
}

/** Parses "1.2.3.4", "1.2.3.0/24" or an IPv6 address/range. Returns { address, prefix, family }. */
function parseRange(input) {
  const [raw, bits] = String(input).trim().split('/');
  const address = normaliseIp(raw);
  const family = net.isIP(address);
  if (!family) throw new AppError('VALIDATION_ERROR', 'Enter a valid IPv4 or IPv6 address.');
  const max = family === 4 ? 32 : 128;
  const prefix = bits === undefined ? max : Number(bits);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max)
    throw new AppError('VALIDATION_ERROR', 'The range size is not valid.');
  return { address, prefix, family: family === 4 ? 'ipv4' : 'ipv6', cidr: `${address}/${prefix}` };
}

async function reload() {
  const { rows } = await db.query(
    `SELECT host(ip_range) AS address, masklen(ip_range) AS prefix, family(ip_range) AS family, list
       FROM ip_rules WHERE removed_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
  );
  const next = { block: new net.BlockList(), allow: new net.BlockList(), loadedAt: Date.now() };
  for (const r of rows) {
    const list = r.list === 'BLOCK' ? next.block : next.allow;
    list.addSubnet(r.address, r.prefix, r.family === 4 ? 'ipv4' : 'ipv6');
  }
  cache = next;
}

async function ensureFresh() {
  if (Date.now() - cache.loadedAt < REFRESH_MS) return;
  if (!loading) {
    loading = reload()
      .catch((err) => logger.error({ err }, 'Could not load IP rules'))
      .finally(() => {
        loading = null;
      });
  }
  await loading;
}

function check(list, ip) {
  const address = normaliseIp(ip);
  const family = net.isIP(address);
  if (!family) return false;
  return list.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

async function isAllowed(ip) {
  await ensureFresh();
  return check(cache.allow, ip);
}

/** Blocked = on the block list and not on the allow list. */
async function isBlocked(ip) {
  await ensureFresh();
  return check(cache.block, ip) && !check(cache.allow, ip);
}

/** Express middleware: refuses requests from blocked addresses. */
async function ipGuard(req, res, next) {
  // Health checks (load balancers, uptime monitors) never touch the database.
  if (req.path.startsWith('/health')) return next();
  if (await isBlocked(req.ip)) {
    require('./traffic.service').mark(req, 'blocked');
    return next(new AppError('IP_BLOCKED'));
  }
  return next();
}

const invalidate = () => {
  cache = { ...cache, loadedAt: 0 };
};

// ---- Changes (manual and automatic) ------------------------------------------------------
const view = (r) => ({
  id: r.id,
  ip: r.ip_range,
  list: r.list,
  source: r.source,
  reason: r.reason,
  expiresAt: r.expires_at,
  createdAt: r.created_at,
  createdBy: r.created_by ? { id: r.created_by, name: r.created_by_name } : null,
  removedAt: r.removed_at,
  removedBy: r.removed_by ? { id: r.removed_by, name: r.removed_by_name } : null,
  removalReason: r.removal_reason,
  active: !r.removed_at && (!r.expires_at || new Date(r.expires_at) > new Date()),
});

const SELECT = `
  SELECT r.*, r.ip_range::text AS ip_range, cu.full_name AS created_by_name, ru.full_name AS removed_by_name
    FROM ip_rules r LEFT JOIN users cu ON cu.id = r.created_by LEFT JOIN users ru ON ru.id = r.removed_by`;

/** Ranges wider than this could cut off a whole mobile network (thousands of customers). */
const WIDEST = { ipv4: 24, ipv6: 48 };

/**
 * Adds a rule by an admin. `hours` null = permanent (blocks need security.manage for that).
 * Refuses to block the admin's own address, which would lock them out.
 */
async function addRule(auth, { ip, list, reason, hours }, ctx) {
  const r = parseRange(ip);
  if (r.prefix < WIDEST[r.family]) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Ranges wider than /${WIDEST[r.family]} are not allowed: they could cut off a whole mobile network.`,
    );
  }
  if (list === 'BLOCK' && ctx.ip) {
    const self = new net.BlockList();
    self.addSubnet(r.address, r.prefix, r.family);
    if (check(self, ctx.ip)) throw new AppError('INVALID_STATE', 'This would block your own connection.');
  }
  const id = await db.withTransaction(async (c) => {
    // A new rule replaces any active rule for exactly the same address/range.
    await c.query(
      `UPDATE ip_rules SET removed_at = now(), removed_by = $2, removal_reason = 'Replaced by a new rule'
        WHERE ip_range = $1::cidr AND removed_at IS NULL`,
      [r.cidr, auth.userId],
    );
    const { rows } = await c.query(
      `INSERT INTO ip_rules (ip_range, list, source, reason, expires_at, created_by)
       VALUES ($1, $2, 'MANUAL', $3, CASE WHEN $4::int IS NULL THEN NULL ELSE now() + make_interval(hours => $4) END, $5)
       RETURNING id, expires_at`,
      [r.cidr, list, reason, hours ?? null, auth.userId],
    );
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: list === 'BLOCK' ? 'IP_BLOCKED' : 'IP_ALLOWLISTED',
      targetType: 'IP',
      targetId: r.cidr,
      targetLabel: r.cidr,
      next: { list, expiresAt: rows[0].expires_at, permanent: hours === null || hours === undefined },
      reason,
      ctx,
    });
    return rows[0].id;
  });
  invalidate();
  const { rows } = await db.query(`${SELECT} WHERE r.id = $1`, [id]);
  return view(rows[0]);
}

async function removeRule(ruleId, auth, { reason }, ctx) {
  await db.withTransaction(async (c) => {
    const { rows } = await c.query('SELECT *, ip_range::text AS ip FROM ip_rules WHERE id = $1 FOR UPDATE', [ruleId]);
    const r = rows[0];
    if (!r) throw new AppError('NOT_FOUND', 'Rule not found.');
    if (r.removed_at) throw new AppError('INVALID_STATE', 'This rule was already removed.');
    await c.query(`UPDATE ip_rules SET removed_at = now(), removed_by = $2, removal_reason = $3 WHERE id = $1`, [
      ruleId,
      auth.userId,
      reason,
    ]);
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: r.list === 'BLOCK' ? 'IP_UNBLOCKED' : 'IP_RULE_REMOVED',
      targetType: 'IP',
      targetId: r.ip,
      targetLabel: r.ip,
      previous: { list: r.list, source: r.source, reason: r.reason, expiresAt: r.expires_at },
      reason,
      ctx,
    });
  });
  invalidate();
}

/**
 * Automatic temporary block (never permanent). The length doubles for each earlier
 * automatic block of the same address in the last 30 days, up to 24 hours.
 * @returns the rule, or null if the address is allow-listed or already blocked.
 */
async function autoBlock(ip, { minutes, reason }) {
  const address = normaliseIp(ip);
  if (!net.isIP(address) || (await isAllowed(address))) return null;
  const cidr = `${address}/${net.isIP(address) === 4 ? 32 : 128}`;
  return db.withTransaction(async (c) => {
    const { rows: active } = await c.query(
      `SELECT 1 FROM ip_rules WHERE ip_range >>= $1::inet AND list = 'BLOCK' AND removed_at IS NULL
          AND (expires_at IS NULL OR expires_at > now())`,
      [address],
    );
    if (active.length) return null;
    const { rows: prior } = await c.query(
      `SELECT count(*)::int AS n FROM ip_rules WHERE ip_range = $1::cidr AND source = 'AUTOMATIC' AND created_at > now() - interval '30 days'`,
      [cidr],
    );
    const length = Math.min(24 * 60, minutes * 2 ** prior[0].n);
    const { rows } = await c.query(
      `INSERT INTO ip_rules (ip_range, list, source, reason, expires_at)
       VALUES ($1, 'BLOCK', 'AUTOMATIC', $2, now() + make_interval(mins => $3)) RETURNING id, expires_at`,
      [cidr, reason, length],
    );
    c.afterCommit(invalidate);
    return { id: rows[0].id, expiresAt: rows[0].expires_at, minutes: length, repeat: prior[0].n };
  });
}

async function list({ status, list: which, q, page, limit }) {
  const conds = [];
  const params = [];
  if (status === 'ACTIVE') conds.push('r.removed_at IS NULL AND (r.expires_at IS NULL OR r.expires_at > now())');
  if (status === 'ENDED') conds.push('(r.removed_at IS NOT NULL OR r.expires_at <= now())');
  if (which) conds.push(`r.list = $${params.push(which)}`);
  if (q) conds.push(`(r.ip_range::text LIKE $${params.push(`${q}%`)} OR r.reason ILIKE $${params.push(`%${q}%`)})`);
  const { rows } = await db.query(
    `SELECT x.*, count(*) OVER () AS total FROM (${SELECT} ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''}) x
      ORDER BY x.created_at DESC LIMIT $${params.push(limit)} OFFSET $${params.push((page - 1) * limit)}`,
    params,
  );
  return { items: rows.map(view), meta: { page, limit, total: rows[0] ? Number(rows[0].total) : 0 } };
}

/** Everything known about one address (Section 55.3 "View IP"). Counts only for sign-ins. */
async function lookup(ip) {
  const address = normaliseIp(ip);
  if (!net.isIP(address)) throw new AppError('VALIDATION_ERROR', 'Enter a valid IP address.');
  const [rules, events, byType, logins, regs] = await Promise.all([
    db.query(`${SELECT} WHERE r.ip_range >>= $1::inet ORDER BY r.created_at DESC LIMIT 50`, [address]),
    db.query(
      `SELECT id, type, severity, classification, status, endpoint, description, action_taken, created_at
         FROM security_events WHERE source_ip = $1::inet ORDER BY id DESC LIMIT 50`,
      [address],
    ),
    db.query(
      `SELECT type, count(*)::int AS n FROM security_events WHERE source_ip = $1::inet GROUP BY type ORDER BY n DESC`,
      [address],
    ),
    db.query(
      `SELECT count(*) FILTER (WHERE success)::int AS succeeded, count(*) FILTER (WHERE NOT success)::int AS failed,
              count(DISTINCT identifier_hash)::int AS accounts_tried, max(created_at) AS last_attempt
         FROM login_attempts WHERE ip = $1::inet AND created_at > now() - interval '30 days'`,
      [address],
    ),
    db.query(
      `SELECT count(DISTINCT user_id)::int AS n FROM consents WHERE ip = $1::inet AND granted_at > now() - interval '30 days'`,
      [address],
    ),
  ]);
  const ruleViews = rules.rows.map(view);
  const activeBlock = ruleViews.find((r) => r.active && r.list === 'BLOCK');
  const activeAllow = ruleViews.find((r) => r.active && r.list === 'ALLOW');
  return {
    ip: address,
    status: activeAllow ? 'ALLOWED' : activeBlock ? 'BLOCKED' : 'NORMAL',
    activeRule: activeAllow ?? activeBlock ?? null,
    rules: ruleViews,
    eventsByType: byType.rows,
    recentEvents: events.rows.map((e) => ({ ...e, id: Number(e.id) })),
    // Counts only: which accounts were tried is not shown (Section 55.2, no unnecessary personal data).
    signIns30d: { ...logins.rows[0], accountsRegistered: regs.rows[0].n },
  };
}

module.exports = {
  ipGuard,
  isBlocked,
  isAllowed,
  addRule,
  removeRule,
  autoBlock,
  list,
  lookup,
  normaliseIp,
  invalidate,
  reload,
};
