'use strict';

/**
 * Pays orders the way the apps do, through the SIMULATED M-Pesa:
 * STK push (customer API) -> Safaricom callback -> server-side verification.
 */

const request = require('supertest');
const db = require('../../src/config/database');
const config = require('../../src/config');
const { simulated } = require('../../src/providers/payments');
const { uniq } = require('./fixtures');

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

function stkPush(app, token, body, key = `pay-${uniq()}-${uniq()}`) {
  return request(app)
    .post('/api/v1/payments/mpesa/stk-push')
    .set({ ...bearer(token), 'Idempotency-Key': key })
    .send(body);
}

async function requestIdOf(paymentId) {
  const { rows } = await db.query('SELECT provider_request_id FROM payments WHERE id = $1', [paymentId]);
  return rows[0].provider_request_id;
}

/** Posts what Safaricom would post for this payment (optionally altered). */
async function deliverCallback(app, paymentId, overrides, { token = config.payments.callbackToken, body } = {}) {
  const payload = body || simulated.simulateCallback(await requestIdOf(paymentId), overrides);
  return request(app).post(`/api/v1/payments/mpesa/callback/${token}`).send(payload);
}

// Paying from a fixed number keeps the simulated outcome deterministic (random
// test phone numbers could end in one of the simulator's failure codes).
const PAYER = '+254711223344';

/** Pays an order end to end. Returns the payment view. */
async function payOrder(app, customerToken, orderId, { phone = PAYER } = {}) {
  const res = await stkPush(app, customerToken, { orderId, phone });
  if (res.status !== 201) throw new Error(`STK push failed: ${JSON.stringify(res.body)}`);
  await deliverCallback(app, res.body.data.paymentId);
  return res.body.data;
}

/** Balance of every wallet in the system: always 0, because every journal balances. */
async function ledgerTotal() {
  const { rows } = await db.query('SELECT coalesce(sum(balance_cents), 0) AS total FROM wallets');
  return rows[0].total;
}

/** What one order holds in a system account (credits - debits for that order). */
async function orderNet(orderId, ownerType) {
  const { rows } = await db.query(
    `SELECT coalesce(sum(CASE t.direction WHEN 'CREDIT' THEN t.amount_cents ELSE -t.amount_cents END), 0) AS net
       FROM transactions t JOIN wallets w ON w.id = t.wallet_id
      WHERE t.order_id = $1 AND w.owner_type = $2`,
    [orderId, ownerType],
  );
  return rows[0].net;
}

module.exports = { PAYER, stkPush, deliverCallback, payOrder, requestIdOf, ledgerTotal, orderNet };
