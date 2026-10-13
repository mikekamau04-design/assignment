'use strict';

/**
 * Starts one database for the whole test run and builds the schema in it.
 *
 * - Default: an in-memory embedded PostgreSQL + PostGIS (no installation needed).
 * - Set TEST_DATABASE_URL to run against a real PostgreSQL test database instead
 *   (e.g. postgres://africart_app:...@localhost:5432/africart_test). That database
 *   is WIPED at the start of every run.
 */

const path = require('node:path');
const dotenv = require('dotenv');
const { Client } = require('pg');
const { migrate, migrateWarehouse } = require('../src/db/migrator');
const { seed } = require('../src/db/seeder');

module.exports = async function globalSetup() {
  dotenv.config({ path: path.resolve(__dirname, '..', '.env.test'), quiet: true });
  let url = process.env.TEST_DATABASE_URL;

  if (url) {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      const { rows } = await client.query('SELECT current_database() AS db');
      if (!rows[0].db.endsWith('_test')) {
        throw new Error(`TEST_DATABASE_URL must point to a database ending in _test (got "${rows[0].db}")`);
      }
      await client.query('DROP OWNED BY CURRENT_USER CASCADE');
    } finally {
      await client.end();
    }
  } else {
    const { startPgliteServer } = require('../scripts/lib/pglite-server');
    const pg = await startPgliteServer();
    globalThis.__AfriCart_TEST_DB__ = pg;
    url = pg.url;
    // PGlite runs a single database session: keep one pooled connection so
    // transactions from different connections can never interleave.
    process.env.DB_POOL_MAX = '1';
  }

  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await migrate(client);
    await migrateWarehouse(client);
    await seed(client);
    // Many tests fail sign-ins or hit forbidden endpoints on purpose, all from this
    // machine: automatic IP blocking is off here; security tests switch it on.
    await client.query(`UPDATE settings SET value = 'false' WHERE key = 'security.auto_block_enabled'`);
  } finally {
    await client.end();
  }

  process.env.DATABASE_URL = url;
};
