'use strict';

/**
 * Forward-only SQL migration runner.
 *
 * - Reads database/migrations/NNNN_description.sql in order.
 * - Applies each pending file inside its own transaction and records it in
 *   `schema_migrations` with a checksum.
 * - Refuses to run if an already-applied file was edited afterwards (checksum
 *   mismatch) or if the database has a migration this codebase does not know.
 * - Takes a PostgreSQL advisory lock so two deploys cannot migrate at once.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MIGRATIONS_DIR = path.resolve(__dirname, '..', '..', '..', 'database', 'migrations');
// The analytics warehouse (Section 54) has its own migrations, applied to schema `dw`.
const WAREHOUSE_MIGRATIONS_DIR = path.resolve(__dirname, '..', '..', '..', 'database', 'warehouse', 'migrations');
const WAREHOUSE = Object.freeze({
  dir: WAREHOUSE_MIGRATIONS_DIR,
  table: 'dw.schema_migrations',
  lockName: 'africart.dw_schema_migrations',
  prepare: 'CREATE SCHEMA IF NOT EXISTS dw',
});
const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;
const LOCK_NAME = 'africart.schema_migrations';

function checksum(sql) {
  // Normalise line endings so a Windows checkout (CRLF) matches Linux (LF).
  return crypto.createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
}

function loadMigrations(dir = MIGRATIONS_DIR) {
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const seen = new Set();
  return files.map((file) => {
    const match = FILE_PATTERN.exec(file);
    if (!match) throw new Error(`Invalid migration file name "${file}". Expected NNNN_description.sql`);
    const [, version, name] = match;
    if (seen.has(version)) throw new Error(`Duplicate migration version ${version}`);
    seen.add(version);
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    return { version, name, file, sql, checksum: checksum(sql) };
  });
}

async function ensureMigrationsTable(client, table = 'schema_migrations') {
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${table} (
      version      text PRIMARY KEY,
      name         text NOT NULL,
      checksum     text NOT NULL,
      execution_ms integer NOT NULL,
      applied_at   timestamptz NOT NULL DEFAULT now()
    )`);
}

async function getApplied(client, table = 'schema_migrations') {
  const { rows } = await client.query(`SELECT version, name, checksum, applied_at FROM ${table} ORDER BY version`);
  return rows;
}

function verifyHistory(applied, migrations) {
  const byVersion = new Map(migrations.map((m) => [m.version, m]));
  for (const row of applied) {
    const local = byVersion.get(row.version);
    if (!local) {
      throw new Error(
        `Database has migration ${row.version}_${row.name} which does not exist in this codebase. ` +
          'Are you running an older version of the code?',
      );
    }
    if (local.checksum !== row.checksum) {
      throw new Error(
        `Migration ${local.file} was modified after it was applied. ` +
          'Never edit an applied migration; create a new one instead.',
      );
    }
  }
}

/**
 * Apply all pending migrations using `client` (a connected pg Client or pool client).
 * @returns {Promise<Array<{version: string, file: string, ms: number}>>} the migrations applied
 */
async function migrate(
  client,
  { dir = MIGRATIONS_DIR, table = 'schema_migrations', lockName = LOCK_NAME, prepare = null, log = () => {} } = {},
) {
  const migrations = loadMigrations(dir);
  await client.query('SELECT pg_advisory_lock(hashtext($1))', [lockName]);
  try {
    if (prepare) await client.query(prepare);
    await ensureMigrationsTable(client, table);
    const applied = await getApplied(client, table);
    verifyHistory(applied, migrations);

    const done = new Set(applied.map((r) => r.version));
    const pending = migrations.filter((m) => !done.has(m.version));
    const results = [];

    for (const m of pending) {
      const started = Date.now();
      try {
        await client.query('BEGIN');
        await client.query(m.sql);
        const ms = Date.now() - started;
        await client.query(`INSERT INTO ${table} (version, name, checksum, execution_ms) VALUES ($1, $2, $3, $4)`, [
          m.version,
          m.name,
          m.checksum,
          ms,
        ]);
        await client.query('COMMIT');
        results.push({ version: m.version, file: m.file, ms });
        log(`applied ${m.file} (${ms} ms)`);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        const wrapped = new Error(`Migration ${m.file} failed: ${err.message}`, { cause: err });
        wrapped.position = err.position;
        throw wrapped;
      }
    }
    return results;
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lockName]).catch(() => {});
  }
}

/** Applied / pending overview for `npm run db:migrate:status`. */
async function status(client, { dir = MIGRATIONS_DIR, table = 'schema_migrations', prepare = null } = {}) {
  const migrations = loadMigrations(dir);
  if (prepare) await client.query(prepare);
  await ensureMigrationsTable(client, table);
  const applied = await getApplied(client, table);
  const appliedByVersion = new Map(applied.map((r) => [r.version, r]));
  return migrations.map((m) => {
    const row = appliedByVersion.get(m.version);
    return {
      file: m.file,
      state: !row ? 'pending' : row.checksum === m.checksum ? 'applied' : 'MODIFIED',
      appliedAt: row ? row.applied_at : null,
    };
  });
}

/** Applies the warehouse migrations (schema `dw`) using `client`. */
function migrateWarehouse(client, { log = () => {} } = {}) {
  return migrate(client, { ...WAREHOUSE, log });
}

module.exports = { migrate, migrateWarehouse, status, loadMigrations, MIGRATIONS_DIR, WAREHOUSE };
