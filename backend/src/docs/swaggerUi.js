'use strict';

/**
 * Swagger UI at /api/docs (Section 42), for development and testing only:
 * production does not mount it (the API is described by docs/openapi.json in
 * the repository instead). The page is served from this API, so the normal
 * security headers apply; sign-in tokens entered in it are not stored.
 */

const express = require('express');
const { SPEC_FILE } = require('./openapi');

const INITIALIZER = `window.onload = function () {
  window.ui = SwaggerUIBundle({
    url: './openapi.json',
    dom_id: '#swagger-ui',
    deepLinking: true,
    persistAuthorization: false,
    displayRequestDuration: true,
    docExpansion: 'none',
    filter: true,
    presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
    plugins: [SwaggerUIBundle.plugins.DownloadUrl],
    layout: 'StandaloneLayout',
  });
};
`;

function swaggerUi() {
  const assets = require('swagger-ui-dist').getAbsoluteFSPath();
  const router = express.Router();
  // Relative asset links need the trailing slash (/api/docs -> /api/docs/).
  router.get('/', (req, res, next) => {
    if (!req.originalUrl.split('?')[0].endsWith('/')) return res.redirect(301, `${req.originalUrl.split('?')[0]}/`);
    return next();
  });
  router.get('/openapi.json', (req, res) => res.sendFile(SPEC_FILE));
  router.get('/swagger-initializer.js', (req, res) => res.type('application/javascript').send(INITIALIZER));
  router.use(express.static(assets, { index: 'index.html', redirect: false }));
  return router;
}

module.exports = { swaggerUi };
