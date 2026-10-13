'use strict';

/**
 * Connection to the analytics warehouse (schema `dw`).
 *
 * With WAREHOUSE_DATABASE_URL set, the warehouse is a separate database with its
 * own small pool, so heavy analytics never compete with orders and payments.
 * Without it, the warehouse is schema `dw` inside the application database and
 * shares the application pool (fine for development and a small launch).
 */

const { Pool } = require('pg');
const config = require('../config');
const appDb = require('../config/database');
const logger = require('../utils/logger');

const separate = Boolean(config.warehouse.url);

const pool = separate
  ? new Pool({
      connectionString: config.warehouse.url,
      max: config.warehouse.poolMax,
      connectionTimeoutMillis: config.db.connectionTimeoutMs,
      // Analytical queries may scan a lot; give them longer than the API's 15 s.
      statement_timeout: 60_000,
      ssl: config.db.sslOptions,
      application_name: 'africart-warehouse',
    })
  : appDb.pool;

if (separate) {
  pool.on('error', (err) => logger.error({ err }, 'Unexpected error on idle warehouse client'));
}

module.exports = {
  /** True when the warehouse is its own database. */
  separate,
  pool,
  query: (text, params) => pool.query(text, params),
  close: () => (separate ? pool.end() : Promise.resolve()),
};
