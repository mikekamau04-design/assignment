'use strict';

const { annotate } = require('../docs/annotate');
const db = require('../config/database');
const sessions = require('../models/session.model');
const { verifyAccessToken } = require('../services/token.service');
const { canUseApp } = require('../services/auth.service');
const securityEvents = require('../services/securityEvent.service');
const AppError = require('../utils/AppError');
const { requestContext } = require('../utils/requestContext');

/**
 * Turns an access token into the signed-in identity, or throws.
 *
 * The token alone is not trusted: the session and account are re-checked every
 * time, so signing out, suspension, password reset or role removal take effect
 * immediately rather than when the 15-minute token expires. Used by HTTP requests
 * and by live (Socket.IO) connections alike.
 *
 * @returns {{ userId, sessionId, app, roles, emailVerified, phoneVerified }}
 */
async function resolveAccessToken(token, ctx = {}) {
  if (!token) throw new AppError('UNAUTHENTICATED');
  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch (err) {
    if (err.name === 'TokenExpiredError') throw new AppError('TOKEN_EXPIRED');
    // A token with a bad signature was forged or tampered with - worth recording.
    await securityEvents.record({
      type: 'INVALID_TOKEN',
      severity: 'LOW',
      ctx,
      description: `Rejected access token: ${err.message}`,
    });
    throw new AppError('TOKEN_INVALID');
  }

  const session = await sessions.findForAuth(db, payload.sid);
  if (!session || session.user_id !== payload.sub || session.revoked_at) throw new AppError('SESSION_REVOKED');
  if (session.deleted_at) throw new AppError('SESSION_REVOKED');
  if (session.user_status === 'SUSPENDED' || session.user_status === 'LOCKED') throw new AppError('ACCOUNT_SUSPENDED');
  if (session.user_status !== 'ACTIVE') throw new AppError('SESSION_REVOKED');
  if (!canUseApp(session.app, session.roles)) throw new AppError('APP_ACCESS_DENIED');

  return {
    userId: session.user_id,
    sessionId: session.id,
    app: session.app,
    roles: session.roles,
    emailVerified: Boolean(session.email_verified_at),
    phoneVerified: Boolean(session.phone_verified_at),
  };
}

/** Requires a valid access token AND a live session. Sets req.auth. */
async function authenticate(req, res, next) {
  const header = req.get('authorization') || '';
  if (!header.startsWith('Bearer ')) throw new AppError('UNAUTHENTICATED');
  req.auth = await resolveAccessToken(header.slice(7).trim(), requestContext(req));
  next();
}

/**
 * For public endpoints that can do more for a signed-in user (e.g. ads use the
 * customer's county). No token: anonymous. A token that is sent must be valid.
 */
async function optionalAuthenticate(req, res, next) {
  if (!req.get('authorization')) return next();
  return authenticate(req, res, next);
}

const SESSION_ERRORS = ['UNAUTHENTICATED', 'TOKEN_EXPIRED', 'TOKEN_INVALID', 'SESSION_REVOKED', 'ACCOUNT_SUSPENDED'];
annotate(authenticate, { auth: 'required', errors: SESSION_ERRORS });
annotate(optionalAuthenticate, { auth: 'optional', errors: SESSION_ERRORS.slice(1) });

module.exports = { authenticate, optionalAuthenticate, resolveAccessToken };
