'use strict';

/**
 * Authorisation guards. Use after `authenticate`.
 *
 *   router.post('/admin/vendors/:id/approve',
 *     authenticate, requireApp('ADMIN'), requirePermission('vendors.approve'), handler)
 *
 * Admin endpoints check PERMISSIONS (live from the database), never role names,
 * so a Super Admin can adjust what each admin role may do.
 */

const { annotate } = require('../docs/annotate');
const db = require('../config/database');
const users = require('../models/user.model');
const securityEvents = require('../services/securityEvent.service');
const AppError = require('../utils/AppError');
const { requestContext } = require('../utils/requestContext');

async function denied(req, description) {
  await securityEvents.record({
    type: 'FORBIDDEN_ACCESS',
    severity: 'LOW',
    ctx: requestContext(req),
    userId: req.auth ? req.auth.userId : null,
    description,
  });
  return new AppError('FORBIDDEN');
}

/** Only tokens issued to these apps (CUSTOMER, VENDOR, RIDER, ADMIN). */
function requireApp(...apps) {
  return annotate(
    async (req, res, next) => {
      if (!req.auth || !apps.includes(req.auth.app)) {
        throw await denied(req, `Endpoint requires app ${apps.join('/')}, token was issued to ${req.auth?.app}`);
      }
      next();
    },
    { apps, errors: ['FORBIDDEN'] },
  );
}

function requireRole(...roles) {
  return annotate(
    async (req, res, next) => {
      if (!req.auth || !roles.some((r) => req.auth.roles.includes(r))) {
        throw await denied(req, `Endpoint requires role ${roles.join('/')}`);
      }
      next();
    },
    { roles, errors: ['FORBIDDEN'] },
  );
}

/** Requires ALL listed permissions. Only admin-app sessions can hold permissions. */
function requirePermission(...permissions) {
  return annotate(
    async (req, res, next) => {
      const ok = req.auth && req.auth.app === 'ADMIN' && (await users.hasPermissions(db, req.auth.userId, permissions));
      if (!ok) throw await denied(req, `Missing permission(s): ${permissions.join(', ')}`);
      next();
    },
    { permissions, errors: ['FORBIDDEN'] },
  );
}

/** Requires AT LEAST ONE of the listed permissions (the service then checks the exact one). */
function requireAnyPermission(...permissions) {
  return annotate(
    async (req, res, next) => {
      if (req.auth && req.auth.app === 'ADMIN') {
        for (const p of permissions) if (await users.hasPermissions(db, req.auth.userId, [p])) return next();
      }
      throw await denied(req, `Needs one of: ${permissions.join(', ')}`);
    },
    { anyOfPermissions: permissions, errors: ['FORBIDDEN'] },
  );
}

function requireVerifiedEmail(req, res, next) {
  if (!req.auth || !req.auth.emailVerified) throw new AppError('EMAIL_NOT_VERIFIED');
  next();
}

function requireVerifiedPhone(req, res, next) {
  if (!req.auth || !req.auth.phoneVerified) throw new AppError('PHONE_NOT_VERIFIED');
  next();
}

/**
 * Blocks restricted actions while the account has an active suspension for this
 * role (e.g. a suspended vendor cannot sell, but may still shop as a customer).
 */
function requireNotSuspended(subject) {
  return annotate(
    async (req, res, next) => {
      const active = await users.activeSuspensions(db, req.auth.userId);
      const hit = active.find((s) => s.subject_type === subject);
      if (hit) {
        const until = hit.expires_at ? ` until ${new Date(hit.expires_at).toISOString()}` : '';
        throw new AppError('ROLE_SUSPENDED', `This account is suspended${until}. Reason: ${hit.reason}`);
      }
      next();
    },
    { errors: ['ROLE_SUSPENDED'] },
  );
}

annotate(requireVerifiedEmail, { verifiedEmail: true, errors: ['EMAIL_NOT_VERIFIED'] });
annotate(requireVerifiedPhone, { verifiedPhone: true, errors: ['PHONE_NOT_VERIFIED'] });

/**
 * Sensitive money actions: the admin must have confirmed their password within
 * `finance.reauth_minutes` (POST /auth/reauthenticate). Server-side, so hiding a
 * button is never the only protection.
 */
function requireRecentAuth() {
  return annotate(
    async (req, res, next) => {
      const settings = require('../services/settings.service');
      const { lastReauthentication } = require('../services/auth.service');
      const at = await lastReauthentication(req.auth.sessionId);
      const minutes = await settings.get('finance.reauth_minutes');
      if (!at || Date.now() - new Date(at).getTime() > minutes * 60_000) throw new AppError('REAUTH_REQUIRED');
      next();
    },
    { errors: ['REAUTH_REQUIRED'] },
  );
}

module.exports = {
  requireRecentAuth,
  requireApp,
  requireRole,
  requirePermission,
  requireAnyPermission,
  requireVerifiedEmail,
  requireVerifiedPhone,
  requireNotSuspended,
};
