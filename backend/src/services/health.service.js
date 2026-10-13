'use strict';

const db = require('../config/database');
const config = require('../config');

/**
 * Checks that PostgreSQL is reachable and reports whether PostGIS is installed
 * (PostGIS is required from Phase 2 for the 50 km radius queries).
 * Version details are only included outside production to avoid fingerprinting.
 */
async function checkDatabase() {
  const started = process.hrtime.bigint();
  const { rows } = await db.query(
    `SELECT current_setting('server_version') AS "serverVersion",
            (SELECT extversion FROM pg_extension WHERE extname = 'postgis') AS "postgisVersion"`,
  );
  const latencyMs = Number(process.hrtime.bigint() - started) / 1e6;

  const result = { status: 'up', latencyMs: Math.round(latencyMs * 100) / 100 };
  if (!config.isProduction) {
    result.serverVersion = rows[0].serverVersion;
    result.postgisVersion = rows[0].postgisVersion;
  }
  return result;
}

module.exports = { checkDatabase };
