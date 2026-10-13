'use strict';

/**
 * Customer payments by M-Pesa (Section 23, business rule 20).
 *
 *   1. The customer asks to pay an order: an STK prompt is sent to their phone.
 *   2. Safaricom calls our secret callback URL with the result.
 *   3. The result is VERIFIED server-to-server (STK Query) and the amount checked
 *      before the order is marked paid. Nothing the app says about a payment is trusted.
 *   4. If the callback never arrives, a reconciliation job asks Safaricom directly.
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
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const { maskPhone } = require('../utils/phone');

function view(p) {
  return {
    paymentId: p.id,
    orderId: p.order_id,
    status: p.status,
    amountCents: p.amount_cents,
    currency: p.currency,
    phone: maskPhone(p.phone_e164),
    receipt: p.status === 'SUCCESSFUL' ? p.provider_receipt : null,
    failureReason: p.failure_reason,
    initiatedAt: p.initiated_at,
    confirmedAt: p.confirmed_at,
  };
}

// -----------------------------------------------------------------------------
// Start a payment
// -----------------------------------------------------------------------------

async function initiateStk(customerId, { orderId, phone }) {
  const payment = await db.withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT o.*, u.phone_e164 AS customer_phone FROM orders o JOIN users u ON u.id = o.customer_id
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
        {
          details: { paymentId: inFlight[0].id },
        },
      );
    }

    const { rows: created } = await c.query(
      `INSERT INTO payments (order_id, provider, amount_cents, status, phone_e164)
       VALUES ($1, 'MPESA', $2, 'PENDING', $3) RETURNING *`,
      [orderId, order.total_cents, phone || order.customer_phone],
    );
    // Give the customer time to find their phone and enter the PIN.
    const windowSeconds = Number(await settings.get('payments.prompt_window_seconds', c));
    await c.query(
      `UPDATE orders SET payment_due_at = greatest(payment_due_at, now() + make_interval(secs => $2)) WHERE id = $1`,
      [orderId, windowSeconds],
    );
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

// -----------------------------------------------------------------------------
// Confirm / fail (inside a transaction)
// -----------------------------------------------------------------------------

/**
 * Records a VERIFIED successful payment: escrow journal, then the order is marked
 * paid. If the order expired meanwhile, the money is still accounted for and a
 * full refund is created automatically. Idempotent.
 */
async function confirmPayment(c, paymentId, { receipt, resultCode }) {
  const { rows } = await c.query(
    `SELECT p.*, o.status AS order_status, o.order_number, o.customer_id
       FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.id = $1 FOR UPDATE OF p, o`,
    [paymentId],
  );
  const p = rows[0];
  if (!p || p.status === 'SUCCESSFUL') return false;

  await c.query(
    `UPDATE payments SET status = 'SUCCESSFUL', provider_receipt = $2, provider_result_code = $3, confirmed_at = now(),
            failure_reason = NULL, failed_at = NULL
      WHERE id = $1`,
    [p.id, receipt, resultCode ?? '0'],
  );
  const [clearing, escrow] = [
    await ledger.systemWallet(c, 'PAYMENT_CLEARING'),
    await ledger.systemWallet(c, 'ORDER_ESCROW'),
  ];
  await ledger.postJournal(
    c,
    [
      ledger.debit(clearing, p.amount_cents, 'CUSTOMER_PAYMENT', { description: 'M-Pesa payment received' }),
      ledger.credit(escrow, p.amount_cents, 'CUSTOMER_PAYMENT', { description: `Held for order ${p.order_number}` }),
    ],
    { reference: receipt, orderId: p.order_id, paymentId: p.id },
  );

  if (p.order_status === 'PENDING_PAYMENT') {
    await orders.markPaid(c, p.order_id, { reference: receipt });
    return true;
  }

  // The money arrived after the order had expired or been cancelled: give it back.
  const { rows: refund } = await c.query(
    `INSERT INTO refunds (payment_id, amount_cents, reason, status, kind, phone_e164)
     VALUES ($1, $2, $3, 'PENDING', 'MANUAL', $4) RETURNING id`,
    [
      p.id,
      p.amount_cents,
      `Payment arrived after order ${p.order_number} was ${p.order_status.toLowerCase()}`,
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
  await notifications.notifyUser(c, p.customer_id, {
    app: 'CUSTOMER',
    type: 'LATE_PAYMENT_REFUND',
    title: 'Payment will be refunded',
    body: `Your payment for order ${p.order_number} arrived after the order expired. It will be returned to your M-Pesa.`,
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

async function reconcileOne(paymentId) {
  const { rows } = await db.query(
    `SELECT p.*, o.payment_due_at FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.id = $1`,
    [paymentId],
  );
  const p = rows[0];
  if (!p || p.status !== 'INITIATED' || !p.provider_request_id) return p ? p.status : null;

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
  if (rows[0].status === 'INITIATED' && rows[0].initiated_at < new Date(Date.now() - 10_000))
    await reconcileOne(paymentId);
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
      `SELECT id FROM refunds WHERE provider_conversation_id = $1 AND status = 'PROCESSING'`,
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
  confirmPayment,
  failPayment,
  authoriseCallback,
  handleCallback,
  reconcileOne,
  reconcilePending,
  statusForCustomer,
  view,
};
