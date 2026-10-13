'use strict';

const { annotate } = require('../docs/annotate');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const config = require('../config');
const AppError = require('../utils/AppError');
const securityEvents = require('../services/securityEvent.service');
const ipRules = require('../services/security/ipRules.service');
const { requestContext } = require('../utils/requestContext');

/**
 * Rate limits (Section 55.4).
 *
 * - With REDIS_URL the counters are shared by every API server; otherwise they
 *   are kept in this process's memory.
 * - Allow-listed addresses (Security Center) are not limited.
 * - Going over a limit is recorded as a RATE_LIMIT_EXCEEDED security event, once
 *   per address and limit per window (not once per refused request). Repeated
 *   breaches lead the detector to block the address for a short time.
 *
 * Limits are generous because many Kenyan mobile users share one public IP
 * (carrier NAT); per-account lockouts and code-attempt limits do the fine-grained work.
 */

let redisClient = null;
function store(prefix) {
  if (!config.realtime.redisUrl) return undefined; // in-memory
  const { RedisStore } = require('rate-limit-redis');
  if (!redisClient) {
    const { createClient } = require('redis');
    redisClient = createClient({ url: config.realtime.redisUrl });
    redisClient.connect().catch(() => {});
  }
  return new RedisStore({ prefix: `rl:${prefix}:`, sendCommand: (...args) => redisClient.sendCommand(args) });
}

const reported = new Map(); // `${limit}:${ip}` -> time reported
function reportOnce(req, name, windowMs) {
  const key = `${name}:${req.ip}`;
  const last = reported.get(key);
  if (last && Date.now() - last < windowMs) return;
  reported.set(key, Date.now());
  if (reported.size > 10_000) reported.clear();
  // Not awaited: the refused request answers straight away.
  void securityEvents.record({
    type: 'RATE_LIMIT_EXCEEDED',
    severity: 'LOW',
    classification: 'SECURITY_EVENT',
    ctx: requestContext(req),
    userId: req.auth ? req.auth.userId : null,
    description: `Request limit "${name}" exceeded.`,
    metadata: { limit: name },
    actionTaken: 'REQUESTS_REFUSED',
  });
}

function limiter({ name, windowMs, limit, message, testSkippable = true, keyByName = true }) {
  const mw = rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: store(name),
    keyGenerator: keyByName ? (req) => `${name}:${ipKeyGenerator(req.ip)}` : undefined,
    skip: async (req) => {
      if (req.path.startsWith('/health')) return true;
      // In automated tests limits are skipped unless the request opts in.
      if (testSkippable && config.isTest && req.get('x-test-rate-limit') !== 'on') return true;
      return ipRules.isAllowed(req.ip);
    },
    handler: (req, res, next) => {
      reportOnce(req, name, windowMs);
      next(new AppError('RATE_LIMITED', message));
    },
  });
  return annotate(mw, { rateLimit: { name, windowMs, limit }, errors: ['RATE_LIMITED'] });
}

/** Coarse per-IP limit applied to the whole API. */
const apiRateLimiter = limiter({
  name: 'api',
  windowMs: config.rateLimit.windowMs,
  limit: config.rateLimit.max,
  testSkippable: false,
  keyByName: false,
});

const strict = (name, windowMs, limit) =>
  limiter({ name, windowMs, limit, message: 'Too many attempts from this network. Please wait a few minutes.' });

const authLimiters = {
  login: strict('login', 5 * 60_000, 30),
  register: strict('register', 15 * 60_000, 20),
  codes: strict('codes', 15 * 60_000, 15),
  refresh: strict('refresh', 60_000, 60),
};

module.exports = { apiRateLimiter, authLimiters, limiter };
