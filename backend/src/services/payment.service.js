'use strict';

/**
 * Customer payments (Section 23, business rule 20): M-Pesa, and Visa/Mastercard cards (UPDATE-5).
 *
 * M-Pesa:
 *   1. The customer asks to pay an order: an STK prompt is sent to their phone.
 *   2. Safaricom calls our secret callback URL with the result.
 *   3. The result is VERIFIED server-to-server (STK Query) and the amount checked
 *      before the order is marked paid. Nothing the app says about a payment is trusted.
 *   4. If the callback never arrives, a reconciliation job asks Safaricom directly.
 *
 * Cards (Flutterwave):
 *   1. The app gets a link to Flutterwave's secure card page (AfriCart never sees card numbers).
 *   2. Flutterwave sends the customer back to our return page and calls our webhook (secret hash).
 *   3. Either way, the payment is VERIFIED with Flutterwave (status, amount, currency) before
 *      the order is marked paid; reconciliation asks again if neither arrives.
 *   4. The card fee is AfriCart's expense (PAYMENT_FEES); refunds go back to the card.
 *
 * A confirmed payment is held in escrow (ledger) until delivery; see settlement.service.
 */

const crypto = require('node:crypto');
const db = require('../config/database');
const config = require('../config');
const settings = require('./settings.service');
const ledger = require('./ledger.service');
const orders = require('./order.service');
const notifications = require('./notification.service');
const securityEvents = require('./securityEvent.service');
const payments = require('../providers/payments');
const cards = require('../providers/cards');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const { maskPhone } = require('../utils/phone');

const isCard = (p) => p.method === 'CARD';
const BRANDS = { VISA: 'Visa', MASTERCARD: 'Mastercard', AMEX: 'American Express', VERVE: 'Verve' };

/** "Visa •••• 4242" (only the brand and last four digits are ever known). */
function cardLabel(p) {
  if (!p.card_brand && !p.card_last4) return null;
  const brand = BRANDS[p.card_brand] || (p.card_brand ? p.card_brand[0] + p.card_brand.slice(1).toLowerCase() : 'Card');
  return p.card_last4 ? `${brand} •••• ${p.card_last4}` : brand;
}

function view(p) {
  return {
    paymentId: p.id,
    orderId: p.order_id,
    method: isCard(p) ? 'CARD' : 'MPESA',
    status: p.status,
    amountCents: p.amount_cents,
    currency: p.currency,
    phone: p.phone_e164 ? maskPhone(p.phone_e164) : null,
    card: isCard(p) ? cardLabel(p) : null,
    // The secure card page, while the payment can still be finished there.
    checkoutUrl: isCard(p) && p.status === 'INITIATED' ? p.checkout_url : null,
    receipt: p.status === 'SUCCESSFUL' ? p.provider_receipt : null,
    failureReason: p.failure_reason,
    initiatedAt: p.initiated_at,
    confirmedAt: p.confirmed_at,
  };
}

/** Which ways of paying the app should offer. */
function methods() {
  return {
    mpesa: { enabled: true },
    card: { enabled: cards.enabled(), brands: cards.enabled() ? ['VISA', 'MASTERCARD'] : [] },
  };
}

/**
 * A card page left open is replaced when the customer starts another payment: it is
 * checked with the provider first (it may have been paid meanwhile), then closed. If the
 * old page is still paid later, that money is refunded automatically (see confirmPayment).
 */
async function replaceOpenCardPayments(orderId) {
  const { rows } = await db.query(
    `SELECT id FROM payments WHERE order_id = $1 AND method = 'CARD' AND status IN ('PENDING', 'INITIATED')`,
    [orderId],
  );
  for (const { id } of rows) {
    if ((await reconcileOne(id, { force: true })) !== 'INITIATED') continue;
    await db.withTransaction((c) =>
      failPayment(c, id, { resultCode: 'REPLACED', resultDesc: 'Replaced by a new payment attempt' }),
    );
  }
}

