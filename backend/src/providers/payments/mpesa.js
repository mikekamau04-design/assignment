'use strict';

/**
 * Safaricom M-Pesa (Daraja API): STK Push for customer payments, STK Query to
 * verify them, B2C for refunds and withdrawals.
 *   https://developer.safaricom.co.ke/APIs
 *
 * Payments are never trusted from the app (business rule 20): the callback is
 * accepted only on a secret URL, and is then verified with STK Query before an
 * order is marked paid.
 */

const config = require('../../config');
const logger = require('../../utils/logger');

const cfg = () => config.payments.mpesa;
let cachedToken = null;

async function request(path, { method = 'POST', body, auth } = {}) {
  const res = await fetch(`${cfg().baseUrl}${path}`, {
    method,
    headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' },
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
  if (!res.ok && !data.errorCode && !data.ResultCode) {
    const err = new Error(`M-Pesa responded with HTTP ${res.status}`);
    err.provider = data;
    throw err;
  }
  return data;
}

/** OAuth access token, cached until shortly before it expires. */
async function accessToken() {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value;
  const basic = Buffer.from(`${cfg().consumerKey}:${cfg().consumerSecret}`).toString('base64');
  const data = await request('/oauth/v1/generate?grant_type=client_credentials', {
    method: 'GET',
    auth: `Basic ${basic}`,
  });
  if (!data.access_token) throw new Error('M-Pesa did not return an access token (check the consumer key/secret)');
  cachedToken = { value: data.access_token, expiresAt: Date.now() + (Number(data.expires_in || 3599) - 60) * 1000 };
  return cachedToken.value;
}

/** YYYYMMDDHHmmss in Nairobi time, as Daraja expects. */
function timestamp(now = new Date()) {
  const eat = new Date(now.getTime() + 3 * 60 * 60 * 1000);
  return eat.toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

function stkPassword(ts) {
  return Buffer.from(`${cfg().shortcode}${cfg().passkey}${ts}`).toString('base64');
}

/** M-Pesa moves whole shillings only; never round money silently. */
function shillings(amountCents) {
  if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents % 100 !== 0) {
    throw new Error(`M-Pesa amounts must be whole shillings (got ${amountCents} cents)`);
  }
  return amountCents / 100;
}

const msisdn = (e164) => String(e164).replace(/^\+/, '');

function callbackUrl(kind) {
  return `${config.payments.publicApiBaseUrl}/api/v1/payments/mpesa/${kind}/${config.payments.callbackToken}`;
}

async function initiate({ amountCents, phone, reference, description }) {
  const amount = shillings(amountCents);
  const ts = timestamp();
  const data = await request('/mpesa/stkpush/v1/processrequest', {
    auth: `Bearer ${await accessToken()}`,
    body: {
      BusinessShortCode: cfg().shortcode,
      Password: stkPassword(ts),
      Timestamp: ts,
      TransactionType: cfg().transactionType,
      Amount: amount,
      PartyA: msisdn(phone),
      PartyB: cfg().partyB,
      PhoneNumber: msisdn(phone),
      CallBackURL: callbackUrl('callback'),
      AccountReference: String(reference).slice(0, 12),
      TransactionDesc: String(description || 'AfriCart').slice(0, 13),
    },
  });
  if (data.ResponseCode !== '0') {
    const err = new Error(data.errorMessage || data.ResponseDescription || 'M-Pesa rejected the payment request');
    err.provider = data;
    throw err;
  }
  return {
    providerRequestId: data.CheckoutRequestID,
    merchantRequestId: data.MerchantRequestID,
    customerMessage: data.CustomerMessage,
  };
}

/** Server-to-server status check (the authority for "was this paid?"). */
async function query(providerRequestId) {
  const ts = timestamp();
  const data = await request('/mpesa/stkpushquery/v1/query', {
    auth: `Bearer ${await accessToken()}`,
    body: {
      BusinessShortCode: cfg().shortcode,
      Password: stkPassword(ts),
      Timestamp: ts,
      CheckoutRequestID: providerRequestId,
    },
  });
  // Still waiting for the customer: Daraja answers with an error code instead of a ResultCode.
  if (data.errorCode === '500.001.1001' || data.ResultCode === undefined) {
    return { state: 'PENDING', resultCode: null, resultDesc: data.errorMessage || 'Being processed' };
  }
  const code = String(data.ResultCode);
  return { state: code === '0' ? 'SUCCESSFUL' : 'FAILED', resultCode: code, resultDesc: data.ResultDesc };
}

/** Reads the STK callback body Safaricom posts to us. */
function parseCallback(body) {
  const cb = body && body.Body && body.Body.stkCallback;
  if (!cb || !cb.CheckoutRequestID) return null;
  const items = Object.fromEntries(
    ((cb.CallbackMetadata && cb.CallbackMetadata.Item) || []).map((i) => [i.Name, i.Value]),
  );
  return {
    providerRequestId: cb.CheckoutRequestID,
    resultCode: String(cb.ResultCode),
    resultDesc: cb.ResultDesc,
    amountCents: items.Amount !== undefined ? Math.round(Number(items.Amount) * 100) : null,
    receipt: items.MpesaReceiptNumber || null,
    phone: items.PhoneNumber ? `+${items.PhoneNumber}` : null,
  };
}

/** B2C payout. The final result arrives later on the b2c-result callback. */
async function payout({ amountCents, phone, remarks }) {
  const amount = shillings(amountCents);
  if (!cfg().b2cShortcode || !cfg().b2cInitiatorName || !cfg().b2cSecurityCredential) {
    throw new Error(
      'M-Pesa B2C is not configured (MPESA_B2C_SHORTCODE, MPESA_B2C_INITIATOR_NAME, MPESA_B2C_SECURITY_CREDENTIAL)',
    );
  }
  const data = await request('/mpesa/b2c/v1/paymentrequest', {
    auth: `Bearer ${await accessToken()}`,
    body: {
      InitiatorName: cfg().b2cInitiatorName,
      SecurityCredential: cfg().b2cSecurityCredential,
      CommandID: 'BusinessPayment',
      Amount: amount,
      PartyA: cfg().b2cShortcode,
      PartyB: msisdn(phone),
      Remarks: String(remarks || 'AfriCart payout').slice(0, 100),
      QueueTimeOutURL: callbackUrl('b2c-timeout'),
      ResultURL: callbackUrl('b2c-result'),
      Occasion: 'AfriCart',
    },
  });
  if (data.ResponseCode !== '0') {
    logger.warn({ provider: data }, 'M-Pesa B2C request rejected');
    return { state: 'FAILED', resultDesc: data.errorMessage || data.ResponseDescription || 'Payout rejected' };
  }
  return {
    state: 'PROCESSING',
    conversationId: data.ConversationID,
    originatorConversationId: data.OriginatorConversationID,
  };
}

/** Reads the B2C result body. */
function parseB2cResult(body) {
  const r = body && body.Result;
  if (!r) return null;
  return {
    conversationId: r.ConversationID,
    resultCode: String(r.ResultCode),
    resultDesc: r.ResultDesc,
    providerReference: r.TransactionID || null,
  };
}

module.exports = { name: 'mpesa', initiate, query, parseCallback, payout, parseB2cResult, timestamp };
