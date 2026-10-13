'use strict';

/**
 * Records events for the Security Center (Section 55). Recording must never break
 * the request that triggered it, so failures are logged and swallowed.
 * Wording is deliberately careful: events are "security events" or "suspicious",
 * never called attacks automatically.
 */

const db = require('../config/database');
const logger = require('../utils/logger');

// Event types the detector looks at (Section 55.4).
const DETECTED = new Set(['FORBIDDEN_ACCESS', 'INVALID_TOKEN', 'RATE_LIMIT_EXCEEDED']);

async function record({
  type,
  severity = 'LOW',
  classification = 'SECURITY_EVENT',
  ctx = {},
  userId = null,
  description,
  metadata = {},
  actionTaken = null,
}) {
  let id;
  try {
    const { rows } = await db.query(
      `INSERT INTO security_events
         (type, severity, classification, source_ip, method, endpoint, user_id, description, metadata, action_taken)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        type,
        severity,
        classification,
        ctx.ip || null,
        ctx.method || null,
        ctx.endpoint || null,
        userId,
        description,
        metadata,
        actionTaken,
      ],
    );
    id = Number(rows[0].id);
  } catch (err) {
    logger.error({ err, type }, 'Failed to record security event');
    return null;
  }
  // Required here to avoid require cycles (these modules use this one).
  const realtime = require('../realtime');
  if (severity !== 'INFO' && severity !== 'LOW') {
    realtime.emit('admin:security', 'security:event', {
      id,
      type,
      severity,
      classification,
      ip: ctx.ip || null,
      description,
    });
  }
  // Automatic defensive protection: does this event complete a pattern?
  if (DETECTED.has(type)) await require('./security/detector.service').evaluate({ trigger: type, ip: ctx.ip, userId });
  return id;
}

module.exports = { record };
