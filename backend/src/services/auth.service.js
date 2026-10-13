'use strict';

/**
 * Authentication: registration, sign-in, token refresh, sign-out, verification
 * and password management.
 *
 * Rules followed throughout:
 *  - Inside a transaction, only the transaction client is used (never the pool).
 *  - Emails/SMS and security events are sent AFTER the transaction commits.
 *  - Error messages never reveal more than the user needs.
 */

const db = require('../config/database');
const users = require('../models/user.model');
const sessions = require('../models/session.model');
const locations = require('../models/location.model');
const loginAttempts = require('../models/loginAttempt.model');
const settings = require('./settings.service');
const tokens = require('./token.service');
const verification = require('./verification.service');
const securityEvents = require('./securityEvent.service');
const audit = require('./audit.service');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const { sha256 } = require('../utils/crypto');
const { isStaff, staffLabel } = require('../utils/roles');
// Lazy: the detector depends on modules that depend on this one.
const detector = () => require('./security/detector.service');

const { normalizeKenyanPhone } = require('../utils/phone');
const { hashPassword, verifyPassword, needsRehash, burnPasswordCheck } = require('../utils/password');

const TERMS_VERSION = '2026-09';

/** Which roles may sign in to which app. */
function canUseApp(app, roles) {
  // The dashboard is for staff: ADMIN, SUPER_ADMIN and any custom staff role.
  if (app === 'ADMIN') return isStaff(roles);
  return roles.includes(app);
}

/** The user as the apps see it. Never includes hashes or security counters. */
function publicUser(user, roles) {
  return {
    id: user.id,
    fullName: user.full_name,
    email: user.email,
    phone: user.phone_e164,
    emailVerified: Boolean(user.email_verified_at),
    phoneVerified: Boolean(user.phone_verified_at),
    status: user.status,
    roles,
    createdAt: user.created_at,
  };
}

function isUniqueViolation(err, constraint) {
  return err && err.code === '23505' && err.constraint === constraint;
}

// -----------------------------------------------------------------------------
// Registration
// -----------------------------------------------------------------------------

async function assertValidLocation(q, countyId, subCountyId) {
  if (!(await locations.countyExists(q, countyId))) throw new AppError('INVALID_LOCATION');
  if (
    subCountyId !== undefined &&
    subCountyId !== null &&
    !(await locations.subCountyInCounty(q, subCountyId, countyId))
  ) {
    throw new AppError('INVALID_LOCATION', 'The selected sub-county is not in the selected county.');
  }
}

async function registerCustomer(input, ctx) {
  const passwordHash = await hashPassword(input.password); // slow on purpose: do it before opening a transaction

  let result;
  try {
    result = await db.withTransaction(async (c) => {
      await assertValidLocation(c, input.countyId, input.subCountyId);
      if (await users.findByEmail(c, input.email)) throw new AppError('EMAIL_TAKEN');
      if (await users.findByPhone(c, input.phone)) throw new AppError('PHONE_TAKEN');

      const user = await users.create(c, {
        fullName: input.fullName,
        email: input.email,
        phone: input.phone,
        passwordHash,
      });
      await c.query('INSERT INTO customers (user_id, county_id, sub_county_id) VALUES ($1, $2, $3)', [
        user.id,
        input.countyId,
        input.subCountyId ?? null,
      ]);
      await users.addRole(c, user.id, 'CUSTOMER');

      const consents = [
        { type: 'TERMS', version: TERMS_VERSION },
        { type: 'PRIVACY', version: TERMS_VERSION },
      ];
      if (input.locationConsent) consents.push({ type: 'LOCATION', version: TERMS_VERSION });
      if (input.marketingConsent) consents.push({ type: 'MARKETING', version: TERMS_VERSION });
      await users.addConsents(c, user.id, consents, ctx.ip);
      c.afterCommit(() => detector().evaluate({ trigger: 'REGISTERED', ip: ctx.ip }));

      const emailCode = await verification.issue(c, user, 'EMAIL_VERIFY');
      const issued = await tokens.issueTokens(c, { userId: user.id, app: 'CUSTOMER', ctx, deviceId: input.deviceId });
      return { user, emailCode, tokens: issued.tokens };
    });
  } catch (err) {
    // Two sign-ups racing for the same email/phone: the unique index decides.
    if (isUniqueViolation(err, 'users_email_key')) throw new AppError('EMAIL_TAKEN');
    if (isUniqueViolation(err, 'users_phone_key')) throw new AppError('PHONE_TAKEN');
    throw err;
  }

  const emailSent = await verification.deliver(result.user, 'EMAIL_VERIFY', result.emailCode);
  return { user: publicUser(result.user, ['CUSTOMER']), tokens: result.tokens, verification: { emailSent } };
}

