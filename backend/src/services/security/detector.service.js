'use strict';

/**
 * Automatic defensive protection (Section 55.4):  detect -> log -> alert -> (temporarily block).
 *
 * After each security-relevant event the detector looks at recent activity from
 * the same IP address (and, for admins, the same account) and applies a few
 * clear rules. Thresholds are settings the Super Admin can change.
 *
 * Avoiding harm to legitimate users (many Kenyan phone users share one IP
 * through their mobile network):
 *   - thresholds are deliberately high, and password guessing must span several accounts
 *   - automatic blocks are ALWAYS temporary (15 min, doubling on repeats, max 24 h)
 *   - allow-listed addresses are never blocked
 *   - findings are labelled "Suspicious" or "Potential threat"; only a person can
 *     confirm an incident
 *   - each finding is raised once per window, not on every request
 */

const db = require('../../config/database');
const settings = require('../settings.service');
const notifications = require('../notification.service');
const ipRules = require('./ipRules.service');
const logger = require('../../utils/logger');

/** Writes a finding (detector events are recorded directly, without re-triggering detection). */
async function raise({ type, severity, classification, ip = null, userId = null, description, metadata, actionTaken }) {
  const { rows } = await db.query(
    `INSERT INTO security_events (type, severity, classification, source_ip, user_id, description, metadata, action_taken)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [type, severity, classification, ip, userId, description, metadata ?? {}, actionTaken ?? null],
  );
  const id = Number(rows[0].id);
  const realtime = require('../../realtime');
  realtime.emit('admin:security', 'security:event', {
    id,
    type,
    severity,
    classification,
    ip,
    description,
    actionTaken,
  });
  if (['HIGH', 'CRITICAL'].includes(severity)) {
    await notifications.notifyPermissionHolders(db, 'security.view', {
      type: 'SECURITY_ALERT',
      title: `${severity === 'CRITICAL' ? 'Critical' : 'High'} security alert`,
      body: description,
      data: { securityEventId: id, ip },
    });
  }
  return id;
}

/** True if this finding was already raised for this IP/user within the window. */
async function alreadyRaised(type, { ip, userId }, minutes) {
  const { rows } = await db.query(
    `SELECT 1 FROM security_events
      WHERE type = $1 AND created_at > now() - make_interval(mins => $4)
        AND ($2::inet IS NULL OR source_ip = $2) AND ($3::uuid IS NULL OR user_id = $3) LIMIT 1`,
    [type, ip, userId, minutes],
  );
  return rows.length > 0;
}

async function block(ip, reason) {
  if (!(await settings.get('security.auto_block_enabled')))
    return { actionTaken: 'ALERTED (automatic blocking is switched off)' };
  const rule = await ipRules.autoBlock(ip, {
    minutes: Number(await settings.get('security.auto_block_minutes')),
    reason,
  });
  if (!rule) return { actionTaken: 'ALERTED (address is allow-listed or already blocked)' };
  return { actionTaken: `TEMPORARY_IP_BLOCK_${rule.minutes}_MIN`, rule };
}

const countEvents = async (ip, type, minutes) =>
  (
    await db.query(
      `SELECT count(*)::int AS n FROM security_events WHERE source_ip = $1 AND type = $2 AND created_at > now() - make_interval(mins => $3)`,
      [ip, type, minutes],
    )
  ).rows[0].n;

// ---- Rules -------------------------------------------------------------------------------------
async function checkPasswordGuessing(ip, w) {
  const threshold = Number(await settings.get('security.failed_login_ip_threshold'));
  const { rows } = await db.query(
    `SELECT count(*)::int AS failed, count(DISTINCT identifier_hash)::int AS accounts
       FROM login_attempts WHERE ip = $1 AND NOT success AND created_at > now() - make_interval(mins => $2)`,
    [ip, w],
  );
  const { failed, accounts } = rows[0];
  if (failed < threshold || accounts < 5 || (await alreadyRaised('PASSWORD_GUESSING_SUSPECTED', { ip }, w))) return;
  const b = await block(ip, `Automatic: ${failed} failed sign-ins on ${accounts} accounts in ${w} minutes`);
  await raise({
    type: 'PASSWORD_GUESSING_SUSPECTED',
    severity: 'HIGH',
    classification: 'POTENTIAL_THREAT',
    ip,
    description: `${failed} failed sign-ins on ${accounts} different accounts from one IP in ${w} minutes (possible password guessing).`,
    metadata: { failed, accounts, windowMinutes: w },
    actionTaken: b.actionTaken,
  });
}

async function checkRepeated(ip, w, { sourceType, settingKey, findingType, describe }) {
  const threshold = Number(await settings.get(settingKey));
  const n = await countEvents(ip, sourceType, w);
  if (n < threshold) return;
  // Flag at the threshold; block at twice the threshold (clearly not a one-off mistake).
  if (n >= threshold * 2 && !(await alreadyRaised(`${findingType}_BLOCKED`, { ip }, w))) {
    const b = await block(ip, `Automatic: ${describe(n, w)}`);
    await raise({
      type: `${findingType}_BLOCKED`,
      severity: 'HIGH',
      classification: 'POTENTIAL_THREAT',
      ip,
      description: `${describe(n, w)}. Activity continued after the first warning.`,
      metadata: { count: n, windowMinutes: w },
      actionTaken: b.actionTaken,
    });
  } else if (!(await alreadyRaised(findingType, { ip }, w))) {
    await raise({
      type: findingType,
      severity: 'MEDIUM',
      classification: 'SUSPICIOUS',
      ip,
      description: `${describe(n, w)}.`,
      metadata: { count: n, windowMinutes: w },
      actionTaken: 'ALERTED',
    });
  }
}

async function checkApiAbuse(ip, w) {
  const threshold = Number(await settings.get('security.rate_limit_block_threshold'));
  const n = await countEvents(ip, 'RATE_LIMIT_EXCEEDED', w);
  if (n < threshold || (await alreadyRaised('API_ABUSE_SUSPECTED', { ip }, w))) return;
  const b = await block(ip, `Automatic: hit the rate limit ${n} times in ${w} minutes`);
  await raise({
    type: 'API_ABUSE_SUSPECTED',
    severity: 'HIGH',
    classification: 'POTENTIAL_THREAT',
    ip,
    description: `One IP kept exceeding request limits (${n} times in ${w} minutes).`,
    metadata: { count: n, windowMinutes: w },
    actionTaken: b.actionTaken,
  });
}

/** Many new accounts from one address: review, never block (a school or office may be behind it). */
async function checkMassRegistration(ip) {
  const threshold = Number(await settings.get('security.registrations_per_ip_hour'));
  const { rows } = await db.query(
    `SELECT count(DISTINCT user_id)::int AS n FROM consents WHERE ip = $1 AND granted_at > now() - interval '1 hour'`,
    [ip],
  );
  if (rows[0].n < threshold || (await alreadyRaised('MULTIPLE_ACCOUNTS_ONE_SOURCE', { ip }, 60))) return;
  await raise({
    type: 'MULTIPLE_ACCOUNTS_ONE_SOURCE',
    severity: 'MEDIUM',
    classification: 'SUSPICIOUS',
    ip,
    description: `${rows[0].n} new accounts were created from one IP within an hour. Review before acting: offices and schools share addresses.`,
    metadata: { accounts: rows[0].n },
    actionTaken: 'ALERTED',
  });
}

/** An admin opening many ID numbers / documents in a short time. */
async function checkAdminActivity(userId, w) {
  const threshold = Number(await settings.get('security.admin_sensitive_views_threshold'));
  const { rows } = await db.query(
    `SELECT count(*)::int AS n, max(actor_name) AS name FROM audit_logs
      WHERE actor_user_id = $1 AND created_at > now() - make_interval(mins => $2)
        AND action IN ('VENDOR_ID_VIEWED', 'VENDOR_DOCUMENT_VIEWED', 'RIDER_ID_VIEWED', 'RIDER_DOCUMENT_VIEWED')`,
    [userId, w],
  );
  if (rows[0].n < threshold || (await alreadyRaised('ABNORMAL_ADMIN_ACTIVITY', { userId }, w))) return;
  await raise({
    type: 'ABNORMAL_ADMIN_ACTIVITY',
    severity: 'HIGH',
    classification: 'SUSPICIOUS',
    userId,
    description: `${rows[0].name} opened ${rows[0].n} ID numbers or documents in ${w} minutes. This may be normal review work; please check.`,
    metadata: { views: rows[0].n, windowMinutes: w },
    actionTaken: 'ALERTED',
  });
}

/** An admin signing in from an address they have never used before (information only). */
async function checkAdminNewAddress(userId, ip) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM login_attempts
      WHERE user_id = $1 AND success AND app = 'ADMIN' AND ip = $2 AND created_at < now() - interval '5 seconds'`,
    [userId, ip],
  );
  const { rows: any } = await db.query(
    `SELECT 1 FROM login_attempts WHERE user_id = $1 AND success AND app = 'ADMIN' AND created_at < now() - interval '5 seconds' LIMIT 1`,
    [userId],
  );
  if (rows[0].n > 0 || !any.length) return; // seen before, or their very first sign-in
  await raise({
    type: 'ADMIN_SIGN_IN_NEW_ADDRESS',
    severity: 'LOW',
    classification: 'SECURITY_EVENT',
    ip,
    userId,
    description: 'An admin signed in from an IP address they have not used before.',
    actionTaken: 'LOGGED',
  });
}

