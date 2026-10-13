'use strict';

/**
 * Access tokens (short-lived JWT) and refresh tokens (random, stored hashed,
 * rotated on every use). Each refresh creates a new session row in the same
 * "family"; presenting an already-rotated token revokes the whole family.
 */

const { randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const config = require('../config');
const sessions = require('../models/session.model');
const { sha256, randomToken } = require('../utils/crypto');

const AUDIENCE = 'africart-apps';

function signAccessToken({ userId, sessionId, app }) {
  const token = jwt.sign({ app, sid: sessionId }, config.auth.accessSecret, {
    algorithm: 'HS256',
    subject: userId,
    issuer: config.auth.issuer,
    audience: AUDIENCE,
    expiresIn: config.auth.accessTtlSeconds,
  });
  return { token, expiresAt: new Date(Date.now() + config.auth.accessTtlSeconds * 1000) };
}

/** Throws jsonwebtoken's TokenExpiredError / JsonWebTokenError on failure. */
function verifyAccessToken(token) {
  return jwt.verify(token, config.auth.accessSecret, {
    algorithms: ['HS256'],
    issuer: config.auth.issuer,
    audience: AUDIENCE,
  });
}

/** Creates a session and returns the token pair for it. */
async function issueTokens(q, { userId, app, ctx = {}, deviceId = null, familyId = randomUUID() }) {
  const refreshToken = randomToken(32);
  const refreshExpiresAt = new Date(Date.now() + config.auth.refreshTtlDays * 24 * 60 * 60 * 1000);
  const session = await sessions.create(q, {
    userId,
    familyId,
    tokenHash: sha256(refreshToken),
    app,
    ip: ctx.ip || null,
    userAgent: ctx.userAgent || null,
    deviceId,
    expiresAt: refreshExpiresAt,
  });
  const access = signAccessToken({ userId, sessionId: session.id, app });
  return {
    session,
    tokens: {
      tokenType: 'Bearer',
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt.toISOString(),
      refreshToken,
      refreshTokenExpiresAt: refreshExpiresAt.toISOString(),
    },
  };
}

module.exports = { signAccessToken, verifyAccessToken, issueTokens };
