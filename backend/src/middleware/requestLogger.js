'use strict';

const { randomUUID } = require('node:crypto');
const pinoHttp = require('pino-http');
const logger = require('../utils/logger');

// Accept a caller's request ID (e.g. from the load balancer) only if it is short and safe.
const SAFE_REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

/**
 * Structured access log + request ID. `req.id` is echoed in the `X-Request-Id`
 * header and in error responses so a user's bug report can be matched to logs.
 */
const requestLogger = pinoHttp({
  logger,
  genReqId(req, res) {
    const incoming = req.headers['x-request-id'];
    const id = typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader('X-Request-Id', id);
    return id;
  },
  customLogLevel(req, res, err) {
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  // Keep access logs lean: no bodies, no query strings (they can carry personal data).
  serializers: {
    req: (req) => ({ id: req.id, method: req.method, url: req.url.split('?')[0] }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
  autoLogging: { ignore: (req) => req.url.startsWith('/api/v1/health') },
});

module.exports = requestLogger;
