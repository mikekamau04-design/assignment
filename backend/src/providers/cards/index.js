'use strict';

/**
 * Card payment provider selection (Visa, Mastercard). Every provider implements:
 *
 *   initiate({ txRef, amountCents, customer: { email, name, phone }, redirectUrl, description })
 *       -> { checkoutUrl }                         the provider's secure card page
 *   verify(txRef)
 *       -> { state: 'SUCCESSFUL' | 'FAILED' | 'PENDING' | 'UNKNOWN', amountCents, currency,
 *            transactionId, receipt, cardBrand, cardLast4, feeCents, resultCode, resultDesc }
 *   refund({ transactionId, amountCents })     back to the same card
 *       -> { state: 'COMPLETED' | 'PROCESSING' | 'FAILED', providerReference?, conversationId? }
 *   refundStatus(conversationId)               same result shape
 *   webhookAuthentic(headers) / parseWebhook(body)
 */

const config = require('../../config');
const simulated = require('./simulated');
const flutterwave = require('./flutterwave');

function provider() {
  return config.payments.cards.provider === 'flutterwave' ? flutterwave : simulated;
}

const enabled = () => config.payments.cards.enabled;

module.exports = { provider, enabled, simulated };
