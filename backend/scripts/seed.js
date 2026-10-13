'use strict';

/** npm run db:seed - load or refresh reference data (safe to run repeatedly). */

const { Client } = require('pg');
const config = require('../src/config');
const { seed } = require('../src/db/seeder');

async function main() {
  const client = new Client({
    connectionString: config.db.url,
    ssl: config.db.sslOptions,
    application_name: 'africart-seed',
  });
  await client.connect();
  try {
    console.log('\nSeeding reference data...');
    await seed(client, { log: (m) => console.log(`  ✔ ${m}`) });

    const { rows } = await client.query(`
      SELECT (SELECT count(*) FROM counties)::int     AS counties,
             (SELECT count(*) FROM sub_counties)::int AS sub_counties,
             (SELECT count(*) FROM categories)::int   AS categories,
             (SELECT count(*) FROM roles)::int        AS roles,
             (SELECT count(*) FROM permissions)::int  AS permissions,
             (SELECT count(*) FROM settings)::int     AS settings`);
    const c = rows[0];
    console.log(
      `\nDone: ${c.counties} counties, ${c.sub_counties} sub-counties, ${c.categories} categories, ` +
        `${c.roles} roles, ${c.permissions} permissions, ${c.settings} settings.`,
    );
    console.log('Next: create the first Super Admin with  npm run seed:super-admin');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(`\n✘ ${err.message}`);
  process.exitCode = 1;
});
