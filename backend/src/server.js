'use strict';

const http = require('node:http');
const config = require('./config');
const logger = require('./utils/logger');
const db = require('./config/database');
const { createApp } = require('./app');
const scheduler = require('./jobs/scheduler');
const realtime = require('./realtime');
const shield = require('./services/security/shield.service');
const traffic = require('./services/security/traffic.service');

const SHUTDOWN_TIMEOUT_MS = 10_000;

const server = http.createServer(createApp());

// Keep connections open slightly longer than typical load-balancer idle timeouts (60 s).
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
// Slow-connection attacks: a whole request may take at most 2 minutes (a 5 MB photo on a
// slow mobile connection fits), and no request may carry an absurd number of headers.
server.requestTimeout = 120_000;
server.maxHeadersCount = 100;

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    logger.fatal(`Port ${config.port} is already in use. Stop the other process or change PORT in .env.`);
  } else {
    logger.fatal({ err }, 'HTTP server error');
  }
  process.exit(1);
});

realtime
  .attach(server)
  .then(() => {
    server.listen(config.port, () => {
      logger.info(`AfriCart API listening on http://localhost:${config.port}${config.apiPrefix} (${config.env})`);
      logger.info(`Real-time events on ws://localhost:${config.port}/socket.io`);
      if (config.jobsEnabled) scheduler.start();
      else logger.info('Background jobs are off on this instance (JOBS_ENABLED=false)');
      // The attack shield and live traffic run on every API server.
      shield.start();
      traffic.startPublishing();
    });
  })
  .catch((err) => {
    logger.fatal({ err }, 'Could not start real-time events (check REDIS_URL)');
    process.exit(1);
  });

let shuttingDown = false;

function shutdown(reason, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ reason }, 'Shutting down gracefully');

  const forceExit = setTimeout(() => {
    logger.error('Graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  scheduler.stop();
  shield.stop();
  realtime.close().catch(() => {});
  // Stop accepting new connections, let in-flight requests finish, then close the pool.
  server.close(async (err) => {
    if (err) logger.error({ err }, 'Error while closing HTTP server');
    try {
      await db.close();
    } catch (poolErr) {
      logger.error({ err: poolErr }, 'Error while closing database pool');
    }
    process.exit(err ? 1 : exitCode);
  });
  server.closeIdleConnections();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  shutdown('unhandledRejection', 1);
});

process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  shutdown('uncaughtException', 1);
});
