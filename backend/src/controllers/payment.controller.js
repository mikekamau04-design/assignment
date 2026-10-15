'use strict';

const db = require('../config/database');
const config = require('../config');
const paymentsService = require('../services/payment.service');
const wallets = require('../services/wallet.service');
const finance = require('../services/financeAdmin.service');
const orders = require('../services/order.service');
const providers = require('../providers/payments');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const { sendSuccess } = require('../utils/response');
const { requestContext } = require('../utils/requestContext');
const cardPage = require('./cardPage');
const cardProviders = require('../providers/cards');

// ---- Customer app ---------------------------------------------------------------
async function stkPush(req, res) {
  const payment = await paymentsService.initiateStk(req.auth.userId, req.valid.body);
  return sendSuccess(res, payment, {
    statusCode: 201,
    message: 'Check your phone and enter your M-Pesa PIN to pay.',
  });
}

async function card(req, res) {
  const payment = await paymentsService.initiateCard(req.auth.userId, req.valid.body);
  return sendSuccess(res, payment, {
    statusCode: 201,
    message: 'Finish paying on the secure card page. AfriCart never sees your card number.',
  });
}

async function methods(req, res) {
  return sendSuccess(res, paymentsService.methods());
}

// ---- Flutterwave (public) ----------------------------------------------------------
/** Webhook: 200 once stored and checked; a forged one gets a plain 404 (like the M-Pesa callbacks). */
async function cardWebhook(req, res) {
  const ctx = requestContext(req);
  let accepted;
  try {
    accepted = await paymentsService.handleCardWebhook(req.body, req.headers, ctx);
  } catch (err) {
    // Reconciliation settles the outcome; Flutterwave must not retry forever.
    logger.error({ err }, 'Card webhook processing failed');
    accepted = true;
  }
  if (!accepted) throw new AppError('ROUTE_NOT_FOUND');
  return res.status(200).json({ received: true });
}

/** The page the customer lands on after the card page (its query string is not trusted). */
async function cardReturn(req, res) {
  const result = await paymentsService.cardReturn(req.valid.query.tx_ref);
  res.set('Cache-Control', 'no-store');
  return res.type('html').send(cardPage.returnPage(result, { appUrl: config.payments.cards.customerAppUrl }));
}

async function status(req, res) {
  return sendSuccess(res, await paymentsService.statusForCustomer(req.auth.userId, req.valid.params.id));
}

// ---- Safaricom (public, protected by the secret token in the URL) ------------------
// Safaricom only needs an acknowledgement. A wrong token gets a plain 404 so the
// endpoint does not reveal that it exists.
const ACK = { ResultCode: 0, ResultDesc: 'Accepted' };

function callback(handler) {
  return async (req, res) => {
    const ctx = requestContext(req);
    if (!(await paymentsService.authoriseCallback(req.valid.params.token, ctx))) {
      throw new AppError('ROUTE_NOT_FOUND');
    }
    try {
      await handler(req.body, ctx);
    } catch (err) {
      // The raw callback is already stored; reconciliation will settle the outcome.
      logger.error({ err }, 'Payment callback processing failed');
    }
    return res.status(200).json(ACK);
  };
}

const stkCallback = callback((body, ctx) => paymentsService.handleCallback(body, ctx));
const b2cResult = callback((body, ctx) => paymentsService.handleB2cResult(body, ctx));
const b2cTimeout = callback((body, ctx) => paymentsService.handleB2cResult(body, ctx, { timedOut: true }));

// ---- Vendor and rider wallets --------------------------------------------------------
const ownerType = (req) => (req.auth.app === 'RIDER' ? 'RIDER' : 'VENDOR');

async function myWallet(req, res) {
  const { meta, ...wallet } = await wallets.myWallet(req.auth.userId, ownerType(req), req.valid.query);
  return sendSuccess(res, wallet, { meta });
}

async function myWithdrawals(req, res) {
  const { items, meta } = await wallets.myWithdrawals(req.auth.userId, ownerType(req), req.valid.query);
  return sendSuccess(res, items, { meta });
}

async function withdraw(req, res) {
  const w = await wallets.requestWithdrawal(req.auth.userId, ownerType(req), req.valid.body);
  return sendSuccess(res, w, {
    statusCode: 201,
    message:
      w.status === 'APPROVED'
        ? 'Withdrawal on its way to your M-Pesa.'
        : 'Withdrawal requested. AfriCart will review it shortly.',
  });
}

// ---- Admin finance ------------------------------------------------------------------
const list = (fn) => async (req, res) => {
  const { items, meta } = await fn(req.valid.query);
  return sendSuccess(res, items, { meta });
};

async function summary(req, res) {
  return sendSuccess(res, await finance.summary(req.valid.query));
}

