'use strict';

/**
 * UPDATE-5: card payments (Visa, Mastercard) through Flutterwave, next to M-Pesa.
 * Uses the simulated card provider (CARD_PROVIDER=simulated): the "customer paying on
 * the card page" is simulated.complete(); Flutterwave's webhook is posted like the real one.
 */

const request = require('supertest');
const db = require('../src/config/database');
const settlement = require('../src/services/settlement.service');
const { simulated } = require('../src/providers/cards');
const { createApp } = require('../src/app');
const { PLACES, uniq } = require('./helpers/fixtures');
const { adminLogin, vendorAccount, verifiedCustomer } = require('./helpers/api');
const { flow, resetRiders } = require('./helpers/flow');
const { PAYER, stkPush, deliverCallback, ledgerTotal, orderNet } = require('./helpers/payments');

const app = createApp();
const shops = {};
const { call, unpaidOrder, deliver } = flow(app, shops);

let admin;
beforeAll(async () => {
  shops.grocer = await vendorAccount(app, { place: PLACES.westlands, name: `Card Grocer ${uniq()}` });
  shops.electronics = await vendorAccount(app, { place: PLACES.nairobiCbd, name: `Card Electronics ${uniq()}` });
  admin = await adminLogin(app, { role: 'SUPER_ADMIN', fullName: 'Akinyi Finance' });
});
afterAll(() => db.close());
beforeEach(resetRiders);

const payByCard = (token, orderId, key = `card-${uniq()}-${uniq()}`) =>
  call(token, 'post', '/payments/card', { orderId }, { 'Idempotency-Key': key });
const webhook = (body, hash = simulated.secretHash()) =>
  request(app).post('/api/v1/payments/card/webhook').set('verif-hash', hash).send(body);
const returnPage = (txRef) => request(app).get(`/api/v1/payments/card/return?tx_ref=${txRef}&status=successful`);
const paymentRow = async (id) => (await db.query('SELECT * FROM payments WHERE id = $1', [id])).rows[0];
const orderRow = async (id) => (await db.query('SELECT * FROM orders WHERE id = $1', [id])).rows[0];
const securityEvents = async (type) =>
  Number((await db.query('SELECT count(*) AS n FROM security_events WHERE type = $1', [type])).rows[0].n);

/** The customer pays on the (simulated) card page and Flutterwave calls the webhook. */
async function customerPays(paymentId, outcome = 'approve') {
  simulated.complete(paymentId, outcome);
  return webhook(simulated.simulateWebhook(paymentId));
}

/** An order paid by card, ready for delivery. */
async function cardPaidOrder() {
  const o = await unpaidOrder();
  o.payment = (await payByCard(o.customer.token, o.order.id)).body.data;
  await customerPays(o.payment.paymentId);
  const { rows } = await db.query('SELECT id FROM deliveries WHERE order_id = $1', [o.order.id]);
  o.deliveryId = rows[0].id;
  return o;
}

/** Pays out pending refunds, then confirms card refunds the way the 5-minute job does. */
async function payRefunds() {
  await settlement.createDueRefunds();
  await settlement.processRefunds();
  await settlement.checkCardRefunds();
}

