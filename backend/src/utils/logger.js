'use strict';

const path = require('node:path');
const fs = require('node:fs');
const pino = require('pino');
const config = require('../config');

// Never let credentials, tokens or identity numbers reach the logs.
const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.newPassword',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.otp',
  '*.nationalId',
  '*.idNumber',
];

function buildTransport() {
  const targets = [];

  if (config.isDevelopment) {
    targets.push({
      target: 'pino-pretty',
      level: config.logLevel,
      options: { colorize: true, translateTime: 'SYS:standard', ignore: 'pid,hostname' },
    });
  }

  if (config.logFile) {
    const destination = path.resolve(__dirname, '..', '..', config.logFile);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    targets.push({ target: 'pino/file', level: config.logLevel, options: { destination } });
    if (!config.isDevelopment) {
      targets.push({ target: 'pino/file', level: config.logLevel, options: { destination: 1 } });
    }
  }

  return targets.length ? pino.transport({ targets }) : undefined;
}

const logger = pino(
  {
    level: config.logLevel,
    base: { service: 'africart-api', env: config.env },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
  },
  buildTransport(),
);

module.exports = logger;