/**
 * Runs the rules relevant to `trigger`. Never throws: detection must not break
 * the request that triggered it.
 */
async function evaluate({ trigger, ip, userId = null }) {
  try {
    const address = ipRules.normaliseIp(ip);
    const w = Number(await settings.get('security.detection_window_minutes'));
    switch (trigger) {
      case 'LOGIN_FAILED':
        if (address) await checkPasswordGuessing(address, w);
        break;
      case 'FORBIDDEN_ACCESS':
        await checkRepeated(address, w, {
          sourceType: 'FORBIDDEN_ACCESS',
          settingKey: 'security.forbidden_ip_threshold',
          findingType: 'RESTRICTED_ENDPOINT_PROBING',
          describe: (n, m) => `${n} refused requests to restricted endpoints from one IP in ${m} minutes`,
        });
        break;
      case 'INVALID_TOKEN':
        await checkRepeated(address, w, {
          sourceType: 'INVALID_TOKEN',
          settingKey: 'security.invalid_token_ip_threshold',
          findingType: 'TOKEN_TAMPERING_SUSPECTED',
          describe: (n, m) => `${n} forged or tampered sign-in tokens from one IP in ${m} minutes`,
        });
        break;
      case 'RATE_LIMIT_EXCEEDED':
        await checkApiAbuse(address, w);
        break;
      case 'REGISTERED':
        if (address) await checkMassRegistration(address);
        break;
      case 'ADMIN_SIGNED_IN':
        if (address && userId) await checkAdminNewAddress(userId, address);
        break;
      case 'ADMIN_SENSITIVE_VIEW':
        if (userId) await checkAdminActivity(userId, w);
        break;
      default:
        break;
    }
  } catch (err) {
    logger.error({ err, trigger }, 'Security detection failed');
  }
}

