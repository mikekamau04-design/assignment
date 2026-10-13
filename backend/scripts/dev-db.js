'use strict';

/**
 * npm run dev:db
 *
 * Starts an embedded development database (no PostgreSQL installation needed),
 * stored in backend/.devdb/, and applies migrations + seeds automatically.
 * Keep this terminal open while you run `npm run dev` in another one.
 *
 * Point backend/.env at it with:
 *   DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5433/postgres
 *   DB_POOL_MAX=1
 *
 * Once PostgreSQL + PostGIS are installed (setup guide Step 8), switch
 * DATABASE_URL back to the real server and stop using this.
 */

const path = require('node:path');
const fs = require('node:fs');
const { Client } = require('pg');
const { startPgliteServer } = require('./lib/pglite-server');
const { migrate, migrateWarehouse } = require('../src/db/migrator');
const { seed } = require('../src/db/seeder');

const DATA_DIR = path.resolve(__dirname, '..', '.devdb');
const PORT = Number(process.env.DEV_DB_PORT || 5433);
const STOP_FILE = path.join(DATA_DIR, 'STOP-REQUESTED');

async function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.rmSync(STOP_FILE, { force: true });
  console.log(`\nStarting embedded development database (data: ${DATA_DIR})...`);
  const pg = await startPgliteServer({ dataDir: DATA_DIR, port: PORT });

  const client = new Client({ connectionString: pg.url });
  await client.connect();
  try {
    await migrate(client, { log: (m) => console.log(`  ✔ ${m}`) });
    await migrateWarehouse(client, { log: (m) => console.log(`  ✔ warehouse/${m}`) });
    await seed(client, { log: () => {} });
  } finally {
    await client.end();
  }

  console.log(`\n✔ Development database ready on ${pg.url}`);
  console.log('  In backend/.env set:');
  console.log(`    DATABASE_URL=${pg.url}`);
  console.log('    DB_POOL_MAX=1');
  console.log('\n  Leave this terminal open. Press Ctrl+C to stop.\n');

  const stop = async () => {
    console.log('\nStopping development database...');
    await pg.stop();
    process.exit(0);
  };
  // SIGBREAK / SIGHUP: Ctrl+Break or closing the terminal window on Windows.
  // A clean stop matters: a killed process can leave the data folder damaged.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) process.on(signal, stop);
  // `npm run dev:db:stop` (from another terminal) asks for a clean stop through this file.
  setInterval(() => {
    if (fs.existsSync(STOP_FILE)) {
      fs.rmSync(STOP_FILE, { force: true });
      stop();
    }
  }, 500).unref();
}

main().catch((err) => {
  console.error(`\n✘ ${err.message}`);
  if (err.code === 'EADDRINUSE') console.error(`  Port ${PORT} is busy. Set DEV_DB_PORT to another port.`);
  else if (/Aborted/.test(err.message)) {
    console.error(`  The data folder may be damaged (the database was not stopped with Ctrl+C).`);
    console.error(`  It only holds development data: rename ${DATA_DIR} and run this again to start fresh.`);
  }
  process.exit(1);
});