async function exportTransactions(req, res) {
  const csv = await finance.exportTransactions(req.valid.query, req.auth, requestContext(req));
  const stamp = new Date().toISOString().slice(0, 10);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="africart-ledger-${stamp}.csv"`);
  res.set('Cache-Control', 'no-store');
  return res.status(200).send(csv);
}

async function paymentDetail(req, res) {
  return sendSuccess(res, await finance.paymentDetail(req.valid.params.id));
}

async function reconcilePayment(req, res) {
  return sendSuccess(res, await finance.reconcilePayment(req.valid.params.id), {
    message: 'Checked with M-Pesa.',
  });
}

async function issueRefund(req, res) {
  return sendSuccess(res, await finance.issueRefund(req.auth, req.valid.body, requestContext(req)), {
    statusCode: 201,
    message: 'Refund created. It will be sent to the customer shortly.',
  });
}

async function retryRefund(req, res) {
  return sendSuccess(res, await finance.retryRefund(req.valid.params.id, req.auth, requestContext(req)), {
    message: 'Refund queued again.',
  });
}

async function approveWithdrawal(req, res) {
  const w = await finance.approveWithdrawal(req.valid.params.id, req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, w, { message: 'Withdrawal approved.' });
}

async function rejectWithdrawal(req, res) {
  const w = await finance.rejectWithdrawal(req.valid.params.id, req.auth, req.valid.body, requestContext(req));
  return sendSuccess(res, w, { message: 'Withdrawal rejected.' });
}

// ---- Development only ---------------------------------------------------------------
/**
 * Pays an order through the SIMULATED M-Pesa: STK push, then Safaricom's callback,
 * then verification - the same path as a real payment, ledger included.
 */
async function devSimulatePayment(req, res) {
  if (config.payments.provider !== 'simulated') {
    throw new AppError('INVALID_STATE', 'Payment simulation needs PAYMENT_PROVIDER=simulated.');
  }
  const orderId = req.valid.params.id;
  logger.warn({ orderId }, 'DEVELOPMENT: simulating an M-Pesa payment');
  const { rows } = await db.query('SELECT customer_id FROM orders WHERE id = $1', [orderId]);
  if (!rows.length) throw new AppError('NOT_FOUND', 'Order not found.');
  const started = await paymentsService.initiateStk(rows[0].customer_id, { orderId });
  const { rows: p } = await db.query('SELECT provider_request_id FROM payments WHERE id = $1', [started.paymentId]);
  await paymentsService.handleCallback(
    providers.simulated.simulateCallback(p[0].provider_request_id),
    requestContext(req),
  );
  return sendSuccess(res, await orders.getForAdmin(orderId), { message: 'Payment simulated (development only).' });
}

// ---- Development: the test card page (CARD_PROVIDER=simulated) -------------------------
async function openTestCardPayment(txRef) {
  if (config.payments.cards.provider !== 'simulated') {
    throw new AppError('INVALID_STATE', 'The test card page needs CARD_PROVIDER=simulated.');
  }
  const { rows } = await db.query(
    `SELECT id, amount_cents FROM payments WHERE provider_request_id = $1 AND method = 'CARD' AND status = 'INITIATED'`,
    [txRef],
  );
  if (!rows.length) throw new AppError('NOT_FOUND', 'This card payment is not waiting to be paid.');
  cardProviders.simulated.track(txRef, rows[0].amount_cents);
  return rows[0];
}

async function devCardCheckout(req, res) {
  const p = await openTestCardPayment(req.valid.params.txRef);
  return res
    .type('html')
    .send(cardPage.testCheckoutPage({ txRef: req.valid.params.txRef, amountCents: p.amount_cents }));
}

/** Like Flutterwave: the result goes to the webhook, and the customer is sent to the return page. */
async function devCardCheckoutSubmit(req, res) {
  const { txRef } = req.valid.params;
  const { outcome } = req.valid.body;
  await openTestCardPayment(txRef);
  logger.warn({ txRef, outcome }, 'DEVELOPMENT: test card payment');
  if (outcome !== 'cancel') {
    cardProviders.simulated.complete(txRef, outcome);
    await paymentsService.handleCardWebhook(
      cardProviders.simulated.simulateWebhook(txRef),
      { 'verif-hash': cardProviders.simulated.secretHash() },
      requestContext(req),
    );
  }
  const status = { approve: 'successful', decline: 'failed', cancel: 'cancelled' }[outcome];
  return res.redirect(303, `/api/v1/payments/card/return?tx_ref=${encodeURIComponent(txRef)}&status=${status}`);
}

module.exports = {
  card,
  methods,
  cardWebhook,
  cardReturn,
  devCardCheckout,
  devCardCheckoutSubmit,
  stkPush,
  status,
  stkCallback,
  b2cResult,
  b2cTimeout,
  myWallet,
  myWithdrawals,
  withdraw,
  summary,
  transactions: list(finance.transactions),
  exportTransactions,
  payments: list(finance.payments),
  paymentDetail,
  reconcilePayment,
  refunds: list(finance.refunds),
  issueRefund,
  retryRefund,
  withdrawals: list(finance.withdrawals),
  approveWithdrawal,
  rejectWithdrawal,
  devSimulatePayment,
};
