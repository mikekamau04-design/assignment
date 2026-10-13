'use strict';

/**
 * Writes docs/openapi.json from the code (see src/docs/openapi.js).
 *   npm run docs:openapi            write the file
 *   npm run docs:openapi -- --check exit 1 if the committed file is out of date
 */

const fs = require('node:fs');

// The app is only built, never started: the test configuration (placeholder secrets,
// no network, no development-only routes) gives the same document on every machine.
require('../tests/setup-env');
const { buildSpec, serialise, SPEC_FILE } = require('../src/docs/openapi');

const text = serialise(buildSpec());
const ops = Object.values(JSON.parse(text).paths).reduce((n, p) => n + Object.keys(p).length, 0);

if (process.argv.includes('--check')) {
  const current = fs.existsSync(SPEC_FILE) ? fs.readFileSync(SPEC_FILE, 'utf8') : '';
  if (current !== text) {
    console.error('✘ docs/openapi.json is out of date. Run: npm run docs:openapi');
    process.exit(1);
  }
  console.log(`✔ docs/openapi.json is up to date (${ops} operations)`);
} else {
  fs.writeFileSync(SPEC_FILE, text);
  console.log(`✔ Wrote docs/openapi.json (${ops} operations)`);
}
process.exit(0);
