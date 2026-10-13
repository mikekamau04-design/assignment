'use strict';

/**
 * Setup helper: verifies the database in DATABASE_URL is reachable and that the
 * extensions required by Phase 2 are available. Run with `npm run db:check`.
 */

const db = require('../src/config/database');

const REQUIRED_EXTENSIONS = {
  postgis: 'geospatial queries (50 km radius, rider tracking, county lookup)',
  pgcrypto: 'secure random tokens and hashing helpers',
  citext: 'case-insensitive unique emails and shop names',
  pg_trgm: 'fast fuzzy product/vendor search',
};

async function main() {
  const { rows: info } = await db.query(
    `SELECT current_database() AS database, current_user AS "user",
            current_setting('server_version') AS version`,
  );
  console.log(`\n✔ Connected to database "${info[0].database}" as "${info[0].user}" (PostgreSQL ${info[0].version})\n`);

  const { rows: exts } = await db.query(
    `SELECT name, default_version, installed_version
       FROM pg_available_extensions WHERE name = ANY($1::text[])`,
    [Object.keys(REQUIRED_EXTENSIONS)],
  );
  const byName = Object.fromEntries(exts.map((e) => [e.name, e]));

  let missing = 0;
  console.log('Extensions required from Phase 2:');
  for (const [name, purpose] of Object.entries(REQUIRED_EXTENSIONS)) {
    const ext = byName[name];
    let status;
    if (!ext) {
      status = '✘ NOT AVAILABLE on this server - must be installed';
      missing += 1;
    } else if (ext.installed_version) {
      status = `✔ installed (${ext.installed_version})`;
    } else {
      status = `• available (${ext.default_version}) - Phase 2 migration will enable it`;
    }
    console.log(`  ${name.padEnd(9)} ${status}\n            used for: ${purpose}`);
  }

  if (missing) {
    console.log('\nInstall the missing extensions before Phase 2 (see docs/05-vscode-setup-guide.md, Step 8).');
    process.exitCode = 1;
  } else {
    console.log('\nDatabase is ready for Phase 2.');
  }
}

main()
  .catch((err) => {
    // Connecting to "localhost" tries IPv6 and IPv4; failures arrive as an AggregateError with no message.
    const reason = err.message || (err.errors || []).map((e) => e.message).join('; ') || err.code;
    console.error(`\n✘ Could not connect: ${reason}`);
    console.error('  Check that PostgreSQL is running and DATABASE_URL in backend/.env is correct.');
    process.exitCode = 1;
  })
  .finally(() => db.close());
