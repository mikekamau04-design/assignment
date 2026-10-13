'use strict';

module.exports = async function globalTeardown() {
  const pg = globalThis.__AfriCart_TEST_DB__;
  if (pg) await pg.stop();
};
