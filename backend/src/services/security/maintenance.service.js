'use strict';

/**
 * Hourly Security Center housekeeping.
 *   - Sign-in attempts hold IP addresses: they are deleted after
 *     security.login_attempts_retention_days (Section 55.2: no unnecessary personal data).
 *     Security events themselves are permanent (the incident history).
 *   - Expired IP rules stop applying on their own; this refreshes the in-memory list.
 */

const db = require('../../config/database');
const settings = require('../settings.service');
const ipRules = require('./ipRules.service');

async function run() {
  const days = Number(await settings.get('security.login_attempts_retention_days'));
  const { rowCount } = await db.query(
    `DELETE FROM login_attempts WHERE created_at < now() - make_interval(days => $1)`,
    [days],
  );
  ipRules.invalidate();
  return rowCount;
}

module.exports = { run };
