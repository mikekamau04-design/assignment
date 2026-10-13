'use strict';

/**
 * Sign in with Google (customer app only).
 *
 * The app gets an ID token from Google and sends it here. We verify it ourselves
 * (no extra library): RS256 signature against Google's published keys, issuer,
 * audience (one of our OAuth client IDs, GOOGLE_CLIENT_IDS), expiry, and a verified
 * email. Then:
 *   - the Google account is already linked  -> sign in
 *   - a customer account has the same email -> link it, then sign in (Google has
 *     verified the person owns that email)
 *   - the email belongs to a seller/rider/admin account without the customer role
 *     -> refused: those accounts sign in with their password
 *   - otherwise -> a new customer account (no password, no phone yet; the app asks
 *     for the phone before the first checkout). Needs the Terms accepted.
 * Same protections as password sign-in: suspended accounts refused, attempts recorded.
 */

const crypto = require('node:crypto');
const db = require('../config/database');
const config = require('../config');
const users = require('../models/user.model');
const loginAttempts = require('../models/loginAttempt.model');
const tokens = require('./token.service');
const AppError = require('../utils/AppError');
const { sha256 } = require('../utils/crypto');

const ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);
const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const TERMS_VERSION = '2026-09';

// ---- Google's signing keys (cached as long as Google says) ---------------------------
let keyCache = { keys: new Map(), expiresAt: 0 };
let fetchKeys = async () => {
  const res = await fetch(JWKS_URL, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Google keys: HTTP ${res.status}`);
  const maxAge = Number((/max-age=(\d+)/.exec(res.headers.get('cache-control') || '') || [])[1] || 3600);
  return { jwks: await res.json(), maxAgeSeconds: maxAge };
};

async function keyFor(kid) {
  if (Date.now() >= keyCache.expiresAt || !keyCache.keys.has(kid)) {
    const { jwks, maxAgeSeconds } = await fetchKeys();
    const keys = new Map();
    for (const jwk of jwks.keys || []) keys.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
    keyCache = { keys, expiresAt: Date.now() + Math.min(maxAgeSeconds, 86_400) * 1000 };
  }
  return keyCache.keys.get(kid) || null;
}

const b64json = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

/** Returns the verified claims of a Google ID token, or throws GOOGLE_TOKEN_INVALID. */
async function verifyIdToken(idToken) {
  const audiences = config.google.clientIds;
  if (!audiences.length) throw new AppError('GOOGLE_SIGNIN_DISABLED');
  const invalid = (why) => new AppError('GOOGLE_TOKEN_INVALID', undefined, { details: { reason: why } });

  const parts = String(idToken).split('.');
  if (parts.length !== 3) throw invalid('format');
  let header;
  let claims;
  try {
    header = b64json(parts[0]);
    claims = b64json(parts[1]);
  } catch {
    throw invalid('format');
  }
  if (header.alg !== 'RS256' || !header.kid) throw invalid('algorithm');
  const key = await keyFor(header.kid);
  if (!key) throw invalid('unknown key');
  const signed = crypto.verify(
    'RSA-SHA256',
    Buffer.from(`${parts[0]}.${parts[1]}`),
    key,
    Buffer.from(parts[2], 'base64url'),
  );
  if (!signed) throw invalid('signature');

  const now = Math.floor(Date.now() / 1000);
  if (!ISSUERS.has(claims.iss)) throw invalid('issuer');
  if (!audiences.includes(claims.aud)) throw invalid('audience');
  if (typeof claims.exp !== 'number' || claims.exp < now - 60) throw invalid('expired');
  if (typeof claims.iat === 'number' && claims.iat > now + 300) throw invalid('issued in the future');
  if (!claims.sub || !claims.email) throw invalid('missing account');
  if (claims.email_verified !== true && claims.email_verified !== 'true') throw invalid('email not verified');
  return {
    sub: String(claims.sub),
    email: String(claims.email).toLowerCase(),
    name: claims.name ? String(claims.name) : null,
  };
}

function displayName(google) {
  const fromGoogle = (google.name || '').trim().replace(/\s+/g, ' ');
  if (fromGoogle.length >= 2) return fromGoogle.slice(0, 120);
  return google.email.split('@')[0].slice(0, 120).padEnd(2, '.');
}

async function signIn({ idToken, acceptTerms, deviceId }, ctx) {
  const google = await verifyIdToken(idToken);
  const attempt = { identifierHash: sha256(google.email), ip: ctx.ip, app: 'CUSTOMER' };

  const outcome = await db.withTransaction(async (c) => {
    const { rows: linked } = await c.query('SELECT id FROM users WHERE google_sub = $1 AND deleted_at IS NULL', [
      google.sub,
    ]);
    let user = linked[0] ? await users.findById(c, linked[0].id) : await users.findByEmail(c, google.email);
    let created = false;

    if (user) {
      const roles = await users.getRoles(c, user.id);
      if (user.status === 'DEACTIVATED') throw new AppError('INVALID_CREDENTIALS');
      if (user.status === 'SUSPENDED' || user.status === 'LOCKED') {
        await loginAttempts.record(c, { ...attempt, userId: user.id, success: false, reason: user.status });
        return { refused: 'ACCOUNT_SUSPENDED' };
      }
      if (!roles.includes('CUSTOMER')) {
        // A seller, rider or admin email: those accounts keep password sign-in only.
        await loginAttempts.record(c, { ...attempt, userId: user.id, success: false, reason: 'GOOGLE_NOT_FOR_ROLE' });
        return { refused: 'GOOGLE_NOT_ALLOWED' };
      }
      if (!linked[0]) {
        await c.query(
          'UPDATE users SET google_sub = $2, email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1',
          [user.id, google.sub],
        );
      }
    } else {
      if (acceptTerms !== true) return { refused: 'TERMS_REQUIRED' };
      const { rows } = await c.query(
        `INSERT INTO users (full_name, email, phone_e164, password_hash, google_sub, email_verified_at)
         VALUES ($1, $2, NULL, NULL, $3, now()) RETURNING id`,
        [displayName(google), google.email, google.sub],
      );
      user = await users.findById(c, rows[0].id);
      await c.query('INSERT INTO customers (user_id) VALUES ($1)', [user.id]);
      await users.addRole(c, user.id, 'CUSTOMER');
      await users.addConsents(
        c,
        user.id,
        [
          { type: 'TERMS', version: TERMS_VERSION },
          { type: 'PRIVACY', version: TERMS_VERSION },
        ],
        ctx.ip,
      );
      created = true;
    }

    await users.recordLoginSuccess(c, user.id);
    await loginAttempts.record(c, { ...attempt, userId: user.id, success: true });
    const issued = await tokens.issueTokens(c, { userId: user.id, app: 'CUSTOMER', ctx, deviceId });
    const fresh = await users.findById(c, user.id);
    return { user: fresh, roles: await users.getRoles(c, user.id), tokens: issued.tokens, created };
  });

  if (outcome.refused) throw new AppError(outcome.refused);
  if (outcome.created) {
    require('./security/detector.service').evaluate({ trigger: 'REGISTERED', ip: ctx.ip });
  }
  const { publicUser } = require('./auth.service');
  return {
    user: publicUser(outcome.user, outcome.roles),
    tokens: outcome.tokens,
    created: outcome.created,
    phoneRequired: !outcome.user.phone_e164,
  };
}

/** Tests replace Google's key server. */
function _setKeySource(fn) {
  fetchKeys = fn;
  keyCache = { keys: new Map(), expiresAt: 0 };
}

module.exports = { signIn, verifyIdToken, _setKeySource };
