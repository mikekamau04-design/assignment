'use strict';

const crypto = require('node:crypto');
const config = require('../config');

/** SHA-256 hex digest. Used for refresh tokens and other high-entropy secrets. */
function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * Keyed HMAC-SHA256 hex digest. Used for low-entropy secrets (6-digit codes):
 * without the key, a leaked hash cannot be brute-forced offline.
 */
function hmacSha256(value, key = config.auth.otpSecret) {
  return crypto.createHmac('sha256', key).update(value).digest('hex');
}

/** Constant-time comparison of two hex strings. */
function safeEqualHex(a, b) {
  const ba = Buffer.from(String(a), 'hex');
  const bb = Buffer.from(String(b), 'hex');
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

/** URL-safe random token with `bytes` of entropy (default 256 bits). */
function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** Uniformly random numeric code, e.g. "042917". */
function numericCode(digits = 6) {
  return String(crypto.randomInt(0, 10 ** digits)).padStart(digits, '0');
}

// -----------------------------------------------------------------------------
// Field encryption (National ID numbers): AES-256-GCM.
// Layout: [version:1][iv:12][authTag:16][ciphertext]
// -----------------------------------------------------------------------------
const ENCRYPTION_VERSION = 1;

function encryptField(plaintext, key = config.encryptionKey) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from([ENCRYPTION_VERSION]), iv, cipher.getAuthTag(), ciphertext]);
}

function decryptField(payload, key = config.encryptionKey) {
  const buf = Buffer.from(payload);
  if (buf[0] !== ENCRYPTION_VERSION) throw new Error('Unsupported encrypted field version');
  const iv = buf.subarray(1, 13);
  const tag = buf.subarray(13, 29);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(buf.subarray(29)), decipher.final()]).toString('utf8');
}

/**
 * Deterministic keyed hash for uniqueness checks on encrypted values
 * (e.g. "is this National ID already registered?") without decrypting anything.
 */
function blindIndex(purpose, value, key = config.encryptionKey) {
  return crypto.createHmac('sha256', key).update(`${purpose}:${value}`).digest('hex');
}

module.exports = { sha256, hmacSha256, safeEqualHex, randomToken, numericCode, encryptField, decryptField, blindIndex };