// -----------------------------------------------------------------------------
// Sign-in
// -----------------------------------------------------------------------------

function parseIdentifier(identifier) {
  const trimmed = identifier.trim();
  if (trimmed.includes('@')) return { kind: 'email', value: trimmed.toLowerCase() };
  const phone = normalizeKenyanPhone(trimmed);
  return phone ? { kind: 'phone', value: phone } : { kind: 'unknown', value: trimmed.toLowerCase() };
}

async function login({ identifier, password, app, deviceId }, ctx) {
  const id = parseIdentifier(identifier);
  const identifierHash = sha256(id.value);
  const attempt = { identifierHash, ip: ctx.ip, app };

  let user = null;
  if (id.kind === 'email') user = await users.findByEmail(db, id.value);
  else if (id.kind === 'phone') user = await users.findByPhone(db, id.value);

  if (!user || user.status === 'DEACTIVATED') {
    await burnPasswordCheck(password);
    await loginAttempts.record(db, { ...attempt, success: false, reason: 'UNKNOWN_ACCOUNT' });
    await detector().evaluate({ trigger: 'LOGIN_FAILED', ip: ctx.ip });
    throw new AppError('INVALID_CREDENTIALS');
  }

  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    await loginAttempts.record(db, { ...attempt, userId: user.id, success: false, reason: 'LOCKED' });
    const minutes = Math.ceil((new Date(user.locked_until) - Date.now()) / 60_000);
    throw new AppError('ACCOUNT_LOCKED', `Too many failed sign-in attempts. Try again in ${minutes} minute(s).`);
  }

  if (!(await verifyPassword(user.password_hash, password))) {
    const maxFailures = await settings.get('security.login_max_failures');
    const lockMinutes = await settings.get('security.lockout_minutes');
    const { locked_until: lockedUntil } = await users.recordLoginFailure(db, user.id, maxFailures, lockMinutes);
    await loginAttempts.record(db, { ...attempt, userId: user.id, success: false, reason: 'WRONG_PASSWORD' });
    await detector().evaluate({ trigger: 'LOGIN_FAILED', ip: ctx.ip });

    if (lockedUntil && new Date(lockedUntil) > new Date()) {
      await securityEvents.record({
        type: 'ACCOUNT_LOCKOUT',
        severity: 'MEDIUM',
        classification: 'SUSPICIOUS',
        ctx,
        userId: user.id,
        description: `Account locked for ${lockMinutes} minutes after ${maxFailures} consecutive failed sign-ins.`,
        actionTaken: 'TEMPORARY_ACCOUNT_LOCK',
      });
      throw new AppError('ACCOUNT_LOCKED', `Too many failed sign-in attempts. Try again in ${lockMinutes} minute(s).`);
    }
    throw new AppError('INVALID_CREDENTIALS');
  }

  if (user.status === 'SUSPENDED' || user.status === 'LOCKED') {
    await loginAttempts.record(db, { ...attempt, userId: user.id, success: false, reason: user.status });
    throw new AppError('ACCOUNT_SUSPENDED');
  }

  const roles = await users.getRoles(db, user.id);
  if (!canUseApp(app, roles)) {
    await loginAttempts.record(db, { ...attempt, userId: user.id, success: false, reason: 'APP_NOT_ALLOWED' });
    if (app === 'ADMIN') {
      await securityEvents.record({
        type: 'ADMIN_ACCESS_DENIED',
        severity: 'MEDIUM',
        classification: 'SUSPICIOUS',
        ctx,
        userId: user.id,
        description: 'A non-admin account tried to sign in to the admin dashboard.',
      });
    }
    throw new AppError('APP_ACCESS_DENIED');
  }

  const issued = await db.withTransaction(async (c) => {
    await users.recordLoginSuccess(c, user.id);
    await loginAttempts.record(c, { ...attempt, userId: user.id, success: true });
    if (app === 'ADMIN') {
      await audit.record(c, {
        actor: { id: user.id, name: user.full_name, role: staffLabel(roles) },
        action: 'ADMIN_SIGNED_IN',
        targetType: 'USER',
        targetId: user.id,
        targetLabel: user.email,
        ctx,
      });
    }
    return tokens.issueTokens(c, { userId: user.id, app, ctx, deviceId });
  });

  if (app === 'ADMIN') await detector().evaluate({ trigger: 'ADMIN_SIGNED_IN', ip: ctx.ip, userId: user.id });

  // Upgrade the stored hash if the hashing parameters have been strengthened since.
  if (needsRehash(user.password_hash)) {
    hashPassword(password)
      .then((h) => users.updatePasswordHash(db, user.id, h, { changed: false }))
      .catch((err) => logger.warn({ err }, 'Password rehash failed'));
  }

  return { user: publicUser(user, roles), tokens: issued.tokens };
}

