'use strict';

/**
 * Payment provider selection (Section 23: "use a proper payment abstraction layer
 * so payment providers can be added later"). Every provider implements:
 *
 *   initiate({ amountCents, phone, reference, description })
 *       -> { providerRequestId, merchantRequestId, customerMessage }
 *   query(providerRequestId)
 *       -> { state: 'SUCCESSFUL' | 'FAILED' | 'PENDING' | 'UNKNOWN', resultCode, resultDesc }
 *   payout({ amountCents, phone, remarks })
 *       -> { state: 'COMPLETED' | 'PROCESSING' | 'FAILED', providerReference?, conversationId? }
 *
 * The callback body format is the same for both (Daraja's), parsed by mpesa.parseCallback.
 */

const config = require('../../config');
const simulated = require('./simulated');
const mpesa = require('./mpesa');

function provider() {
  return config.payments.provider === 'mpesa' ? mpesa : simulated;
}

module.exports = {
  provider,
  parseCallback: mpesa.parseCallback,
  parseB2cResult: mpesa.parseB2cResult,
  simulated,
};