/** Locks an order the customer may pay now (inside a transaction). */
async function lockPayableOrder(c, customerId, orderId) {
  const { rows } = await c.query(
    `SELECT o.*, u.phone_e164 AS customer_phone, u.email AS customer_email, u.full_name AS customer_name
       FROM orders o JOIN users u ON u.id = o.customer_id
      WHERE o.id = $1 AND o.customer_id = $2 FOR UPDATE OF o`,
    [orderId, customerId],
  );
  const order = rows[0];
  if (!order) throw new AppError('NOT_FOUND', 'Order not found.');
  if (order.status !== 'PENDING_PAYMENT')
    throw new AppError('PAYMENT_NOT_ALLOWED', `This order is ${order.status} and cannot be paid.`);
  if (new Date(order.payment_due_at) <= new Date()) {
    throw new AppError('PAYMENT_NOT_ALLOWED', 'The time to pay this order has passed. Please place the order again.');
  }
  const { rows: inFlight } = await c.query(
    `SELECT id FROM payments WHERE order_id = $1 AND status IN ('PENDING', 'INITIATED')`,
    [orderId],
  );
  if (inFlight.length) {
    throw new AppError(
      'PAYMENT_IN_PROGRESS',
      'A payment prompt was already sent to your phone. Enter your M-Pesa PIN, or wait for it to expire.',
      { details: { paymentId: inFlight[0].id } },
    );
  }
  return order;
}

/** Holds the order at least `seconds` from now so the customer can finish paying. */
async function holdOrder(c, orderId, seconds) {
  await c.query(
    `UPDATE orders SET payment_due_at = greatest(payment_due_at, now() + make_interval(secs => $2)) WHERE id = $1`,
    [orderId, seconds],
  );
}

// -----------------------------------------------------------------------------
// Start a payment
// -----------------------------------------------------------------------------

async function initiateStk(customerId, { orderId, phone }) {
  await replaceOpenCardPayments(orderId);
  const payment = await db.withTransaction(async (c) => {
    const order = await lockPayableOrder(c, customerId, orderId);
    const payer = phone || order.customer_phone;
    if (!payer) throw new AppError('PHONE_REQUIRED', 'Enter the M-Pesa number to pay from.');
    const { rows: created } = await c.query(
      `INSERT INTO payments (order_id, provider, method, amount_cents, status, phone_e164)
       VALUES ($1, 'MPESA', 'STK_PUSH', $2, 'PENDING', $3) RETURNING *`,
      [orderId, order.total_cents, payer],
    );
    // Give the customer time to find their phone and enter the PIN.
    await holdOrder(c, orderId, Number(await settings.get('payments.prompt_window_seconds', c)));
    return { ...created[0], order_number: order.order_number };
  });

  let sent;
  try {
    sent = await payments.provider().initiate({
      amountCents: payment.amount_cents,
      phone: payment.phone_e164,
      reference: payment.order_number,
      description: 'AfriCart order',
    });
  } catch (err) {
    logger.error({ err, paymentId: payment.id }, 'M-Pesa STK push failed');
    await db.query(`UPDATE payments SET status = 'FAILED', failed_at = now(), failure_reason = $2 WHERE id = $1`, [
      payment.id,
      'Could not reach M-Pesa',
    ]);
    throw new AppError('PAYMENT_PROVIDER_ERROR');
  }

  const { rows } = await db.query(
    `UPDATE payments SET status = 'INITIATED', initiated_at = now(), provider_request_id = $2, provider_merchant_request_id = $3
      WHERE id = $1 RETURNING *`,
    [payment.id, sent.providerRequestId, sent.merchantRequestId],
  );
  await db.query(`UPDATE orders SET payment_status = 'INITIATED' WHERE id = $1 AND status = 'PENDING_PAYMENT'`, [
    payment.order_id,
  ]);
  return view(rows[0]);
}

/**
 * Starts a card payment: returns the link to the provider's secure card page. The app
 * opens it, then waits for the server (the payment is verified with the provider).
 */
