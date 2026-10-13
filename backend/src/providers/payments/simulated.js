'use strict';

/**
 * Simulated M-Pesa for development and automated tests. No money moves.
 *
 * The outcome is chosen by the LAST FOUR DIGITS of the paying phone number, so
 * every path can be exercised from the apps:
 *   ...0001  the customer cancels the prompt          (ResultCode 1032)
 *   ...0002  insufficient M-Pesa balance               (ResultCode 1)
 *   ...0003  no answer; the prompt times out           (ResultCode 1037)
 *   ...0009  the prompt is never answered at all       (stays pending)
 *   anything else: success
 *
 * Like the real service, a successful payment is reported to the callback URL
 * (simulateCallback() builds that request body) and confirmed by query().
 */

const { randomUUID, randomBytes } = require('node:crypto');

const pending = new Map(); // CheckoutRequestID -> { amountCents, phone, outcome }

function outcomeFor(phone) {
  const tail = String(phone).slice(-4);
  if (tail === '0001') return { code: '1032', desc: 'Request cancelled by user' };
  if (tail === '0002') return { code: '1', desc: 'The balance is insufficient for the transaction' };
  if (tail === '0003') return { code: '1037', desc: 'DS timeout user cannot be reached' };
  if (tail === '0009') return null; // never answered
  return { code: '0', desc: 'The service request is processed successfully.' };
}

async function initiate({ amountCents, phone }) {
  const checkoutRequestId = `ws_CO_SIM_${randomUUID().replace(/-/g, '')}`;
  const outcome = outcomeFor(phone);
  pending.set(checkoutRequestId, {
    amountCents,
    phone,
    outcome,
    receipt: outcome && outcome.code === '0' ? `SIM${randomBytes(4).toString('hex').toUpperCase()}` : null,
  });
  return {
    providerRequestId: checkoutRequestId,
    merchantRequestId: `SIM-${randomUUID().slice(0, 8)}`,
    customerMessage: 'Success. Request accepted for processing',
  };
}

/** Status straight from the "provider" (server-to-server verification). */
async function query(providerRequestId) {
  const p = pending.get(providerRequestId);
  if (!p) return { state: 'UNKNOWN', resultCode: null, resultDesc: 'No such request' };
  if (!p.outcome) return { state: 'PENDING', resultCode: null, resultDesc: 'The transaction is being processed' };
  return {
    state: p.outcome.code === '0' ? 'SUCCESSFUL' : 'FAILED',
    resultCode: p.outcome.code,
    resultDesc: p.outcome.desc,
    amountCents: p.amountCents,
    receipt: p.receipt,
  };
}

/** The body Safaricom would POST to our callback URL for this request. */
function simulateCallback(providerRequestId, overrides = {}) {
  const p = pending.get(providerRequestId) || {
    amountCents: 100,
    phone: '+254700000000',
    outcome: { code: '0', desc: 'ok' },
  };
  const outcome = p.outcome || { code: '1037', desc: 'DS timeout user cannot be reached' };
  const ok = outcome.code === '0';
  return {
    Body: {
      stkCallback: {
        MerchantRequestID: 'SIM',
        CheckoutRequestID: providerRequestId,
        ResultCode: Number(overrides.resultCode ?? outcome.code),
        ResultDesc: overrides.resultDesc ?? outcome.desc,
        ...(ok && overrides.resultCode === undefined
          ? {
              CallbackMetadata: {
                Item: [
                  { Name: 'Amount', Value: (overrides.amountCents ?? p.amountCents) / 100 },
                  { Name: 'MpesaReceiptNumber', Value: overrides.receipt ?? p.receipt },
                  { Name: 'TransactionDate', Value: 20260101120000 },
                  { Name: 'PhoneNumber', Value: Number(String(p.phone).replace('+', '')) },
                ],
              },
            }
          : {}),
      },
    },
  };
}

/** Business-to-customer payout (refunds, withdrawals): completes immediately. */
async function payout({ amountCents, phone }) {
  const tail = String(phone).slice(-4);
  if (tail === '0002') return { state: 'FAILED', resultDesc: 'Simulated payout failure', providerReference: null };
  return {
    state: 'COMPLETED',
    conversationId: `SIM-B2C-${randomUUID()}`,
    providerReference: `SIMB2C${randomBytes(4).toString('hex').toUpperCase()}`,
    amountCents,
  };
}

module.exports = { name: 'simulated', initiate, query, payout, simulateCallback, _pending: pending };
