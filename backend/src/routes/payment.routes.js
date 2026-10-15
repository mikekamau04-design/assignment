'use strict';

/**
 * Phase 10 routes:
 *   /payments/methods                     customer app: which ways of paying are available
 *   /payments/mpesa/stk-push              customer app: pay an order (Idempotency-Key required)
 *   /payments/card                        customer app: pay by Visa/Mastercard (returns the secure card page link)
 *   /payments/card/webhook                Flutterwave -> AfriCart (public; secret hash header)
 *   /payments/card/return                 where the card page sends the customer back (public HTML)
 *   /payments/:id                         customer app: payment status (polled while the PIN prompt is open)
 *   /payments/mpesa/callback/:token       Safaricom -> AfriCart (public; secret token in the URL)
 *   /payments/mpesa/b2c-result/:token     Safaricom payout results (public; secret token)
 *   /payments/mpesa/b2c-timeout/:token    Safaricom payout queue timeouts (public; secret token)
 *   /wallets/me...                        vendor and rider apps: balance, earnings, withdrawals
 *   /dev/orders/:id/simulate-payment      DEVELOPMENT ONLY
 *   /dev/card-checkout/:txRef             DEVELOPMENT ONLY: the test card page (CARD_PROVIDER=simulated)
 * Admin finance routes are in admin.routes.js.
 */

const { Router } = require('express');
const pc = require('../controllers/payment.controller');
const v = require('../validators/payment.validators');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireApp, requireNotSuspended } = require('../middleware/authorize');
const { idempotent } = require('../middleware/idempotency');

const payments = Router();
payments.post('/mpesa/callback/:token', validate({ params: v.callbackParams }), pc.stkCallback);
payments.post('/mpesa/b2c-result/:token', validate({ params: v.callbackParams }), pc.b2cResult);
payments.post('/mpesa/b2c-timeout/:token', validate({ params: v.callbackParams }), pc.b2cTimeout);
payments.post(
  '/mpesa/stk-push',
  authenticate,
  requireApp('CUSTOMER'),
  requireNotSuspended('CUSTOMER'),
  validate({ body: v.stkPush }),
  idempotent('payments.stk-push'),
  pc.stkPush,
);
payments.get('/methods', authenticate, requireApp('CUSTOMER'), pc.methods);
payments.post('/card/webhook', pc.cardWebhook);
payments.get('/card/return', validate({ query: v.cardReturn }), pc.cardReturn);
payments.post(
  '/card',
  authenticate,
  requireApp('CUSTOMER'),
  requireNotSuspended('CUSTOMER'),
  validate({ body: v.card }),
  idempotent('payments.card'),
  pc.card,
);
payments.get('/:id', authenticate, requireApp('CUSTOMER'), validate({ params: v.paymentParams }), pc.status);

const wallets = Router();
wallets.use(authenticate, requireApp('VENDOR', 'RIDER'));
wallets.get('/me', validate({ query: v.history }), pc.myWallet);
wallets.get('/me/withdrawals', validate({ query: v.history }), pc.myWithdrawals);
wallets.post(
  '/me/withdrawals',
  // A vendor or rider suspension does NOT block withdrawals: earned money stays theirs
  // (owner's decision, Phase 13). A whole-account suspension blocks sign-in entirely.
  validate({ body: v.withdraw }),
  idempotent('wallets.withdraw'),
  pc.withdraw,
);

const dev = Router();
dev.post('/orders/:id/simulate-payment', validate({ params: v.paymentParams }), pc.devSimulatePayment);
dev.get('/card-checkout/:txRef', validate({ params: v.testCardParams }), pc.devCardCheckout);
dev.post(
  '/card-checkout/:txRef',
  validate({ params: v.testCardParams, body: v.testCardOutcome }),
  pc.devCardCheckoutSubmit,
);

module.exports = { payments, wallets, dev };
