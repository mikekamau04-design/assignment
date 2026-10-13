'use strict';

/**
 * Embedded PostgreSQL (PGlite: real PostgreSQL compiled to WebAssembly) with
 * PostGIS, citext, pg_trgm and pgcrypto, exposed on a local TCP port so the API
 * connects with the normal `pg` driver - exactly as it will to a real server.
 *
 * Used by the automated tests and by `npm run dev:db` (development without a
 * PostgreSQL installation). NOT for production: PGlite runs one query at a time.
 */

const net = require('node:net');

function findFreePort(host) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, host, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function startPgliteServer({ dataDir, port, host = '127.0.0.1', maxConnections = 10 } = {}) {
  const { PGlite } = require('@electric-sql/pglite');
  const { postgis } = require('@electric-sql/pglite-postgis');
  const { citext } = require('@electric-sql/pglite/contrib/citext');
  const { pg_trgm } = require('@electric-sql/pglite/contrib/pg_trgm');
  const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
  const { PGLiteSocketServer } = require('@electric-sql/pglite-socket');

  const db = await PGlite.create(dataDir, { extensions: { postgis, citext, pg_trgm, pgcrypto } });
  const listenPort = port || (await findFreePort(host));
  const server = new PGLiteSocketServer({ db, port: listenPort, host, maxConnections });
  await server.start();

  return {
    db,
    server,
    port: listenPort,
    url: `postgres://postgres:postgres@${host}:${listenPort}/postgres`,
    async stop() {
      await server.stop();
      await db.close();
    },
  };
}

module.exports = { startPgliteServer };
