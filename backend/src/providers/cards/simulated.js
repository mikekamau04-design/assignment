'use strict';

/**
 * Simulated card payments for development and automated tests. No money moves and
 * no card details are ever asked for: the "card page" (development only, clearly
 * marked as a test) offers outcome buttons instead of a card form.
 *
 *   approve   a test Visa •••• 4242 pays
 *   decline   the bank declines the card
 *   cancel    the customer closes the page (the payment stays unpaid)
 *
 * Like Flutterwave, the result is reported to the return page and the webhook, and is
 * only believed after verify().
 */

const crypto = require('node:crypto');
const config = require('../../config');

/** Webhook secret used when FLUTTERWAVE_SECRET_HASH is not set (development and tests only). */
const SIMULATED_SECRET_HASH = 'simulated-card-webhook-secret-hash-for-dev-only';
const FEE_BPS = 380; // illustrative card fee (3.8%); the real fee comes from Flutterwave's verify()

const charges = new Map(); // txRef -> { amountCents, state, transactionId, ... }
const refunds = new Map(); // refundId -> { state }

const secretHash = () => config.payments.cards.flutterwave.secretHash || SIMULATED_SECRET_HASH;

async function initiate({ txRef, amountCents }) {
  charges.set(txRef, { amountCents, state: 'UNKNOWN' });
  return { checkoutUrl: `${config.payments.publicApiBaseUrl}/api/v1/dev/card-checkout/${encodeURIComponent(txRef)}` };
}

/** The test page may outlive this process's memory (e.g. after a restart in development). */
function track(txRef, amountCents) {
  if (!charges.has(txRef)) charges.set(txRef, { amountCents, state: 'UNKNOWN' });
}

/** What the test card page does when a button is pressed. */
function complete(txRef, outcome) {
  const c = charges.get(txRef);
  if (!c) return null;
  if (outcome === 'approve') {
    Object.assign(c, {
      state: 'SUCCESSFUL',
      transactionId: String(crypto.randomInt(1_000_000, 9_999_999)),
      receipt: `FLW-SIM-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      cardBrand: 'VISA',
      cardLast4: '4242',
      feeCents: Math.round((c.amountCents * FEE_BPS) / 10_000),
    });
  } else if (outcome === 'decline') {
    Object.assign(c, { state: 'FAILED', resultDesc: 'Declined by the card issuer (test card)' });
  }
  return c;
}

/** Tests: change what the "provider" says (e.g. a different amount). */
function set(txRef, patch) {
  Object.assign(charges.get(txRef) || {}, patch);
}

async function verify(txRef) {
  const c = charges.get(txRef);
  if (!c || c.state === 'UNKNOWN') return { state: 'UNKNOWN', resultDesc: 'Not paid yet' };
  return {
    state: c.state,
    amountCents: c.amountCents,
    currency: c.currency || 'KES',
    txRef,
    transactionId: c.transactionId ?? null,
    receipt: c.receipt ?? null,
    cardBrand: c.cardBrand ?? null,
    cardLast4: c.cardLast4 ?? null,
    feeCents: c.feeCents ?? null,
    resultCode: c.state === 'SUCCESSFUL' ? 'successful' : 'failed',
    resultDesc: c.resultDesc || (c.state === 'SUCCESSFUL' ? 'Approved (test card)' : 'Declined'),
  };
}

/** Refunds of amounts ending in 13 shillings "fail", so that path can be tried. */
async function refund({ amountCents }) {
  if (amountCents % 10_000 === 1_300) return { state: 'FAILED', resultDesc: 'Refund refused (test)' };
  const id = String(crypto.randomInt(100_000, 999_999));
  refunds.set(id, { state: 'COMPLETED' });
  // Like real card refunds, the money takes a while: confirmed by the next status check.
  return { state: 'PROCESSING', conversationId: id, providerReference: `FLWRF-${id}` };
}

async function refundStatus(refundId) {
  const r = refunds.get(refundId);
  if (!r) throw new Error('No such refund');
  return r.state === 'COMPLETED'
    ? { state: 'COMPLETED', providerReference: `FLWRF-${refundId}` }
    : { state: 'PROCESSING', conversationId: refundId };
}

function webhookAuthentic(headers) {
  const expected = Buffer.from(secretHash());
  const given = Buffer.from(String(headers['verif-hash'] || ''));
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/** The body Flutterwave would POST to the webhook for this payment. */
function simulateWebhook(txRef) {
  const c = charges.get(txRef) || { amountCents: 100, state: 'SUCCESSFUL' };
  return {
    event: 'charge.completed',
    data: {
      id: Number(c.transactionId || 1),
      tx_ref: txRef,
      amount: c.amountCents / 100,
      currency: 'KES',
      status: c.state === 'SUCCESSFUL' ? 'successful' : 'failed',
    },
  };
}

module.exports = {
  initiate,
  verify,
  refund,
  refundStatus,
  webhookAuthentic,
  parseWebhook: require('./flutterwave').parseWebhook,
  complete,
  track,
  set,
  simulateWebhook,
  secretHash,
  name: 'FLUTTERWAVE',
};