async function initiateCard(customerId, { orderId }) {
  if (!cards.enabled())
    throw new AppError(
      'PAYMENT_METHOD_UNAVAILABLE',
      'Card payments are not available right now. Please pay with M-Pesa.',
    );
  await replaceOpenCardPayments(orderId);
  const payment = await db.withTransaction(async (c) => {
    const order = await lockPayableOrder(c, customerId, orderId);
    if (!order.customer_email) {
      throw new AppError(
        'EMAIL_REQUIRED',
        'Add an email address to your account to pay by card (the card company sends the receipt there).',
      );
    }
    const { rows: created } = await c.query(
      `INSERT INTO payments (order_id, provider, method, amount_cents, status)
       VALUES ($1, 'FLUTTERWAVE', 'CARD', $2, 'PENDING') RETURNING *`,
      [orderId, order.total_cents],
    );
    // Typing the card and the bank's 3-D Secure check take longer than an M-Pesa PIN.
    await holdOrder(c, orderId, Number(await settings.get('payments.card_window_seconds', c)));
    return { ...created[0], order_number: order.order_number, order };
  });

  let started;
  try {
    started = await cards.provider().initiate({
      txRef: payment.id,
      amountCents: payment.amount_cents,
      customer: {
        email: payment.order.customer_email,
        name: payment.order.customer_name,
        phone: payment.order.customer_phone,
      },
      redirectUrl: `${config.payments.publicApiBaseUrl}/api/v1/payments/card/return`,
      description: `AfriCart order ${payment.order_number}`,
    });
  } catch (err) {
    logger.error({ err, paymentId: payment.id }, 'Card payment could not be started');
    await db.query(`UPDATE payments SET status = 'FAILED', failed_at = now(), failure_reason = $2 WHERE id = $1`, [
      payment.id,
      'Could not reach the card payment service',
    ]);
    throw new AppError(
      'PAYMENT_PROVIDER_ERROR',
      'The card payment service could not start the payment. Please try again, or pay with M-Pesa.',
    );
  }

  const { rows } = await db.query(
    `UPDATE payments SET status = 'INITIATED', initiated_at = now(), provider_request_id = $2, checkout_url = $3
      WHERE id = $1 RETURNING *`,
    [payment.id, payment.id, started.checkoutUrl],
  );
  await db.query(`UPDATE orders SET payment_status = 'INITIATED' WHERE id = $1 AND status = 'PENDING_PAYMENT'`, [
    payment.order_id,
  ]);
  return view(rows[0]);
}

// -----------------------------------------------------------------------------
// Confirm / fail (inside a transaction)
// -----------------------------------------------------------------------------

/**
 * Records a VERIFIED successful payment: escrow journal, then the order is marked
 * paid. If the order expired meanwhile, the money is still accounted for and a
 * full refund is created automatically. Idempotent.
 */