// ---- Traffic spikes (in-memory, per API server) -------------------------------------------------
const minutes = new Map(); // minute -> request count
let lastSpikeAt = 0;

/** Counts a request; once a minute compares the last minute with the previous 30. */
function countRequest(now = Date.now()) {
  const minute = Math.floor(now / 60_000);
  minutes.set(minute, (minutes.get(minute) || 0) + 1);
  if (minutes.size > 40) for (const k of [...minutes.keys()].sort().slice(0, minutes.size - 40)) minutes.delete(k);
}

async function checkTrafficSpike(now = Date.now()) {
  const minute = Math.floor(now / 60_000) - 1; // the last complete minute
  const last = minutes.get(minute) || 0;
  const history = [];
  for (let m = minute - 30; m < minute; m += 1) if (minutes.has(m)) history.push(minutes.get(m));
  if (history.length < 10 || last < 600 || now - lastSpikeAt < 15 * 60_000) return false;
  const normal = history.reduce((a, b) => a + b, 0) / history.length;
  const multiplier = Number(await settings.get('security.traffic_spike_multiplier'));
  if (last < normal * multiplier) return false;
  lastSpikeAt = now;
  await raise({
    type: 'TRAFFIC_SPIKE',
    severity: 'MEDIUM',
    classification: 'SECURITY_EVENT',
    description: `${last} requests in one minute against a normal ${Math.round(normal)} per minute. Could be a promotion going viral or abuse; check the top sources.`,
    metadata: { requests: last, normalPerMinute: Math.round(normal) },
    actionTaken: 'ALERTED',
  });
  return true;
}

/** Blocks an address now (attack signatures, floods under attack). Same rules as automatic blocks. */
const blockNow = (ip, reason) => block(ipRules.normaliseIp(ip), reason);

module.exports = { evaluate, raise, countRequest, checkTrafficSpike, blockNow, _minutes: minutes };