// -----------------------------------------------------------------------------
// Tokens and sessions
// -----------------------------------------------------------------------------

async function refresh(refreshToken, ctx) {
  const outcome = await db.withTransaction(async (c) => {
    const session = await sessions.findByTokenHashForUpdate(c, sha256(refreshToken));
    if (!session) return { error: 'REFRESH_TOKEN_INVALID' };

    if (session.revoked_at) {
      if (session.revoked_reason === 'ROTATED') {
        // An old token came back: it was probably stolen. End every session in its chain.
        const revoked = await sessions.revokeFamily(c, session.family_id, 'REUSE_DETECTED');
        return { error: 'REFRESH_TOKEN_REUSED', session, revoked };
      }
      return { error: 'SESSION_REVOKED' };
    }
    if (new Date(session.expires_at) <= new Date()) {
      await sessions.revoke(c, session.id, 'EXPIRED');
      return { error: 'REFRESH_TOKEN_INVALID' };
    }

    const user = await users.findById(c, session.user_id);
    const roles = user ? await users.getRoles(c, user.id) : [];
    if (!user || user.status !== 'ACTIVE' || !canUseApp(session.app, roles)) {
      await sessions.revoke(c, session.id, 'ACCOUNT_NOT_ACTIVE');
      return { error: user && user.status === 'SUSPENDED' ? 'ACCOUNT_SUSPENDED' : 'SESSION_REVOKED' };
    }

    const issued = await tokens.issueTokens(c, {
      userId: user.id,
      app: session.app,
      ctx,
      familyId: session.family_id,
    });
    await sessions.revoke(c, session.id, 'ROTATED', issued.session.id);
    return { tokens: issued.tokens };
  });

  if (outcome.error === 'REFRESH_TOKEN_REUSED') {
    await securityEvents.record({
      type: 'REFRESH_TOKEN_REUSE',
      severity: 'HIGH',
      classification: 'POTENTIAL_THREAT',
      ctx,
      userId: outcome.session.user_id,
      description: 'A refresh token was presented after it had already been rotated. Possible token theft.',
      metadata: { sessionsRevoked: outcome.revoked },
      actionTaken: 'REVOKED_SESSION_FAMILY',
    });
  }
  if (outcome.error) throw new AppError(outcome.error);
  return { tokens: outcome.tokens };
}

async function logout(auth) {
  await sessions.revoke(db, auth.sessionId, 'SIGNED_OUT');
}

async function logoutAll(auth) {
  const count = await sessions.revokeAllForUser(db, auth.userId, 'SIGNED_OUT_EVERYWHERE');
  return { sessionsEnded: count };
}

