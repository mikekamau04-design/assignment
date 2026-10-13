'use strict';

/**
 * Consistent success envelope:
 *   { success: true, message?, data, meta? }
 * Errors use the envelope produced by middleware/errorHandler.js.
 */
function sendSuccess(res, data, { message, meta, statusCode = 200 } = {}) {
  const body = { success: true };
  if (message) body.message = message;
  body.data = data;
  if (meta) body.meta = meta;
  return res.status(statusCode).json(body);
}

module.exports = { sendSuccess };
