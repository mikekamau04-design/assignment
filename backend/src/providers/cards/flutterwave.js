'use strict';

/**
 * Flutterwave card payments (v3 API): Visa and Mastercard on Flutterwave's hosted page.
 *   https://developer.flutterwave.com/docs/collecting-payments/standard
 *
 * AfriCart never sees card numbers: the customer types the card (and passes the
 * bank's 3-D Secure check) on Flutterwave's page. Results are only believed after
 * asking Flutterwave directly (verify), whatever the redirect or webhook said.
 */

const crypto = require('node:crypto');
const config = require('../../config');

const cfg = () => config.payments.cards.flutterwave;

async function request(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${cfg().baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${cfg().secretKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text.slice(0, 300) };
  }
  return { httpStatus: res.status, data };
}

const toCents = (amount) => Math.round(Number(amount) * 100);

/**
 * Starts a hosted card checkout. `txRef` is our payment id: Flutterwave refuses a
 * second charge with the same reference.
 */
async function initiate({ txRef, amountCents, customer, redirectUrl, description }) {
  const { httpStatus, data } = await request('/payments', {
    method: 'POST',
    body: {
      tx_ref: txRef,
      amount: (amountCents / 100).toFixed(2),
      currency: 'KES',
      redirect_url: redirectUrl,
      payment_options: 'card',
      customer: {
        email: customer.email,
        name: customer.name,
        ...(customer.phone ? { phonenumber: customer.phone } : {}),
      },
      customizations: { title: 'AfriCart', description },
    },
  });
  if (data.status !== 'success' || !data.data?.link) {
    const err = new Error(`Flutterwave did not start the payment (HTTP ${httpStatus}): ${data.message || 'no link'}`);
    err.provider = { status: data.status, message: data.message };
    throw err;
  }
  return { checkoutUrl: data.data.link };
}

/**
 * The payment's true state, asked server-to-server.
 *   -> { state: 'SUCCESSFUL' | 'FAILED' | 'PENDING' | 'UNKNOWN', amountCents, currency,
 *        transactionId, receipt, cardBrand, cardLast4, feeCents, resultCode, resultDesc }
 */
async function verify(txRef) {
  const { httpStatus, data } = await request(`/transactions/verify_by_reference?tx_ref=${encodeURIComponent(txRef)}`);
  if (data.status !== 'success' || !data.data) {
    // No charge was made yet (page opened but not paid): Flutterwave answers "not found".
    if (httpStatus === 404 || /no transaction/i.test(data.message || '')) {
      return { state: 'UNKNOWN', resultDesc: 'Not paid yet' };
    }
    throw new Error(`Flutterwave verification failed (HTTP ${httpStatus}): ${data.message || 'no data'}`);
  }
  const t = data.data;
  const status = String(t.status || '').toLowerCase();
  const state =
    status === 'successful' ? 'SUCCESSFUL' : ['failed', 'cancelled'].includes(status) ? 'FAILED' : 'PENDING';
  return {
    state,
    amountCents: toCents(t.amount),
    currency: t.currency,
    txRef: t.tx_ref,
    transactionId: String(t.id),
    receipt: t.flw_ref || `FLW-${t.id}`,
    cardBrand: t.card?.type ? String(t.card.type).toUpperCase() : null,
    cardLast4: /^\d{4}$/.test(String(t.card?.last_4digits || '')) ? String(t.card.last_4digits) : null,
    feeCents: t.app_fee === null || t.app_fee === undefined ? null : toCents(t.app_fee),
    resultCode: status,
    resultDesc: t.processor_response || status,
  };
}

/** Refund (all or part) of a charge back to the same card. */
async function refund({ transactionId, amountCents }) {
  const { httpStatus, data } = await request(`/transactions/${encodeURIComponent(transactionId)}/refund`, {
    method: 'POST',
    body: { amount: (amountCents / 100).toFixed(2) },
  });
  if (data.status !== 'success' || !data.data) {
    return { state: 'FAILED', resultDesc: data.message || `Flutterwave refused the refund (HTTP ${httpStatus})` };
  }
  return refundResult(data.data);
}

/** Card refunds take days; this asks how one is going. */
async function refundStatus(refundId) {
  const { httpStatus, data } = await request(`/refunds/${encodeURIComponent(refundId)}`);
  if (data.status !== 'success' || !data.data) {
    throw new Error(`Flutterwave refund status failed (HTTP ${httpStatus}): ${data.message || 'no data'}`);
  }
  return refundResult(data.data);
}

function refundResult(r) {
  const status = String(r.status || '').toLowerCase();
  const reference = `FLWRF-${r.id}`;
  if (['completed', 'successful'].includes(status)) return { state: 'COMPLETED', providerReference: reference };
  if (status === 'failed') return { state: 'FAILED', resultDesc: r.comments || 'The card refund failed' };
  return { state: 'PROCESSING', conversationId: String(r.id), providerReference: reference };
}

/** Webhooks carry the secret hash set in Flutterwave's dashboard (header verif-hash). */
function webhookAuthentic(headers) {
  const expected = Buffer.from(String(cfg().secretHash || ''));
  const given = Buffer.from(String(headers['verif-hash'] || ''));
  return expected.length > 0 && expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/** The few webhook fields used: everything else is re-read from Flutterwave by verify(). */
function parseWebhook(body) {
  const d = body && typeof body === 'object' ? body.data : null;
  if (!d || typeof d.tx_ref !== 'string') return null;
  return {
    event: typeof body.event === 'string' ? body.event : null,
    txRef: d.tx_ref,
    transactionId: d.id === undefined ? null : String(d.id),
    status: typeof d.status === 'string' ? d.status : null,
    amountCents: d.amount === undefined ? null : toCents(d.amount),
    currency: typeof d.currency === 'string' ? d.currency : null,
  };
}

module.exports = { initiate, verify, refund, refundStatus, webhookAuthentic, parseWebhook, name: 'FLUTTERWAVE' };