// -----------------------------------------------------------------------------
describe('paying by card', () => {
  it('tells the app that M-Pesa and cards (Visa, Mastercard) are available', async () => {
    const customer = await verifiedCustomer(app);
    const res = await call(customer.token, 'get', '/payments/methods');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      mpesa: { enabled: true },
      card: { enabled: true, brands: ['VISA', 'MASTERCARD'] },
    });
  });

  it('gives a secure card page, and confirms only after verifying with the card company', async () => {
    const o = await unpaidOrder();
    const before = await ledgerTotal();
    const key = `card-${uniq()}`;
    const res = await payByCard(o.customer.token, o.order.id, key);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      method: 'CARD',
      status: 'INITIATED',
      amountCents: o.order.totals.totalCents,
      phone: null,
      card: null,
      receipt: null,
      checkoutUrl: expect.stringContaining(`/dev/card-checkout/${res.body.data.paymentId}`),
    });
    // The same request again (network retry) does not open a second payment.
    const replay = await payByCard(o.customer.token, o.order.id, key);
    expect(replay.body.data.paymentId).toBe(res.body.data.paymentId);
    // The order is held longer than for M-Pesa: typing a card and 3-D Secure take time.
    const due = new Date((await orderRow(o.order.id)).payment_due_at).getTime();
    expect(due - Date.now()).toBeGreaterThan(500_000);

    // Back on the return page before paying: nothing is believed from the URL.
    const early = await returnPage(res.body.data.paymentId);
    expect(early.status).toBe(200);
    expect(early.text).toContain('Checking your payment');
    expect((await paymentRow(res.body.data.paymentId)).status).toBe('INITIATED');

    const hook = await customerPays(res.body.data.paymentId);
    expect(hook.status).toBe(200);
    expect(hook.body).toEqual({ received: true });

    const status = (await call(o.customer.token, 'get', `/payments/${res.body.data.paymentId}`)).body.data;
    expect(status).toMatchObject({
      method: 'CARD',
      status: 'SUCCESSFUL',
      card: 'Visa •••• 4242',
      receipt: expect.stringMatching(/^FLW-SIM-/),
      checkoutUrl: null,
    });
    expect(await orderRow(o.order.id)).toMatchObject({ status: 'PAYMENT_CONFIRMED', payment_status: 'SUCCESSFUL' });

    // The order's money is held in full; the card fee is AfriCart's expense.
    const p = await paymentRow(res.body.data.paymentId);
    expect(p.fee_cents).toBe(Math.round((o.order.totals.totalCents * 380) / 10_000));
    expect(await orderNet(o.order.id, 'ORDER_ESCROW')).toBe(o.order.totals.totalCents);
    expect(await orderNet(o.order.id, 'PAYMENT_FEES')).toBe(-p.fee_cents);
    expect(await orderNet(o.order.id, 'PAYMENT_CLEARING')).toBe(-o.order.totals.totalCents + p.fee_cents);
    expect(await ledgerTotal()).toBe(before);

    const done = await returnPage(res.body.data.paymentId);
    expect(done.text).toContain('Payment received');
    expect(done.text).not.toMatch(/<script/i);

    // The same webhook again changes nothing.
    await webhook(simulated.simulateWebhook(res.body.data.paymentId));
    expect(await orderNet(o.order.id, 'ORDER_ESCROW')).toBe(o.order.totals.totalCents);
    expect(await orderNet(o.order.id, 'PAYMENT_FEES')).toBe(-p.fee_cents);
    expect((await payByCard(o.customer.token, o.order.id)).body.errorCode).toBe('PAYMENT_NOT_ALLOWED');
  });

  it('refuses forged webhooks and never trusts what a webhook says', async () => {
    const o = await unpaidOrder();
    const res = await payByCard(o.customer.token, o.order.id);
    const id = res.body.data.paymentId;
    const forgedBefore = await securityEvents('FORGED_PAYMENT_CALLBACK');

    const forged = await webhook(simulated.simulateWebhook(id), 'not-the-secret-hash');
    expect(forged.status).toBe(404);
    expect(await securityEvents('FORGED_PAYMENT_CALLBACK')).toBe(forgedBefore + 1);

    // Correct hash, says "successful", but the customer has not paid: Flutterwave is asked, and says no.
    const claim = {
      event: 'charge.completed',
      data: { id: 1, tx_ref: id, status: 'successful', amount: 999999, currency: 'KES' },
    };
    expect((await webhook(claim)).status).toBe(200);
    expect((await paymentRow(id)).status).toBe('INITIATED');
    expect((await orderRow(o.order.id)).status).toBe('PENDING_PAYMENT');
    // Only the outcome is stored as evidence (webhooks also carry the customer's email and card details).
    const { rows } = await db.query(
      `SELECT payload FROM payment_callbacks WHERE provider = 'FLUTTERWAVE' AND provider_request_id = $1`,
      [id],
    );
    expect(Object.keys(rows[0].payload).sort()).toEqual([
      'amountCents',
      'currency',
      'event',
      'status',
      'transactionId',
      'txRef',
    ]);
  });

  it('does not confirm a card payment whose amount does not match the order', async () => {
    const o = await unpaidOrder();
    const id = (await payByCard(o.customer.token, o.order.id)).body.data.paymentId;
    const before = await securityEvents('PAYMENT_AMOUNT_MISMATCH');
    simulated.complete(id, 'approve');
    simulated.set(id, { amountCents: 100 }); // the card company says only KES 1 was paid
    await webhook(simulated.simulateWebhook(id));
    expect(await paymentRow(id)).toMatchObject({ status: 'FAILED', provider_result_code: 'MISMATCH' });
    expect((await orderRow(o.order.id)).status).toBe('PENDING_PAYMENT');
    expect(await securityEvents('PAYMENT_AMOUNT_MISMATCH')).toBe(before + 1);
  });

  it('a declined card leaves the order waiting, and M-Pesa can be used instead', async () => {
    const o = await unpaidOrder();
    const id = (await payByCard(o.customer.token, o.order.id)).body.data.paymentId;
    await customerPays(id, 'decline');
    const status = (await call(o.customer.token, 'get', `/payments/${id}`)).body.data;
    expect(status).toMatchObject({
      status: 'FAILED',
      failureReason: 'Declined by the card issuer (test card)',
      checkoutUrl: null,
    });
    expect(await orderRow(o.order.id)).toMatchObject({ status: 'PENDING_PAYMENT', payment_status: 'FAILED' });
    expect((await returnPage(id)).text).toContain('did not go through');

    const mpesa = await stkPush(app, o.customer.token, { orderId: o.order.id, phone: PAYER });
    expect(mpesa.status).toBe(201);
    await deliverCallback(app, mpesa.body.data.paymentId);
    expect((await orderRow(o.order.id)).status).toBe('PAYMENT_CONFIRMED');
  });

  it('only the order’s own customer can pay it by card', async () => {
    const o = await unpaidOrder();
    const stranger = await verifiedCustomer(app);
    expect((await payByCard(stranger.token, o.order.id)).status).toBe(404);
  });
});

