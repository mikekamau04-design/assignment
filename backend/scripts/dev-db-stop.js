'use strict';

/**
 * Stops the embedded development database cleanly (same as Ctrl+C in its
 * terminal). Use this rather than killing the process: a killed process can
 * leave the data folder damaged.
 *
 *   npm run dev:db:stop
 */

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const DATA_DIR = path.resolve(__dirname, '..', '.devdb');
const PORT = Number(process.env.DEV_DB_PORT || 5433);

const portOpen = () =>
  new Promise((resolve) => {
    const socket = net.connect(PORT, '127.0.0.1');
    socket.once('connect', () => socket.end(() => resolve(true)));
    socket.once('error', () => resolve(false));
  });

async function main() {
  if (!(await portOpen())) {
    console.log(`No development database is running on port ${PORT}.`);
    return;
  }
  fs.writeFileSync(path.join(DATA_DIR, 'STOP-REQUESTED'), new Date().toISOString());
  for (let i = 0; i < 60; i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    if (!(await portOpen())) {
      console.log('✔ Development database stopped.');
      return;
    }
  }
  console.error('✘ The development database did not stop within 30 seconds.');
  process.exitCode = 1;
}

main();
