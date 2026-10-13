'use strict';

const { Pool, types } = require('pg');
const config = require('./index');
const logger = require('../utils/logger');

// BIGINT (money in cents, counters) -> JavaScript number. Numbers are exact up to
// 9,007,199,254,740,991, i.e. about KES 90 trillion in cents, so money is safe;
// anything larger fails loudly instead of silently losing precision.
types.setTypeParser(types.builtins.INT8, (value) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new RangeError(`BIGINT value ${value} exceeds JavaScript's safe range`);
  return n;
});
// NUMERIC is only used for ratings and setting limits, never for money.
types.setTypeParser(types.builtins.NUMERIC, (value) => Number(value));

const pool = new Pool({
  connectionString: config.db.url,
  max: config.db.poolMax,
  idleTimeoutMillis: config.db.idleTimeoutMs,
  connectionTimeoutMillis: config.db.connectionTimeoutMs,
  statement_timeout: config.db.statementTimeoutMs,
  ssl: config.db.sslOptions,
  application_name: 'africart-api',
});

// An idle client can error when the server restarts; log it instead of crashing.
pool.on('error', (err) => {
  logger.error({ err }, 'Unexpected error on idle PostgreSQL client');
});

/** Run a single parameterised query. Always pass values via `params`, never string-concatenate. */
function query(text, params) {
  return pool.query(text, params);
}

/**
 * Run `fn(client)` inside a transaction. Commits if it resolves, rolls back if it throws.
 * Every multi-table write (checkout, payment confirmation, rider reassignment) goes through this.
 */
async function withTransaction(fn) {
  const client = await pool.connect();
  let releaseError;
  // Work that must only happen once the change is really saved (e.g. live events).
  const afterCommit = [];
  client.afterCommit = (hook) => afterCommit.push(hook);
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    delete client.afterCommit;
    for (const hook of afterCommit) {
      try {
        hook();
      } catch (err) {
        logger.error({ err }, 'After-commit hook failed');
      }
    }
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      logger.error({ err: rollbackErr }, 'Transaction rollback failed');
      // Destroy the connection instead of returning a broken one to the pool.
      releaseError = rollbackErr;
    }
    throw err;
  } finally {
    delete client.afterCommit; // a rolled-back transaction runs none of its hooks
    client.release(releaseError);
  }
}

function close() {
  return pool.end();
}

module.exports = { pool, query, withTransaction, close };
