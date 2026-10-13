'use strict';

/**
 * One-time codes for email verification, phone verification and password reset.
 * Codes are 6 digits, stored only as keyed hashes, expire, allow a limited number
 * of attempts, and cannot be requested too often.
 */

const codes = require('../models/verificationCode.model');
const settings = require('./settings.service');
const email = require('../providers/email');
const sms = require('../providers/sms');
const messages = require('./messages');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const { hmacSha256, safeEqualHex, numericCode } = require('../utils/crypto');

const CHANNEL_FOR = { EMAIL_VERIFY: 'EMAIL', PASSWORD_RESET: 'EMAIL', PHONE_VERIFY: 'SMS' };
const MIN_SECONDS_BETWEEN_CODES = 60;
const MAX_CODES_PER_HOUR = 5;

function hashCode(userId, purpose, code) {
  return hmacSha256(`${purpose}:${userId}:${code}`);
}

/**
 * Creates a new code inside the caller's transaction and returns it in plain
 * text so it can be delivered AFTER the transaction commits.
 */
async function issue(q, user, purpose) {
  const stats = await codes.recentIssueStats(q, user.id, purpose);
  if (stats.seconds_since_last !== null && stats.seconds_since_last < MIN_SECONDS_BETWEEN_CODES) {
    throw new AppError(
      'TOO_MANY_CODES',
      `Please wait ${MIN_SECONDS_BETWEEN_CODES - stats.seconds_since_last} seconds before requesting another code.`,
    );
  }
  if (stats.last_hour >= MAX_CODES_PER_HOUR) {
    throw new AppError('TOO_MANY_CODES', 'Too many codes requested. Please try again in an hour.');
  }

  const ttlMinutes = await settings.get('auth.otp_ttl_minutes', q);
  const maxAttempts = await settings.get('auth.otp_max_attempts', q);
  const code = numericCode(6);
  await codes.create(q, {
    userId: user.id,
    channel: CHANNEL_FOR[purpose],
    purpose,
    codeHash: hashCode(user.id, purpose, code),
    maxAttempts,
    ttlMinutes,
  });
  return { code, ttlMinutes };
}

/**
 * Checks a code inside the caller's transaction. Returns an error code instead of
 * throwing, so the caller can COMMIT the attempt counter before reporting failure.
 * @returns {Promise<{ok: true} | {ok: false, error: string}>}
 */
async function check(q, userId, purpose, submitted) {
  const row = await codes.findOpenForUpdate(q, userId, purpose);
  if (!row) return { ok: false, error: 'CODE_INVALID' };
  if (row.expired) return { ok: false, error: 'CODE_EXPIRED' };
  if (row.attempts >= row.max_attempts) return { ok: false, error: 'CODE_ATTEMPTS_EXCEEDED' };

  if (!safeEqualHex(row.code_hash, hashCode(userId, purpose, submitted))) {
    const { attempts, max_attempts: max } = await codes.incrementAttempts(q, row.id);
    return { ok: false, error: attempts >= max ? 'CODE_ATTEMPTS_EXCEEDED' : 'CODE_INVALID' };
  }
  await codes.consume(q, row.id);
  return { ok: true };
}

/**
 * Sends the code. Delivery failures are logged, not thrown: the account change
 * has already committed and the user can ask for a new code.
 */
async function deliver(user, purpose, { code, ttlMinutes }) {
  try {
    if (CHANNEL_FOR[purpose] === 'SMS') {
      await sms.send({ to: user.phone_e164, message: messages.codeSms({ code, ttlMinutes }) });
    } else {
      const msg = messages.codeEmail({ fullName: user.full_name, code, purpose, ttlMinutes });
      await email.send({ to: user.email, ...msg });
    }
    return true;
  } catch (err) {
    logger.error({ err, userId: user.id, purpose }, 'Failed to deliver verification code');
    return false;
  }
}

module.exports = { issue, check, deliver };
