'use strict';

const config = require('../config');
const healthService = require('../services/health.service');
const AppError = require('../utils/AppError');
const { sendSuccess } = require('../utils/response');
const { version } = require('../../package.json');

/** Liveness: the process is up. Never touches dependencies, so it stays cheap for load balancers. */
function liveness(req, res) {
  return sendSuccess(res, {
    status: 'ok',
    service: 'africart-api',
    version,
    environment: config.env,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
}

/** Readiness: the API can serve traffic (database reachable). Returns 503 otherwise. */
async function readiness(req, res) {
  let database;
  try {
    database = await healthService.checkDatabase();
  } catch (err) {
    // The error handler logs this with the underlying cause; the client only sees "down".
    throw new AppError('DATABASE_UNAVAILABLE', 'Service is not ready: database unreachable', {
      details: { checks: { database: { status: 'down' } } },
      cause: err,
    });
  }

  return sendSuccess(res, { status: 'ready', checks: { database } });
}

module.exports = { liveness, readiness };