// -----------------------------------------------------------------------------
describe('switching method, and paying twice', () => {
  it('closes an open card page when the customer switches to M-Pesa, and refunds the card if it is paid later', async () => {
    const o = await unpaidOrder();
    const card = (await payByCard(o.customer.token, o.order.id)).body.data;

    // The customer gives up on the card page and pays with M-Pesa.
    const mpesa = await stkPush(app, o.customer.token, { orderId: o.order.id, phone: PAYER });
    expect(mpesa.status).toBe(201);
    expect(await paymentRow(card.paymentId)).toMatchObject({
      status: 'FAILED',
      failure_reason: 'Replaced by a new payment attempt',
    });
    await deliverCallback(app, mpesa.body.data.paymentId);
    expect((await orderRow(o.order.id)).status).toBe('PAYMENT_CONFIRMED');

    // ...but the old card page is still paid afterwards: the money is accounted for and returned.
    await customerPays(card.paymentId);
    expect((await paymentRow(card.paymentId)).status).toBe('DUPLICATE');
    expect((await paymentRow(mpesa.body.data.paymentId)).status).toBe('SUCCESSFUL');
    const { rows: refunds } = await db.query('SELECT * FROM refunds WHERE payment_id = $1', [card.paymentId]);
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ method: 'CARD', amount_cents: o.order.totals.totalCents, status: 'PENDING' });
    // The order still holds exactly one payment's worth.
    expect(await orderNet(o.order.id, 'ORDER_ESCROW')).toBe(o.order.totals.totalCents);

    await payRefunds();
    expect((await paymentRow(card.paymentId)).status).toBe('REFUNDED');
    expect((await db.query('SELECT * FROM refunds WHERE id = $1', [refunds[0].id])).rows[0]).toMatchObject({
      status: 'COMPLETED',
      provider_reference: expect.stringMatching(/^FLWRF-/),
    });
    const { rows: n } = await db.query(
      `SELECT body FROM notifications WHERE user_id = $1 AND type IN ('LATE_PAYMENT_REFUND', 'REFUND_COMPLETED') ORDER BY created_at`,
      [o.customer.user.id],
    );
    expect(n.map((x) => x.body)).toEqual([
      expect.stringContaining('paid twice'),
      expect.stringContaining('sent back to your Visa •••• 4242'),
    ]);
  });
});

