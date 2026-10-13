'use strict';

/**
 * Test helper: puts a new pricing-rules version in force immediately (versions
 * are append-only, so "restoring" adds another version with the old rules).
 *
 *   const restore = await usePricing((cfg) => { cfg.riderShareBps = 7000; });
 *   ...
 *   await restore();
 */

const db = require('../../src/config/database');
const rules = require('../../src/services/finance/pricingRules.service');

async function insertVersion(config, reason) {
  await db.query(
    `INSERT INTO pricing_rule_versions (version, config, effective_from, reason)
     SELECT coalesce(max(version), 0) + 1, $1, now(), $2 FROM pricing_rule_versions`,
    [config, reason],
  );
}

async function usePricing(change) {
  const before = (await rules.inForce()).config;
  const next = structuredClone(before);
  change(next);
  await insertVersion(rules.parseConfig(next), 'Test: temporary pricing rules');
  return () => insertVersion(before, 'Test: restore pricing rules');
}

/** The commission bracket rate the rules in force give a shop part's subtotal. */
async function bracketFor(subtotalCents) {
  return rules.bracketBps((await rules.inForce()).config, subtotalCents);
}

module.exports = { usePricing, bracketFor };