async function listSessions(auth) {
  const rows = await sessions.listActive(db, auth.userId);
  return rows.map((s) => ({
    id: s.id,
    app: s.app,
    ip: s.ip,
    userAgent: s.user_agent,
    createdAt: s.created_at,
    lastUsedAt: s.last_used_at,
    expiresAt: s.expires_at,
    current: s.id === auth.sessionId,
  }));
}

async function revokeSession(auth, sessionId) {
  const count = await sessions.revokeOwned(db, auth.userId, sessionId, 'REVOKED_BY_USER');
  if (!count) throw new AppError('NOT_FOUND', 'Session not found.');
}

async function me(auth) {
  const user = await users.findById(db, auth.userId);
  if (!user) throw new AppError('SESSION_REVOKED');
  const [roles, suspensions] = await Promise.all([users.getRoles(db, user.id), users.activeSuspensions(db, user.id)]);
  const result = {
    ...publicUser(user, roles),
    app: auth.app,
    suspensions: suspensions.map((s) => ({
      subject: s.subject_type,
      reason: s.reason,
      since: s.starts_at,
      until: s.expires_at,
    })),
  };
  if (auth.app === 'ADMIN') result.permissions = await users.getPermissions(db, user.id);
  return result;
}

// -----------------------------------------------------------------------------
// Email / phone verification
// -----------------------------------------------------------------------------

const VERIFY = {
  EMAIL_VERIFY: { flag: 'email_verified_at', mark: users.markEmailVerified },
  PHONE_VERIFY: { flag: 'phone_verified_at', mark: users.markPhoneVerified },
};

async function sendVerificationCode(auth, purpose) {
  const { user, issued } = await db.withTransaction(async (c) => {
    const u = await users.findById(c, auth.userId);
    if (u[VERIFY[purpose].flag]) throw new AppError('ALREADY_VERIFIED');
    if (purpose === 'PHONE_VERIFY' && !u.phone_e164)
      throw new AppError('PHONE_REQUIRED', 'Add your phone number first.');
    return { user: u, issued: await verification.issue(c, u, purpose) };
  });
  const sent = await verification.deliver(user, purpose, issued);
  return { sent, expiresInMinutes: issued.ttlMinutes };
}

async function confirmVerificationCode(auth, purpose, code) {
  const result = await db.withTransaction(async (c) => {
    const u = await users.findById(c, auth.userId);
    if (u[VERIFY[purpose].flag]) return { error: 'ALREADY_VERIFIED' };
    const check = await verification.check(c, u.id, purpose, code);
    if (!check.ok) return { error: check.error };
    await VERIFY[purpose].mark(c, u.id);
    return { ok: true };
  });
  if (result.error) throw new AppError(result.error);
}

// -----------------------------------------------------------------------------
// Passwords
// -----------------------------------------------------------------------------

/** Always answers the same way whether or not the account exists (no account enumeration). */
async function forgotPassword(emailAddress, ctx) {
  const user = await users.findByEmail(db, emailAddress);
  if (!user || user.status === 'DEACTIVATED') return;

  let issued;
  try {
    issued = await db.withTransaction((c) => verification.issue(c, user, 'PASSWORD_RESET'));
  } catch (err) {
    if (!(err instanceof AppError) || err.errorCode !== 'TOO_MANY_CODES') throw err;
    await securityEvents.record({
      type: 'REPEATED_PASSWORD_RESET',
      severity: 'LOW',
      classification: 'SUSPICIOUS',
      ctx,
      userId: user.id,
      description: 'Password reset requested repeatedly for the same account; extra requests were ignored.',
      actionTaken: 'THROTTLED',
    });
    return;
  }
  await verification.deliver(user, 'PASSWORD_RESET', issued);
}

