'use strict';

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const path = require('node:path');

const config = require('./config');
const requestLogger = require('./middleware/requestLogger');
const { apiRateLimiter } = require('./middleware/rateLimiter');
const notFound = require('./middleware/notFound');
const { errorHandler } = require('./middleware/errorHandler');
const routes = require('./routes');
const { ipGuard } = require('./services/security/ipRules.service');
const detector = require('./services/security/detector.service');
const traffic = require('./services/security/traffic.service');
const { shieldGuard } = require('./middleware/shield');

/**
 * Builds the Express application without starting a server,
 * so tests can exercise it in-process with supertest.
 */
function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  // Live traffic (Security Center) sees every request, including refused ones.
  app.use(traffic.track);
  app.use(requestLogger);
  // Security Center: count traffic (spike detection), refuse blocked addresses, then the attack shield.
  app.use((req, res, next) => {
    detector.countRequest();
    next();
  });
  app.use(config.apiPrefix, ipGuard);
  app.use(config.apiPrefix, shieldGuard);
  app.use(helmet());

  // Mobile apps send no Origin header and are unaffected by CORS;
  // only the web dashboard's origins need to be allowed.
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || config.corsOrigins.includes(origin)) return callback(null, true);
        return callback(null, false);
      },
      credentials: true,
    }),
  );

  app.use(compression());

  // Public files (logos, product images) when using local storage. In production a
  // CDN serves them. Only the "public" folder is reachable; ID documents are in
  // "private" and are streamed solely through audited admin endpoints.
  if (config.storage.driver === 'local') {
    app.use(
      '/media',
      express.static(path.join(config.storage.localRoot, 'public'), {
        index: false,
        dotfiles: 'deny',
        redirect: false,
        immutable: true, // keys are unique per upload, so files never change
        maxAge: '365d',
        setHeaders(res) {
          res.set('Content-Security-Policy', "default-src 'none'");
          res.set('Cross-Origin-Resource-Policy', 'cross-origin'); // the dashboard shows these images
        },
      }),
    );
  }

  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));

  app.use(config.apiPrefix, apiRateLimiter, routes);

  // API documentation (Section 42): interactive in development and tests, never in production.
  if (!config.isProduction) app.use('/api/docs', require('./docs/swaggerUi').swaggerUi());

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
