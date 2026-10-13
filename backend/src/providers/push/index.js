'use strict';

/**
 * Push notification provider (Section 33).
 *   fcm     Firebase Cloud Messaging (Android, and iOS through APNs), HTTP v1 API.
 *           Authenticates with a Firebase service account (JSON file, never in git).
 *   memory  automated tests: messages are kept in `outbox`
 *   log     development: printed in the API log
 *   none    pushes are switched off (notifications still appear in the in-app inbox)
 *
 * send({ token, title, body, data, urgent?, expiresAt? }) -> { ok: true } | { ok: false, invalidToken?: true, error }
 * An invalid token (app uninstalled, token rotated) is reported so it can be deleted.
 *
 * Android channels (created by the apps, in africart_core):
 *   africart_urgent    delivery requests, new orders: sound and heads-up
 *   africart_general   everything else
 * expiresAt: Firebase drops the message if the phone cannot be reached before then.
 */

const CHANNEL_URGENT = 'africart_urgent';
const CHANNEL_GENERAL = 'africart_general';

/** The FCM HTTP v1 message (exported for tests). */
function fcmMessage({ token, title, body, data, urgent = false, expiresAt = null }) {
  const ttlSeconds = expiresAt ? Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000)) : null;
  return {
    token,
    notification: { title, body },
    // FCM data values must be strings.
    data: Object.fromEntries(
      Object.entries(data || {}).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]),
    ),
    android: {
      priority: 'HIGH',
      ...(ttlSeconds !== null ? { ttl: `${ttlSeconds}s` } : {}),
      notification: { channel_id: urgent ? CHANNEL_URGENT : CHANNEL_GENERAL },
    },
    apns: {
      headers: {
        'apns-priority': '10',
        ...(expiresAt ? { 'apns-expiration': String(Math.floor(new Date(expiresAt).getTime() / 1000)) } : {}),
      },
      payload: { aps: { sound: 'default', ...(urgent ? { 'interruption-level': 'time-sensitive' } : {}) } },
    },
  };
}

const crypto = require('node:crypto');
const fs = require('node:fs');
const config = require('../../config');
const logger = require('../../utils/logger');

const outbox = [];

// ---- Firebase Cloud Messaging (HTTP v1) --------------------------------------------------
let account = null;
let cachedToken = null;

function serviceAccount() {
  if (!account) {
    if (!config.push.serviceAccountPath) throw new Error('FIREBASE_SERVICE_ACCOUNT_PATH is not set');
    account = JSON.parse(fs.readFileSync(config.push.serviceAccountPath, 'utf8'));
    if (!account.client_email || !account.private_key || !account.project_id) {
      throw new Error('The Firebase service-account file is missing client_email, private_key or project_id');
    }
  }
  return account;
}

const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

/** OAuth 2 access token from a signed service-account JWT, cached until shortly before expiry. */
async function accessToken() {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value;
  const sa = serviceAccount();
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  })}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key).toString('base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature}`,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(`Firebase authentication failed (HTTP ${res.status})`);
  cachedToken = { value: data.access_token, expiresAt: Date.now() + (Number(data.expires_in || 3600) - 120) * 1000 };
  return cachedToken.value;
}

async function sendFcm(message) {
  const sa = serviceAccount();
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: fcmMessage(message) }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.ok) return { ok: true };
  const err = await res.json().catch(() => ({}));
  const status = err.error && err.error.status;
  const codes = JSON.stringify(err.error && err.error.details);
  const invalidToken =
    res.status === 404 || status === 'NOT_FOUND' || /UNREGISTERED|INVALID_ARGUMENT/.test(`${status} ${codes}`);
  return { ok: false, invalidToken, error: `FCM ${res.status} ${status || ''}`.trim() };
}

// ---- Selection --------------------------------------------------------------------------------
async function send(message) {
  switch (config.push.provider) {
    case 'fcm':
      return sendFcm(message);
    case 'memory':
      outbox.push({ ...message, sentAt: new Date() });
      // Tests use the token "invalid-…" to simulate an uninstalled app.
      return String(message.token).startsWith('invalid-')
        ? { ok: false, invalidToken: true, error: 'UNREGISTERED' }
        : { ok: true };
    case 'log':
      logger.info(
        { to: `${String(message.token).slice(0, 10)}…`, title: message.title },
        'PUSH (development: not sent)',
      );
      return { ok: true };
    default:
      return { ok: false, error: 'Push notifications are switched off' };
  }
}

const enabled = () => config.push.provider !== 'none';

module.exports = { send, enabled, outbox, fcmMessage, CHANNEL_URGENT, CHANNEL_GENERAL };
