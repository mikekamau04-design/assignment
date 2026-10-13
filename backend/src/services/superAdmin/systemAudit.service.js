'use strict';

/**
 * System audit (Section 55.6): direct answers to the Super Admin's questions -
 * who logged in, who failed to, who changed permissions, commissions, suspensions,
 * advertisements, security settings, IP blocks. Each question is a fixed query
 * over the tamper-evident audit log or the sign-in log; nothing is free-form SQL.
 */

const db = require('../../config/database');

const AUDIT_QUESTIONS = {
  permissions: {
    title: 'Who changed permissions or admin accounts?',
    actions: [
      'ROLE_CREATED',
      'ROLE_PERMISSIONS_CHANGED',
      'ROLE_UPDATED',
      'ROLE_DELETED',
      'ADMIN_CREATED',
      'ADMIN_ROLES_CHANGED',
      'ADMIN_UPDATED',
      'ADMIN_DEACTIVATED',
      'ADMIN_REACTIVATED',
      'SUPER_ADMIN_CREATED',
    ],
  },
  commissions: {
    title: 'Who changed commissions or fees?',
    actions: [
      'COMMISSION_SETTING_CHANGED',
      'CATEGORY_COMMISSION_CHANGED',
      'PRICING_RULES_SCHEDULED',
      'PRICING_RULES_RESTORED',
      'PRICING_RULES_CANCELLED',
    ],
  },
  suspensions: {
    title: 'Who suspended or reactivated an account?',
    actions: [
      'VENDOR_SUSPENDED',
      'VENDOR_REACTIVATED',
      'RIDER_SUSPENDED',
      'RIDER_REACTIVATED',
      'CUSTOMER_SUSPENDED',
      'CUSTOMER_REACTIVATED',
      'ACCOUNT_SUSPENDED',
      'ACCOUNT_REACTIVATED',
      'ADMIN_DEACTIVATED',
      'ADMIN_REACTIVATED',
    ],
  },
  advertisements: {
    title: 'Who changed advertisements?',
    actionPrefix: 'ADVERTISEMENT_',
  },
  settings: {
    title: 'Who changed platform settings?',
    actions: ['SETTING_CHANGED', 'COMMISSION_SETTING_CHANGED', 'COUNTY_SERVICE_PAUSED', 'COUNTY_SERVICE_RESUMED'],
  },
  security: {
    title: 'Who changed security settings?',
    actions: ['SETTING_CHANGED'],
    targetPrefixes: ['security.', 'auth.'],
  },
  ip: {
    title: 'Who blocked or unblocked an IP address?',
    actions: ['IP_BLOCKED', 'IP_UNBLOCKED', 'IP_ALLOWLISTED', 'IP_RULE_REMOVED'],
  },
  exports: {
    title: 'Who exported data?',
    actionSuffix: '_EXPORTED',
  },
  sensitive: {
    title: 'Who viewed ID numbers or documents?',
    actions: ['VENDOR_ID_VIEWED', 'VENDOR_DOCUMENT_VIEWED', 'RIDER_ID_VIEWED', 'RIDER_DOCUMENT_VIEWED'],
  },
};

const LOGIN_QUESTIONS = {
  logins: { title: 'Who signed in?', success: true },
  failedLogins: { title: 'Who failed to sign in?', success: false },
};

const QUESTIONS = Object.fromEntries([
  ...Object.entries(AUDIT_QUESTIONS).map(([k, v]) => [k, v.title]),
  ...Object.entries(LOGIN_QUESTIONS).map(([k, v]) => [k, v.title]),
]);

async function answer(question, { from, to, app, page, limit }) {
  const range = [from ?? null, to ?? null];
  if (LOGIN_QUESTIONS[question]) {
    const { rows } = await db.query(
      `SELECT la.id, la.created_at, la.success, la.reason, la.app::text AS app, host(la.ip) AS ip,
              u.id AS user_id, u.full_name, u.email::text AS email, count(*) OVER () AS total
         FROM login_attempts la LEFT JOIN users u ON u.id = la.user_id
        WHERE la.success = $1 AND ($2::timestamptz IS NULL OR la.created_at >= $2) AND ($3::timestamptz IS NULL OR la.created_at < $3)
          AND ($4::app_client IS NULL OR la.app = $4)
        ORDER BY la.id DESC LIMIT $5 OFFSET $6`,
      [LOGIN_QUESTIONS[question].success, ...range, app ?? null, limit, (page - 1) * limit],
    );
    return {
      question,
      title: LOGIN_QUESTIONS[question].title,
      kind: 'logins',
      items: rows.map((r) => ({
        id: Number(r.id),
        at: r.created_at,
        success: r.success,
        reason: r.reason,
        app: r.app,
        ip: r.ip,
        // A failed attempt for an unknown account has no user: only a hash of what was typed is kept.
        user: r.user_id ? { id: r.user_id, name: r.full_name, email: r.email } : null,
      })),
      meta: { page, limit, total: rows[0] ? Number(rows[0].total) : 0 },
    };
  }

  const q = AUDIT_QUESTIONS[question];
  const { rows } = await db.query(
    `SELECT a.*, host(a.ip) AS ip, count(*) OVER () AS total FROM audit_logs a
      WHERE ($1::text[] IS NULL OR a.action = ANY($1))
        AND ($2::text IS NULL OR a.action LIKE $2 || '%')
        AND ($3::text IS NULL OR a.action LIKE '%' || $3)
        AND ($4::text[] IS NULL OR EXISTS (SELECT 1 FROM unnest($4::text[]) p WHERE a.target_id LIKE p || '%'))
        AND ($5::timestamptz IS NULL OR a.created_at >= $5) AND ($6::timestamptz IS NULL OR a.created_at < $6)
      ORDER BY a.id DESC LIMIT $7 OFFSET $8`,
    [
      q.actions ?? null,
      q.actionPrefix ?? null,
      q.actionSuffix ?? null,
      q.targetPrefixes ?? null,
      ...range,
      limit,
      (page - 1) * limit,
    ],
  );
  return {
    question,
    title: q.title,
    kind: 'audit',
    items: rows.map((a) => ({
      id: Number(a.id),
      at: a.created_at,
      actor: { id: a.actor_user_id, name: a.actor_name, role: a.actor_role },
      action: a.action,
      target: { type: a.target_type, id: a.target_id, label: a.target_label },
      previousValue: a.previous_value,
      newValue: a.new_value,
      reason: a.reason,
      ip: a.ip,
    })),
    meta: { page, limit, total: rows[0] ? Number(rows[0].total) : 0 },
  };
}

module.exports = { QUESTIONS, answer };
