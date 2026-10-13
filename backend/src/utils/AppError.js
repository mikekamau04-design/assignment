'use strict';

const ErrorCodes = require('./errorCodes');

/**
 * An expected, client-facing error. Its message is safe to show to users.
 * Anything that is not an AppError is treated as an internal error and its
 * details are hidden from the response.
 *
 *   throw new AppError('VENDOR_OUTSIDE_RADIUS', 'Vendor is outside the 50km service radius');
 */
class AppError extends Error {
  constructor(errorCode, message, { details, cause } = {}) {
    const known = Object.prototype.hasOwnProperty.call(ErrorCodes, errorCode);
    const definition = known ? ErrorCodes[errorCode] : ErrorCodes.INTERNAL_ERROR;

    super(message || definition.message, cause ? { cause } : undefined);
    this.name = 'AppError';
    this.errorCode = known ? errorCode : 'INTERNAL_ERROR';
    this.statusCode = definition.status;
    this.details = details;
  }
}

module.exports = AppError;
