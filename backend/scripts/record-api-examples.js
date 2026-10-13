'use strict';

/**
 * npm run docs:examples
 * Runs the whole test suite while recording real API responses, saves them to
 * docs/api-examples.json, then regenerates docs/openapi.json.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const tmp = path.join(os.tmpdir(), `africart-api-examples-${process.pid}.json`);
const target = path.resolve(__dirname, '..', '..', 'docs', 'api-examples.json');

fs.rmSync(tmp, { force: true });
const run = spawnSync(
  process.execPath,
  [
    require.resolve('jest/bin/jest'),
    '--runInBand',
    // openapi.test.js checks the previous recording, so it is not part of making a new one.
    '--testPathIgnorePatterns=/node_modules/',
    '--testPathIgnorePatterns=/tests/helpers/',
    '--testPathIgnorePatterns=/tests/openapi.test.js',
  ],
  {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, RECORD_API_EXAMPLES: tmp },
    stdio: 'inherit',
  },
);
if (run.status !== 0) {
  console.error('✘ The tests failed; examples were not updated.');
  process.exit(1);
}

const recorded = JSON.parse(fs.readFileSync(tmp, 'utf8'));
const shaped = {};
for (const key of Object.keys(recorded).sort()) {
  const { success, errors } = recorded[key];
  shaped[key] = { ...(success || {}), errors };
}
fs.writeFileSync(target, `${JSON.stringify(shaped, null, 2)}\n`);
fs.rmSync(tmp, { force: true });
console.log(`✔ Recorded examples for ${Object.keys(shaped).length} endpoints in docs/api-examples.json`);

const gen = spawnSync(process.execPath, [path.join(__dirname, 'openapi.js')], { stdio: 'inherit' });
process.exit(gen.status ?? 1);
