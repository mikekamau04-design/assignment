'use strict';

const AppError = require('../utils/AppError');
const logger = require('../utils/logger');

// PostgreSQL / network error codes that mean "database unreachable", not "bad request".
const DB_UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  '57P01', // admin_shutdown
  '57P03', // cannot_connect_now
  '53300', // too_many_connections
  '08000',
  '08001',
  '08003',
  '08006',
]);

/**
 * Convert any thrown value into an AppError whose message is safe for clients.
 * Internal details (SQL, constraint names, stack traces) are only logged.
 */
function normalizeError(err) {
  if (err instanceof AppError) return err;

  if (err && err.name === 'ZodError' && Array.isArray(err.issues)) {
    return new AppError('VALIDATION_ERROR', undefined, {
      details: err.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      cause: err,
    });
  }

  // Errors raised by Express' body parser.
  if (err && err.type === 'entity.parse.failed') return new AppError('INVALID_JSON', undefined, { cause: err });
  if (err && err.type === 'entity.too.large') return new AppError('PAYLOAD_TOO_LARGE', undefined, { cause: err });

  if (err && typeof err.code === 'string') {
    if (err.code === '23505') return new AppError('CONFLICT', undefined, { cause: err });
    if (DB_UNAVAILABLE_CODES.has(err.code)) return new AppError('DATABASE_UNAVAILABLE', undefined, { cause: err });
  }

  return new AppError('INTERNAL_ERROR', undefined, { cause: err });
}

// Express recognises error handlers by their four-argument signature.
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  const appError = normalizeError(err);
  const log = req.log || logger;

  if (appError.statusCode >= 500) {
    log.error({ err, errorCode: appError.errorCode }, 'Request failed');
  } else {
    log.warn({ errorCode: appError.errorCode, statusCode: appError.statusCode }, appError.message);
  }

  const body = { success: false, message: appError.message, errorCode: appError.errorCode };
  if (appError.details) body.details = appError.details;
  if (req.id) body.requestId = req.id;

  return res.status(appError.statusCode).json(body);
}

module.exports = { errorHandler, normalizeError };
