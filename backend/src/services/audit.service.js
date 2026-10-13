'use strict';

/**
 * Writes to the tamper-evident audit log (Section 27). Always call it with the
 * same transaction client as the change being audited, so the change and its
 * audit record are committed together or not at all.
 */

const { staffLabel } = require('../utils/roles');

const SENSITIVE_VIEWS = new Set([
  'VENDOR_ID_VIEWED',
  'VENDOR_DOCUMENT_VIEWED',
  'RIDER_ID_VIEWED',
  'RIDER_DOCUMENT_VIEWED',
]);

async function record(
  q,
  {
    actor,
    action,
    targetType,
    targetId = null,
    targetLabel = null,
    previous = null,
    next = null,
    reason = null,
    ctx = {},
  },
) {
  const { rows } = await q.query(
    `INSERT INTO audit_logs
       (actor_user_id, actor_name, actor_role, action, target_type, target_id, target_label,
        previous_value, new_value, reason, ip, user_agent, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id, created_at`,
    [
      actor.id || null,
      actor.name,
      actor.role,
      action,
      targetType,
      targetId === null ? null : String(targetId),
      targetLabel,
      previous,
      next,
      reason,
      ctx.ip || null,
      ctx.userAgent || null,
      ctx.requestId || null,
    ],
  );
  if (SENSITIVE_VIEWS.has(action) && actor.id) {
    // Unusual numbers of ID / document views are flagged (Section 55.2 "abnormal admin activity").
    const check = () =>
      require('./security/detector.service').evaluate({ trigger: 'ADMIN_SENSITIVE_VIEW', userId: actor.id });
    if (typeof q.afterCommit === 'function') q.afterCommit(check);
    else check();
  }
  return rows[0];
}

const SYSTEM_ACTOR = Object.freeze({ id: null, name: 'System', role: 'SYSTEM' });

/** The signed-in admin as an audit actor: exactly which administrator did it (Section 27). */
async function actorFromAuth(q, auth) {
  const { rows } = await q.query('SELECT full_name FROM users WHERE id = $1', [auth.userId]);
  return {
    id: auth.userId,
    name: rows[0] ? rows[0].full_name : 'Unknown',
    role: staffLabel(auth.roles),
  };
}

module.exports = { record, SYSTEM_ACTOR, actorFromAuth };
