'use strict';

/**
 * Runs every database/seeds/*.sql file in name order, each in its own transaction.
 * Seeds are idempotent (ON CONFLICT ...), so running them again is always safe and
 * never overwrites values that admins have changed since.
 */

const fs = require('node:fs');
const path = require('node:path');

const SEEDS_DIR = path.resolve(__dirname, '..', '..', '..', 'database', 'seeds');

function loadSeeds(dir = SEEDS_DIR) {
  return fs
    .readdirSync(dir)
    .filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map((file) => ({ file, sql: fs.readFileSync(path.join(dir, file), 'utf8') }));
}

async function seed(client, { dir = SEEDS_DIR, log = () => {} } = {}) {
  const results = [];
  for (const { file, sql } of loadSeeds(dir)) {
    const started = Date.now();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw new Error(`Seed ${file} failed: ${err.message}`, { cause: err });
    }
    const ms = Date.now() - started;
    results.push({ file, ms });
    log(`seeded ${file} (${ms} ms)`);
  }
  return results;
}

module.exports = { seed, loadSeeds, SEEDS_DIR };