// -----------------------------------------------------------------------------
describe('refunds and settlement of card payments', () => {
  it("returns a declined shop's part to the card", async () => {
    const o = await cardPaidOrder();
    await call(shops.electronics.token, 'post', `/vendors/me/orders/${o.electronicsPart}/reject`, {
      reason: 'Out of stock',
    });
    await settlement.createDueRefunds();
    const { rows } = await db.query('SELECT * FROM refunds WHERE order_vendor_id = $1', [o.electronicsPart]);
    expect(rows[0]).toMatchObject({ method: 'CARD', phone_e164: null, amount_cents: 10_000 });

    await settlement.processRefunds();
    expect((await db.query('SELECT status FROM refunds WHERE id = $1', [rows[0].id])).rows[0].status).toBe(
      'PROCESSING',
    );
    await settlement.checkCardRefunds(); // card refunds are confirmed by the status check
    expect((await db.query('SELECT status FROM refunds WHERE id = $1', [rows[0].id])).rows[0].status).toBe('COMPLETED');
    expect((await paymentRow(o.payment.paymentId)).status).toBe('PARTIALLY_REFUNDED');

    // The admin sees how the refund is paid.
    const list = await call(admin.token, 'get', '/admin/finance/refunds');
    expect(list.body.data.find((r) => r.id === rows[0].id)).toMatchObject({ method: 'CARD', phone: null });
  });

  it('a failed card refund is reported to finance and can be retried', async () => {
    const o = await cardPaidOrder();
    await call(o.customer.token, 'post', `/orders/${o.order.id}/cancel`, { reason: 'Ordered by mistake' });
    await settlement.createDueRefunds();
    // The simulator refuses refunds of amounts ending in 13 shillings.
    const { rows } = await db.query(
      `INSERT INTO refunds (payment_id, amount_cents, reason, status, kind) VALUES ($1, 1300, 'test', 'PENDING', 'MANUAL') RETURNING id`,
      [o.payment.paymentId],
    );
    await settlement.processRefunds();
    expect((await db.query('SELECT * FROM refunds WHERE id = $1', [rows[0].id])).rows[0]).toMatchObject({
      method: 'CARD',
      status: 'FAILED',
      failure_reason: 'Refund refused (test)',
    });
    const retry = await call(admin.token, 'post', `/admin/finance/refunds/${rows[0].id}/retry`, {});
    expect(retry.status).toBe(200);
    expect(retry.body.data).toMatchObject({ method: 'CARD', status: 'PENDING' });
  });

  it('pays vendors and riders exactly as for M-Pesa: the card fee is AfriCart’s', async () => {
    const o = await cardPaidOrder();
    const fee = (await paymentRow(o.payment.paymentId)).fee_cents;
    await deliver(o);
    const { rows } = await db.query(
      `SELECT coalesce(sum(vendor_payout_cents), 0)::bigint AS vendors, coalesce(sum(subtotal_cents - commission_cents), 0)::bigint AS expected
         FROM order_vendors WHERE order_id = $1`,
      [o.order.id],
    );
    expect(rows[0].vendors).toBe(rows[0].expected);
    expect(await orderNet(o.order.id, 'ORDER_ESCROW')).toBe(0); // all of it went to vendors, the rider and AfriCart
    expect(await orderNet(o.order.id, 'PAYMENT_FEES')).toBe(-fee);

    // Admin views: the payment shows the card and the fee; the finance summary splits by method.
    const pay = (await call(admin.token, 'get', `/admin/finance/payments/${o.payment.paymentId}`)).body.data;
    expect(pay).toMatchObject({ method: 'CARD', card: 'Visa •••• 4242', feeCents: fee, provider: 'FLUTTERWAVE' });
    const summary = (await call(admin.token, 'get', '/admin/finance/summary')).body.data;
    expect(summary.customerPayments.byMethod.CARD.count).toBeGreaterThanOrEqual(1);
    expect(summary.customerPayments.cardFeesCents).toBeGreaterThanOrEqual(fee);
    const analytics = (await call(admin.token, 'get', '/super-admin/finance/summary?method=CARD')).body.data;
    expect(analytics.confirmed.cardFeesCents).toBeGreaterThanOrEqual(fee);
    expect(analytics.confirmed.netAfterCardFeesCents).toBe(
      analytics.confirmed.netAfricartRevenueCents - analytics.confirmed.cardFeesCents,
    );
  });
});
