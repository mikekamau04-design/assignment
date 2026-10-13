'use strict';

/**
 * npm run db:reset -- --yes
 *
 * DEVELOPMENT ONLY. Deletes every table, type and function owned by the app's
 * database user, then re-runs all migrations and seeds. Extensions installed by
 * the postgres superuser (PostGIS etc.) are kept.
 */

const { Client } = require('pg');
const config = require('../src/config');
const { migrate } = require('../src/db/migrator');
const { seed } = require('../src/db/seeder');

async function main() {
  if (config.isProduction) throw new Error('db:reset is disabled in production.');
  if (!process.argv.includes('--yes')) {
    throw new Error('This deletes ALL data in the development database. Re-run with:  npm run db:reset -- --yes');
  }

  const client = new Client({ connectionString: config.db.url, application_name: 'africart-reset' });
  await client.connect();
  try {
    const { rows } = await client.query('SELECT current_database() AS db');
    if (!/_(dev|test)$/.test(rows[0].db)) {
      throw new Error(`Refusing to reset "${rows[0].db}": only databases ending in _dev or _test can be reset.`);
    }
    console.log(`\nResetting ${rows[0].db}...`);
    await client.query('DROP OWNED BY CURRENT_USER CASCADE');
    // Superuser-owned extensions survive DROP OWNED; recreate any that were ours.
    await migrate(client, { log: (m) => console.log(`  ✔ ${m}`) });
    await seed(client, { log: (m) => console.log(`  ✔ ${m}`) });
    console.log('\nDatabase reset complete.');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(`\n✘ ${err.message}`);
  process.exitCode = 1;
});