async function confirmPayment(c, paymentId, { receipt, resultCode, card = null }) {
  const { rows } = await c.query(
    `SELECT p.*, o.status AS order_status, o.order_number, o.customer_id
       FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.id = $1 FOR UPDATE OF p, o`,
    [paymentId],
  );
  const p = rows[0];
  if (!p || ['SUCCESSFUL', 'DUPLICATE', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(p.status)) return false;

  // Paid twice (e.g. an old card page paid after the customer switched to M-Pesa):
  // the order keeps its first payment and this money goes back in full.
  const { rows: other } = await c.query(
    `SELECT 1 FROM payments WHERE order_id = $1 AND id <> $2 AND status IN ('SUCCESSFUL', 'PARTIALLY_REFUNDED', 'REFUNDED')`,
    [p.order_id, p.id],
  );
  const duplicate = other.length > 0;

  await c.query(
    `UPDATE payments SET status = $4, provider_receipt = $2, provider_result_code = $3, confirmed_at = now(),
            failure_reason = NULL, failed_at = NULL,
            provider_transaction_id = coalesce($5, provider_transaction_id), card_brand = coalesce($6, card_brand),
            card_last4 = coalesce($7, card_last4), fee_cents = coalesce($8, fee_cents)
      WHERE id = $1`,
    [
      p.id,
      receipt,
      resultCode ?? '0',
      duplicate ? 'DUPLICATE' : 'SUCCESSFUL',
      card?.transactionId ?? null,
      card?.brand ?? null,
      card?.last4 ?? null,
      card?.feeCents ?? null,
    ],
  );
  const [clearing, escrow] = [
    await ledger.systemWallet(c, 'PAYMENT_CLEARING'),
    await ledger.systemWallet(c, 'ORDER_ESCROW'),
  ];
  const how = isCard(p) ? 'Card' : 'M-Pesa';
  await ledger.postJournal(
    c,
    [
      ledger.debit(clearing, p.amount_cents, 'CUSTOMER_PAYMENT', { description: `${how} payment received` }),
      ledger.credit(escrow, p.amount_cents, 'CUSTOMER_PAYMENT', { description: `Held for order ${p.order_number}` }),
    ],
    { reference: receipt, orderId: p.order_id, paymentId: p.id },
  );
  // The card company keeps its fee; AfriCart bears it (the order's money stays whole).
  if (card?.feeCents > 0) {
    await ledger.postJournal(
      c,
      [
        ledger.debit(await ledger.systemWallet(c, 'PAYMENT_FEES'), card.feeCents, 'PAYMENT_CHARGE', {
          description: 'Card payment fee (paid by AfriCart)',
        }),
        ledger.credit(clearing, card.feeCents, 'PAYMENT_CHARGE', { description: 'Kept by the card company' }),
      ],
      { reference: `FEE-${receipt}`, orderId: p.order_id, paymentId: p.id },
    );
  }

  if (p.order_status === 'PENDING_PAYMENT' && !duplicate) {
    await orders.markPaid(c, p.order_id, { reference: receipt });
    return true;
  }

  // The money arrived after the order had expired or been cancelled, or the order was
  // already paid another way: give it back (to the card or M-Pesa it came from).
  const { rows: refund } = await c.query(
    `INSERT INTO refunds (payment_id, amount_cents, reason, status, kind, phone_e164)
     VALUES ($1, $2, $3, 'PENDING', 'MANUAL', $4) RETURNING id`,
    [
      p.id,
      p.amount_cents,
      duplicate
        ? `Order ${p.order_number} was already paid: second payment returned`
        : `Payment arrived after order ${p.order_number} was ${p.order_status.toLowerCase()}`,
      p.phone_e164,
    ],
  );
  await ledger.postJournal(
    c,
    [
      ledger.debit(escrow, p.amount_cents, 'REFUND'),
      ledger.credit(await ledger.systemWallet(c, 'CUSTOMER_REFUNDS'), p.amount_cents, 'REFUND'),
    ],
    { reference: `REFUND-${receipt}`, orderId: p.order_id, paymentId: p.id, refundId: refund[0].id },
  );
  const back = isCard(p) ? 'your card' : 'your M-Pesa';
  await notifications.notifyUser(c, p.customer_id, {
    app: 'CUSTOMER',
    type: 'LATE_PAYMENT_REFUND',
    title: 'Payment will be refunded',
    body: duplicate
      ? `Order ${p.order_number} was paid twice. The second payment will be returned to ${back}.`
      : `Your payment for order ${p.order_number} arrived after the order expired. It will be returned to ${back}.`,
    data: { orderId: p.order_id },
  });
  return true;
}

async function failPayment(c, paymentId, { resultCode, resultDesc }) {
  const { rows } = await c.query(
    `UPDATE payments SET status = 'FAILED', failed_at = now(), provider_result_code = $2, failure_reason = $3
      WHERE id = $1 AND status IN ('PENDING', 'INITIATED') RETURNING order_id`,
    [paymentId, resultCode, resultDesc],
  );
  if (rows[0]) {
    // The customer can try again while the order is still waiting for payment.
    await c.query(`UPDATE orders SET payment_status = 'FAILED' WHERE id = $1 AND status = 'PENDING_PAYMENT'`, [
      rows[0].order_id,
    ]);
  }
}

/** The receipt number from the latest successful callback for this request, if one arrived. */
async function callbackReceipt(q, providerRequestId) {
  const { rows } = await q.query(
    `SELECT payload FROM payment_callbacks WHERE provider_request_id = $1 ORDER BY id DESC LIMIT 5`,
    [providerRequestId],
  );
  for (const r of rows) {
    const parsed = payments.parseCallback(r.payload);
    if (parsed && parsed.resultCode === '0' && parsed.receipt) return parsed.receipt;
  }
  return null;
}

// -----------------------------------------------------------------------------
// Safaricom callback
// -----------------------------------------------------------------------------

function tokenMatches(given) {
  const expected = Buffer.from(String(config.payments.callbackToken || ''));
  const actual = Buffer.from(String(given || ''));
  return expected.length > 0 && expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

/** Is this request allowed to deliver a callback? (secret URL token + optional IP allow-list) */
async function authoriseCallback(token, ctx) {
  const ipAllowed =
    !config.payments.callbackIps.length || config.payments.callbackIps.includes(String(ctx.ip).replace(/^::ffff:/, ''));
  if (tokenMatches(token) && ipAllowed) return true;
  await securityEvents.record({
    type: 'FORGED_PAYMENT_CALLBACK',
    severity: 'HIGH',
    classification: 'POTENTIAL_THREAT',
    ctx,
    description: tokenMatches(token)
      ? 'A payment callback came from an IP address that is not on the allow-list.'
      : 'A request tried to deliver a payment callback without the secret callback token.',
    actionTaken: 'REJECTED',
  });
  return false;
}

async function handleCallback(body, ctx) {
  const parsed = payments.parseCallback(body);
  const { rows: stored } = await db.query(
    `INSERT INTO payment_callbacks (provider, provider_request_id, payload, source_ip) VALUES ('MPESA', $1, $2, $3) RETURNING id`,
    [parsed ? parsed.providerRequestId : null, body || {}, ctx.ip || null],
  );
  const callbackId = stored[0].id;
  const finish = (error) =>
    db.query('UPDATE payment_callbacks SET processed_at = now(), processing_error = $2 WHERE id = $1', [
      callbackId,
      error ?? null,
    ]);

  if (!parsed) return finish('Not an STK callback');
  const { rows } = await db.query('SELECT * FROM payments WHERE provider_request_id = $1', [parsed.providerRequestId]);
  const payment = rows[0];
  if (!payment) return finish('Unknown CheckoutRequestID');

  if (parsed.resultCode !== '0') {
    await db.withTransaction((c) => failPayment(c, payment.id, parsed));
    return finish(null);
  }

  // Success is only believed after asking Safaricom directly and checking the amount.
  if (parsed.amountCents !== null && parsed.amountCents !== payment.amount_cents) {
    await securityEvents.record({
      type: 'PAYMENT_AMOUNT_MISMATCH',
      severity: 'HIGH',
      classification: 'POTENTIAL_THREAT',
      ctx,
      description: `Callback amount ${parsed.amountCents} does not match the expected ${payment.amount_cents} cents.`,
      metadata: { paymentId: payment.id, providerRequestId: parsed.providerRequestId },
      actionTaken: 'PAYMENT_NOT_CONFIRMED',
    });
    return finish('Amount mismatch - not confirmed');
  }
  const verified = await payments.provider().query(parsed.providerRequestId);
  if (verified.state === 'SUCCESSFUL') {
    await db.withTransaction((c) =>
      confirmPayment(c, payment.id, { receipt: parsed.receipt || `STKQ-${parsed.providerRequestId}`, resultCode: '0' }),
    );
    return finish(null);
  }
  if (verified.state === 'FAILED') {
    await db.withTransaction((c) => failPayment(c, payment.id, verified));
    return finish('Callback said success but verification said failed');
  }
  return finish('Not yet confirmed by M-Pesa; reconciliation will retry');
}

// -----------------------------------------------------------------------------
// Reconciliation (when a callback is late or lost)
// -----------------------------------------------------------------------------

async function reconcileOne(paymentId, { force = false } = {}) {
  const { rows } = await db.query(
    `SELECT p.*, o.payment_due_at FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.id = $1`,
    [paymentId],
  );
  const p = rows[0];
  if (!p || p.status !== 'INITIATED' || !p.provider_request_id) return p ? p.status : null;
  if (isCard(p)) return reconcileCard(p, { force });

  let verified;
  try {
    verified = await payments.provider().query(p.provider_request_id);
  } catch (err) {
    logger.warn({ err, paymentId }, 'Payment status query failed; will retry');
    return p.status;
  }
  await db.query('UPDATE payments SET last_checked_at = now() WHERE id = $1', [p.id]);

  if (verified.state === 'SUCCESSFUL') {
    const receipt =
      (await callbackReceipt(db, p.provider_request_id)) || verified.receipt || `STKQ-${p.provider_request_id}`;
    await db.withTransaction((c) => confirmPayment(c, p.id, { receipt, resultCode: verified.resultCode }));
    return 'SUCCESSFUL';
  }
  if (verified.state === 'FAILED') {
    await db.withTransaction((c) => failPayment(c, p.id, verified));
    return 'FAILED';
  }
  // Still nothing well after the payment window closed: treat it as abandoned.
  if (new Date(p.payment_due_at).getTime() < Date.now() - 2 * 60 * 1000) {
    await db.withTransaction((c) =>
      failPayment(c, p.id, { resultCode: 'TIMEOUT', resultDesc: 'No confirmation from M-Pesa in time' }),
    );
    return 'FAILED';
  }
  return 'INITIATED';
}

// -----------------------------------------------------------------------------
// Cards: verification with the provider
// -----------------------------------------------------------------------------

/**
 * Asks the card provider for the truth and records it. Success needs the provider to
 * say "successful" for OUR reference, in KES, for exactly the order's amount.
 * Returns the payment status afterwards.
 */
async function settleCard(p, ctx = {}) {
  let verified;
  try {
    verified = await cards.provider().verify(p.provider_request_id);
  } catch (err) {
    logger.warn({ err, paymentId: p.id }, 'Card payment verification failed; will retry');
    return p.status;
  }
  await db.query('UPDATE payments SET last_checked_at = now() WHERE id = $1', [p.id]);

  if (verified.state === 'SUCCESSFUL') {
    const wrong =
      verified.amountCents !== p.amount_cents ||
      verified.currency !== 'KES' ||
      (verified.txRef && verified.txRef !== p.provider_request_id);
    if (wrong) {
      await securityEvents.record({
        type: 'PAYMENT_AMOUNT_MISMATCH',
        severity: 'HIGH',
        classification: 'POTENTIAL_THREAT',
        ctx,
        description: `Card payment verified as ${verified.amountCents} ${verified.currency}, expected ${p.amount_cents} KES.`,
        metadata: { paymentId: p.id, transactionId: verified.transactionId },
        actionTaken: 'PAYMENT_NOT_CONFIRMED',
      });
      await db.withTransaction((c) =>
        failPayment(c, p.id, {
          resultCode: 'MISMATCH',
          resultDesc: 'The card payment did not match the order. AfriCart will check it.',
        }),
      );
      return 'FAILED';
    }
    await db.withTransaction((c) =>
      confirmPayment(c, p.id, {
        receipt: verified.receipt || `FLW-${verified.transactionId}`,
        resultCode: verified.resultCode,
        card: {
          transactionId: verified.transactionId,
          brand: verified.cardBrand,
          last4: verified.cardLast4,
          feeCents: verified.feeCents,
        },
      }),
    );
    const { rows } = await db.query('SELECT status FROM payments WHERE id = $1', [p.id]);
    return rows[0].status;
  }
  if (verified.state === 'FAILED') {
    await db.withTransaction((c) => failPayment(c, p.id, verified));
    return 'FAILED';
  }
  return p.status;
}

async function reconcileCard(p, { force = false } = {}) {
  const status = await settleCard(p);
  if (status !== 'INITIATED' || force) return status;
  // Card page never finished well after the payment window closed: treat it as abandoned.
  if (new Date(p.payment_due_at).getTime() < Date.now() - 2 * 60 * 1000) {
    await db.withTransaction((c) =>
      failPayment(c, p.id, { resultCode: 'TIMEOUT', resultDesc: 'The card payment was not finished in time' }),
    );
    return 'FAILED';
  }
  return 'INITIATED';
}

/**
 * Flutterwave webhook. Refused without the secret hash. Its content is only used to
 * find the payment: the result is always re-read from Flutterwave (settleCard).
 */
async function handleCardWebhook(body, headers, ctx) {
  const provider = cards.provider();
  if (!provider.webhookAuthentic(headers)) {
    await securityEvents.record({
      type: 'FORGED_PAYMENT_CALLBACK',
      severity: 'HIGH',
      classification: 'POTENTIAL_THREAT',
      ctx,
      description: 'A request tried to deliver a card payment webhook without the secret hash.',
      actionTaken: 'REJECTED',
    });
    return false;
  }
  const parsed = provider.parseWebhook(body);
  // Only the outcome is kept as evidence: webhooks also carry the customer's email and card details.
  const { rows: stored } = await db.query(
    `INSERT INTO payment_callbacks (provider, provider_request_id, payload, source_ip) VALUES ('FLUTTERWAVE', $1, $2, $3) RETURNING id`,
    [parsed ? parsed.txRef : null, parsed || { unrecognised: true }, ctx.ip || null],
  );
  const finish = (error) =>
    db.query('UPDATE payment_callbacks SET processed_at = now(), processing_error = $2 WHERE id = $1', [
      stored[0].id,
      error ?? null,
    ]);
  if (!parsed) {
    await finish('Not a charge webhook');
    return true;
  }
  const { rows } = await db.query(`SELECT * FROM payments WHERE provider_request_id = $1 AND method = 'CARD'`, [
    parsed.txRef,
  ]);
  if (!rows.length) {
    await finish('Unknown tx_ref');
    return true;
  }
  // A late success for a payment already closed (timed out or replaced) still counts:
  // the money is accounted for, and refunded if the order no longer needs it.
  const p = rows[0].status === 'FAILED' ? { ...rows[0], status: 'INITIATED' } : rows[0];
  if (!['INITIATED', 'PENDING'].includes(p.status)) {
    await finish(null);
    return true;
  }
  const status = await settleCard(p, ctx);
  await finish(status === 'INITIATED' ? 'Not yet confirmed by the card provider; reconciliation will retry' : null);
  return true;
}

/**
 * The page Flutterwave sends the customer back to (`?tx_ref=...`). Its query string is
 * not trusted: the payment is verified with Flutterwave, then the result is shown.
 */
async function cardReturn(txRef) {
  const { rows } = await db.query(
    `SELECT p.*, o.order_number FROM payments p JOIN orders o ON o.id = p.order_id
      WHERE p.provider_request_id = $1 AND p.method = 'CARD'`,
    [txRef],
  );
  if (!rows.length) return null;
  let status = rows[0].status;
  if (status === 'INITIATED') status = await settleCard(rows[0]);
  return { status, orderNumber: rows[0].order_number, amountCents: rows[0].amount_cents };
}

/** Job: check payments that are still waiting for a result. */
async function reconcilePending({ batch = 50 } = {}) {
  const { rows } = await db.query(
    `SELECT id FROM payments
      WHERE status = 'INITIATED' AND initiated_at < now() - interval '20 seconds'
        AND (last_checked_at IS NULL OR last_checked_at < now() - interval '20 seconds')
      ORDER BY initiated_at LIMIT $1`,
    [batch],
  );
  let changed = 0;
  for (const { id } of rows) if ((await reconcileOne(id)) !== 'INITIATED') changed += 1;
  return changed;
}

/** The app polls this while the customer enters their PIN; it also nudges reconciliation. */
async function statusForCustomer(customerId, paymentId) {
  const { rows } = await db.query(
    'SELECT p.* FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.id = $1 AND o.customer_id = $2',
    [paymentId, customerId],
  );
  if (!rows.length) throw new AppError('NOT_FOUND', 'Payment not found.');
  // Each poll may ask the provider, at most every 8 s per payment (the app polls every 3 s).
  const p = rows[0];
  const waitedLongEnough = p.initiated_at < new Date(Date.now() - (isCard(p) ? 3_000 : 10_000));
  const notJustChecked = !p.last_checked_at || p.last_checked_at < new Date(Date.now() - 8_000);
  if (p.status === 'INITIATED' && waitedLongEnough && notJustChecked) await reconcileOne(paymentId);
  const { rows: fresh } = await db.query('SELECT * FROM payments WHERE id = $1', [paymentId]);
  return view(fresh[0]);
}

// -----------------------------------------------------------------------------
// B2C payout results (refunds and withdrawals)
// -----------------------------------------------------------------------------

/**
 * Safaricom's final answer for a payout. `timedOut` = the queue-timeout URL was
 * called: the payout MAY still happen, so nothing is failed automatically; finance
 * is alerted to check it on the M-Pesa portal.
 */
async function handleB2cResult(body, ctx, { timedOut = false } = {}) {
  const settlement = require('./settlement.service');
  const wallets = require('./wallet.service');
  const parsed = payments.parseB2cResult(body);
  await db.query(
    `INSERT INTO payment_callbacks (provider, provider_request_id, payload, source_ip, processed_at, processing_error)
     VALUES ('MPESA', $1, $2, $3, now(), $4)`,
    [parsed ? parsed.conversationId : null, body || {}, ctx.ip || null, parsed ? null : 'Not a B2C result'],
  );
  if (!parsed || !parsed.conversationId) return;

  await db.withTransaction(async (c) => {
    const { rows: w } = await c.query(
      `SELECT id FROM withdrawals WHERE provider_conversation_id = $1 AND status = 'PROCESSING'`,
      [parsed.conversationId],
    );
    const { rows: r } = await c.query(
      `SELECT id FROM refunds WHERE provider_conversation_id = $1 AND status = 'PROCESSING' AND method = 'MPESA'`,
      [parsed.conversationId],
    );
    if (!w.length && !r.length) return;
    if (timedOut) {
      await notifications.notifyPermissionHolders(c, 'transactions.view', {
        type: 'PAYOUT_TIMEOUT',
        title: 'M-Pesa payout needs checking',
        body: `M-Pesa did not confirm payout ${parsed.conversationId} in time. Check it on the M-Pesa portal before retrying.`,
        data: { withdrawalId: w[0] ? w[0].id : null, refundId: r[0] ? r[0].id : null },
      });
      return;
    }
    const ok = parsed.resultCode === '0';
    if (w.length) {
      if (ok) await wallets.completeWithdrawal(c, w[0].id, { providerReference: parsed.providerReference });
      else await wallets.failWithdrawal(c, w[0].id, parsed.resultDesc || 'Payout failed');
    }
    if (r.length) {
      if (ok) await settlement.completeRefund(c, r[0].id, { providerReference: parsed.providerReference });
      else await settlement.failRefund(c, r[0].id, parsed.resultDesc || 'Payout failed');
    }
  });
}

module.exports = {
  handleB2cResult,
  initiateStk,
  initiateCard,
  handleCardWebhook,
  cardReturn,
  cardLabel,
  methods,
  confirmPayment,
  failPayment,
  authoriseCallback,
  handleCallback,
  reconcileOne,
  reconcilePending,
  statusForCustomer,
  view,
};