async function resetPassword({ email: emailAddress, code, newPassword }, ctx) {
  const user = await users.findByEmail(db, emailAddress);
  if (!user) throw new AppError('CODE_INVALID');
  const newHash = await hashPassword(newPassword);

  const result = await db.withTransaction(async (c) => {
    const check = await verification.check(c, user.id, 'PASSWORD_RESET', code);
    if (!check.ok) return { error: check.error };
    await users.updatePasswordHash(c, user.id, newHash);
    await users.markEmailVerified(c, user.id); // the code proved they control the inbox
    const ended = await sessions.revokeAllForUser(c, user.id, 'PASSWORD_RESET');
    return { ok: true, ended };
  });
  if (result.error) throw new AppError(result.error);

  await securityEvents.record({
    type: 'PASSWORD_RESET_COMPLETED',
    severity: 'INFO',
    ctx,
    userId: user.id,
    description: 'Password was reset with an emailed code; all sessions were signed out.',
    metadata: { sessionsEnded: result.ended },
  });
}

async function changePassword(auth, { currentPassword, newPassword }, ctx) {
  const user = await users.findById(db, auth.userId);
  if (!(await verifyPassword(user.password_hash, currentPassword))) {
    throw new AppError('INVALID_CREDENTIALS', 'Your current password is incorrect.');
  }
  if (currentPassword === newPassword) throw new AppError('PASSWORD_REUSED');
  const newHash = await hashPassword(newPassword);

  await db.withTransaction(async (c) => {
    await users.updatePasswordHash(c, user.id, newHash);
    // Stay signed in here; sign out everywhere else.
    await sessions.revokeAllForUser(c, user.id, 'PASSWORD_CHANGED', { exceptSessionId: auth.sessionId });
  });
  await securityEvents.record({
    type: 'PASSWORD_CHANGED',
    severity: 'INFO',
    ctx,
    userId: user.id,
    description: 'Password changed by the account holder; other sessions were signed out.',
  });
}

/**
 * Re-authentication (password re-check) for sensitive actions such as money
 * corrections. Valid for `finance.reauth_minutes` across this sign-in (the
 * session family, so a token refresh keeps it). Wrong passwords count towards
 * the normal account lockout.
 */
async function reauthenticate(auth, password, ctx) {
  const user = await users.findById(db, auth.userId);
  if (!user || !user.password_hash)
    throw new AppError('INVALID_CREDENTIALS', 'This account cannot confirm with a password.');
  if (user.locked_until && new Date(user.locked_until) > new Date()) throw new AppError('ACCOUNT_LOCKED');
  if (!(await verifyPassword(user.password_hash, password))) {
    const maxFailures = await settings.get('security.login_max_failures');
    const lockMinutes = await settings.get('security.lockout_minutes');
    await users.recordLoginFailure(db, user.id, maxFailures, lockMinutes);
    await securityEvents.record({
      type: 'REAUTH_FAILED',
      severity: 'LOW',
      classification: 'SUSPICIOUS',
      ctx,
      userId: user.id,
      description: 'A wrong password was entered to confirm a sensitive action.',
    });
    throw new AppError('INVALID_CREDENTIALS', 'Incorrect password.');
  }
  await users.recordLoginSuccess(db, user.id);
  await db.query('UPDATE user_sessions SET reauthenticated_at = now() WHERE id = $1', [auth.sessionId]);
  const minutes = await settings.get('finance.reauth_minutes');
  return { confirmedUntil: new Date(Date.now() + minutes * 60_000).toISOString() };
}

/** When this sign-in last confirmed the password (null = never). */
async function lastReauthentication(sessionId) {
  const { rows } = await db.query(
    `SELECT max(s.reauthenticated_at) AS at FROM user_sessions s
      WHERE s.family_id = (SELECT family_id FROM user_sessions WHERE id = $1)`,
    [sessionId],
  );
  return rows[0] ? rows[0].at : null;
}

module.exports = {
  reauthenticate,
  lastReauthentication,
  canUseApp,
  publicUser,
  registerCustomer,
  login,
  refresh,
  logout,
  logoutAll,
  listSessions,
  revokeSession,
  me,
  sendVerificationCode,
  confirmVerificationCode,
  forgotPassword,
  resetPassword,
  changePassword,
};
