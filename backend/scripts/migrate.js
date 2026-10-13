'use strict';

/**
 * npm run db:migrate          apply pending migrations (application + warehouse)
 * npm run db:migrate:status   show applied / pending migrations
 *
 * The analytics warehouse (schema "dw") goes to WAREHOUSE_DATABASE_URL when that
 * is set, otherwise into the application database.
 */

const { Client } = require('pg');
const config = require('../src/config');
const { migrate, migrateWarehouse, status, WAREHOUSE } = require('../src/db/migrator');

function connect(url, name) {
  return new Client({
    connectionString: url,
    ssl: config.db.sslOptions,
    application_name: name,
  });
}

async function main() {
  const client = connect(config.db.url, 'africart-migrate');
  await client.connect();
  const dw = config.warehouse.url ? connect(config.warehouse.url, 'africart-migrate-dw') : client;
  if (dw !== client) await dw.connect();
  try {
    if (process.argv.includes('--status')) {
      const rows = [
        ...(await status(client)),
        ...(await status(dw, WAREHOUSE)).map((r) => ({ ...r, file: `warehouse/${r.file}` })),
      ];
      console.log('\nMigration status:');
      for (const r of rows) {
        const when = r.appliedAt ? new Date(r.appliedAt).toISOString() : '';
        console.log(`  ${r.state.padEnd(8)} ${r.file.padEnd(45)} ${when}`);
      }
      const pending = rows.filter((r) => r.state === 'pending').length;
      console.log(`\n${rows.length - pending} applied, ${pending} pending.`);
      return;
    }

    console.log('\nApplying migrations...');
    const applied = await migrate(client, { log: (m) => console.log(`  ✔ ${m}`) });
    console.log(applied.length ? `\n${applied.length} migration(s) applied.` : '  Database is already up to date.');

    console.log(`\nApplying warehouse migrations (${config.warehouse.url ? 'separate database' : 'schema dw'})...`);
    const dwApplied = await migrateWarehouse(dw, { log: (m) => console.log(`  ✔ ${m}`) });
    console.log(
      dwApplied.length ? `\n${dwApplied.length} warehouse migration(s) applied.` : '  Warehouse is already up to date.',
    );
  } finally {
    if (dw !== client) await dw.end();
    await client.end();
  }
}

main().catch((err) => {
  console.error(`\n✘ ${err.message}`);
  if (err.cause && err.cause.detail) console.error(`  detail: ${err.cause.detail}`);
  process.exitCode = 1;
});
