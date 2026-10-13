'use strict';

/**
 * Phase 10: M-Pesa payments (verified server-side), escrow, settlement on
 * delivery, commissions, refunds, wallets, withdrawals and admin finance.
 * Uses the simulated M-Pesa provider (PAYMENT_PROVIDER=simulated).
 */

const request = require('supertest');
const db = require('../src/config/database');
const config = require('../src/config');
const settings = require('../src/services/settings.service');
const orders = require('../src/services/order.service');
const payment = require('../src/services/payment.service');
const settlement = require('../src/services/settlement.service');
const wallets = require('../src/services/wallet.service');
const { csvCell } = require('../src/services/financeAdmin.service');
const { createApp } = require('../src/app');
const { PLACES, uniq } = require('./helpers/fixtures');
const { bearer, adminLogin, vendorAccount, verifiedCustomer } = require('./helpers/api');
const { usePricing, bracketFor } = require('./helpers/pricing');
const { flow, resetRiders } = require('./helpers/flow');
const { PAYER, stkPush, deliverCallback, payOrder, requestIdOf, ledgerTotal, orderNet } = require('./helpers/payments');

const app = createApp();

const SERVICE_FEE_CENTS = 5000;

async function setSetting(key, value) {
  await db.query('UPDATE settings SET value = $2 WHERE key = $1', [key, JSON.stringify(value)]);
  settings.clearCache();
}

let grocer;
let electronics;
let admin;
let restoreServiceFee;
let originalAutoApprove;
beforeAll(async () => {
  grocer = await vendorAccount(app, { place: PLACES.westlands, name: `Pay Grocer ${uniq()}` });
  electronics = await vendorAccount(app, { place: PLACES.nairobiCbd, name: `Pay Electronics ${uniq()}` });
  Object.assign(shops, { grocer, electronics });
  admin = await adminLogin(app, { role: 'SUPER_ADMIN', fullName: 'Wanjiru Finance' });
  originalAutoApprove = await settings.get('withdrawals.auto_approve_max_cents');
  // A flat service fee, so every money stream appears in the settlement.
  restoreServiceFee = await usePricing((cfg) => {
    cfg.serviceFee = { enabled: true, bps: 0, flatCents: SERVICE_FEE_CENTS };
  });
});

afterAll(async () => {
  await restoreServiceFee();
  await setSetting('withdrawals.auto_approve_max_cents', originalAutoApprove);
  await db.close();
});

beforeEach(resetRiders);

const shops = {};
const { call, unpaidOrder, paidOrder, deliver } = flow(app, shops);

const orderRow = async (orderId) => (await db.query('SELECT * FROM orders WHERE id = $1', [orderId])).rows[0];
const paymentRow = async (id) => (await db.query('SELECT * FROM payments WHERE id = $1', [id])).rows[0];
const walletOf = async (type, ownerId) =>
  (await db.query('SELECT * FROM wallets WHERE owner_type = $1 AND owner_id = $2', [type, ownerId])).rows[0];

// -----------------------------------------------------------------------------
describe('paying an order with M-Pesa', () => {
  it('confirms a payment only after verifying it, and holds the money in escrow', async () => {
    const o = await unpaidOrder();
    const before = await ledgerTotal();
    const key = `pay-${uniq()}-${uniq()}`;
    const res = await stkPush(app, o.customer.token, { orderId: o.order.id, phone: '0711 223 344' }, key);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'INITIATED', amountCents: o.order.totals.totalCents, receipt: null });
    expect(res.body.data.phone).not.toContain('223344'); // masked

    // A retry with the same key does not send a second prompt.
    const replay = await stkPush(app, o.customer.token, { orderId: o.order.id, phone: '0711 223 344' }, key);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.data.paymentId).toBe(res.body.data.paymentId);
    // A new key while the prompt is open is refused (no double charge).
    const again = await stkPush(app, o.customer.token, { orderId: o.order.id });
    expect(again.body.errorCode).toBe('PAYMENT_IN_PROGRESS');

    const cb = await deliverCallback(app, res.body.data.paymentId);
    expect(cb.body).toEqual({ ResultCode: 0, ResultDesc: 'Accepted' });

    const status = (await call(o.customer.token, 'get', `/payments/${res.body.data.paymentId}`)).body.data;
    expect(status).toMatchObject({ status: 'SUCCESSFUL', receipt: expect.stringMatching(/^SIM/) });
    expect(await orderRow(o.order.id)).toMatchObject({ status: 'PAYMENT_CONFIRMED', payment_status: 'SUCCESSFUL' });
    expect(await orderNet(o.order.id, 'ORDER_ESCROW')).toBe(o.order.totals.totalCents);
    expect(await orderNet(o.order.id, 'PAYMENT_CLEARING')).toBe(-o.order.totals.totalCents);
    expect(await ledgerTotal()).toBe(before);

    // The same callback again changes nothing.
    await deliverCallback(app, res.body.data.paymentId);
    expect(await orderNet(o.order.id, 'ORDER_ESCROW')).toBe(o.order.totals.totalCents);
    const paidAgain = await stkPush(app, o.customer.token, { orderId: o.order.id });
    expect(paidAgain.body.errorCode).toBe('PAYMENT_NOT_ALLOWED');
  });

  it("only the order's own customer can pay it or see the payment", async () => {
    const o = await unpaidOrder();
    const stranger = await verifiedCustomer(app);
    expect((await stkPush(app, stranger.token, { orderId: o.order.id })).status).toBe(404);
    const p = await stkPush(app, o.customer.token, { orderId: o.order.id, phone: PAYER });
    expect((await call(stranger.token, 'get', `/payments/${p.body.data.paymentId}`)).status).toBe(404);
  });

  it.each([
    ['0711220001', '1032'], // cancelled on the phone
    ['0711220002', '1'], // insufficient balance
    ['0711220003', '1037'], // timed out
  ])('a failed prompt (%s) leaves the order waiting so the customer can try again', async (phone, code) => {
    const o = await unpaidOrder();
    const first = await stkPush(app, o.customer.token, { orderId: o.order.id, phone });
    await deliverCallback(app, first.body.data.paymentId);
    expect(await paymentRow(first.body.data.paymentId)).toMatchObject({ status: 'FAILED', provider_result_code: code });
    expect(await orderRow(o.order.id)).toMatchObject({ status: 'PENDING_PAYMENT', payment_status: 'FAILED' });

    await payOrder(app, o.customer.token, o.order.id);
    expect((await orderRow(o.order.id)).status).toBe('PAYMENT_CONFIRMED');
  });

  it('rejects callbacks without the secret token and records a security event', async () => {
    const o = await unpaidOrder();
    const p = await stkPush(app, o.customer.token, { orderId: o.order.id, phone: PAYER });
    const forged = await deliverCallback(app, p.body.data.paymentId, undefined, { token: 'not-the-token' });
    expect(forged.status).toBe(404);
    expect((await paymentRow(p.body.data.paymentId)).status).toBe('INITIATED');
    const { rows } = await db.query(
      `SELECT severity FROM security_events WHERE type = 'FORGED_PAYMENT_CALLBACK' ORDER BY created_at DESC LIMIT 1`,
    );
    expect(rows[0].severity).toBe('HIGH');
  });

  it('never trusts a "success" callback that M-Pesa itself does not confirm', async () => {
    const o = await unpaidOrder();
    // M-Pesa will report this one as failed (insufficient balance)...
    const p = await stkPush(app, o.customer.token, { orderId: o.order.id, phone: '0711220002' });
    const requestId = await requestIdOf(p.body.data.paymentId);
    // ...but a success callback is posted anyway.
    const body = {
      Body: {
        stkCallback: {
          CheckoutRequestID: requestId,
          ResultCode: 0,
          ResultDesc: 'Success',
          CallbackMetadata: {
            Item: [
              { Name: 'Amount', Value: o.order.totals.totalCents / 100 },
              { Name: 'MpesaReceiptNumber', Value: 'FAKE123' },
            ],
          },
        },
      },
    };
    await deliverCallback(app, p.body.data.paymentId, undefined, { body });
    expect((await paymentRow(p.body.data.paymentId)).status).toBe('FAILED');
    expect((await orderRow(o.order.id)).status).toBe('PENDING_PAYMENT');
    expect(await orderNet(o.order.id, 'ORDER_ESCROW')).toBe(0);
  });

  it('does not confirm a payment whose amount does not match; reconciliation settles it from M-Pesa', async () => {
    const o = await unpaidOrder();
    const p = await stkPush(app, o.customer.token, { orderId: o.order.id, phone: PAYER });
    await deliverCallback(app, p.body.data.paymentId, { amountCents: 100 });
    expect((await paymentRow(p.body.data.paymentId)).status).toBe('INITIATED');
    const { rows } = await db.query(
      `SELECT 1 FROM security_events WHERE type = 'PAYMENT_AMOUNT_MISMATCH' AND metadata->>'paymentId' = $1`,
      [p.body.data.paymentId],
    );
    expect(rows).toHaveLength(1);

    // M-Pesa's own record (queried server to server) has the right amount.
    expect(await payment.reconcileOne(p.body.data.paymentId)).toBe('SUCCESSFUL');
    expect((await orderRow(o.order.id)).status).toBe('PAYMENT_CONFIRMED');
  });

  it('confirms a payment whose callback never arrived, and gives up on an unanswered prompt', async () => {
    const lost = await unpaidOrder();
    const p1 = await stkPush(app, lost.customer.token, { orderId: lost.order.id, phone: PAYER });
    const silent = await unpaidOrder();
    const p2 = await stkPush(app, silent.customer.token, { orderId: silent.order.id, phone: '0711220009' });
    await db.query(`UPDATE payments SET initiated_at = now() - interval '1 minute' WHERE id = ANY($1::uuid[])`, [
      [p1.body.data.paymentId, p2.body.data.paymentId],
    ]);

    await payment.reconcilePending();
    expect((await paymentRow(p1.body.data.paymentId)).status).toBe('SUCCESSFUL');
    expect((await paymentRow(p2.body.data.paymentId)).status).toBe('INITIATED'); // still within the window

    await db.query(`UPDATE orders SET payment_due_at = now() - interval '5 minutes' WHERE id = $1`, [silent.order.id]);
    expect(await payment.reconcileOne(p2.body.data.paymentId)).toBe('FAILED');
  });

  it('refunds a payment that arrives after the order expired', async () => {
    const o = await unpaidOrder();
    const p = await stkPush(app, o.customer.token, { orderId: o.order.id, phone: PAYER });
    await db.query(`UPDATE orders SET payment_due_at = now() - interval '1 minute' WHERE id = $1`, [o.order.id]);
    await orders.expireUnpaidOrders();
    expect((await orderRow(o.order.id)).status).toBe('FAILED');

    await deliverCallback(app, p.body.data.paymentId); // the money arrives late
    const { rows: refunds } = await db.query('SELECT * FROM refunds WHERE payment_id = $1', [p.body.data.paymentId]);
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ kind: 'MANUAL', status: 'PENDING', amount_cents: o.order.totals.totalCents });

    await settlement.processRefunds();
    expect(await paymentRow(p.body.data.paymentId)).toMatchObject({ status: 'REFUNDED' });
    expect(await orderRow(o.order.id)).toMatchObject({ status: 'REFUNDED', payment_status: 'REFUNDED' });
    expect(await orderNet(o.order.id, 'ORDER_ESCROW')).toBe(0);
    expect(await orderNet(o.order.id, 'PAYMENT_CLEARING')).toBe(0); // paid in, paid back out
  });
});

// -----------------------------------------------------------------------------
describe('settlement on delivery', () => {
  it('splits the escrow between vendors, the rider and AfriCart using the rates frozen at checkout', async () => {
    const o = await paidOrder();
    const before = await ledgerTotal();
    // A later commission change must not affect this order (business rule 13).
    const restore = await usePricing((cfg) => {
      cfg.vendorCommission.brackets = [{ upToCents: null, bps: 2500 }];
      cfg.riderShareBps = 5000;
    });
    let rider;
    try {
      rider = await deliver(o);
    } finally {
      await restore();
    }

    const row = await orderRow(o.order.id);
    expect(row.status).toBe('DELIVERED');
    expect(row.settled_at).not.toBeNull();
    expect(await orderNet(o.order.id, 'ORDER_ESCROW')).toBe(0);
    expect(await ledgerTotal()).toBe(before);

    const { rows: parts } = await db.query(
      `SELECT ov.*, s.vendor_id FROM order_vendors ov JOIN shops s ON s.id = ov.shop_id WHERE ov.order_id = $1`,
      [o.order.id],
    );
    for (const p of parts) {
      expect(p.commission_bps).toBe(await bracketFor(p.subtotal_cents)); // frozen at checkout, not the later 25%
      const { rows } = await db.query(
        `SELECT sum(amount_cents)::bigint AS cents FROM transactions WHERE order_vendor_id = $1 AND type = 'VENDOR_EARNING' AND direction = 'CREDIT'`,
        [p.id],
      );
      expect(rows[0].cents).toBe(p.vendor_payout_cents);
    }
    const { rows: d } = await db.query('SELECT * FROM deliveries WHERE id = $1', [o.deliveryId]);
    expect((await walletOf('RIDER', rider.userId)).balance_cents).toBe(d[0].rider_earning_cents);

    const commissionTotal = parts.reduce((n, p) => n + p.commission_cents, 0);
    expect(await orderNet(o.order.id, 'PLATFORM_REVENUE')).toBe(
      commissionTotal + (row.delivery_fee_cents - d[0].rider_earning_cents) + SERVICE_FEE_CENTS,
    );

    const { rows: commissions } = await db.query(
      'SELECT kind::text, amount_cents FROM commissions WHERE order_id = $1 ORDER BY kind',
      [o.order.id],
    );
    expect(commissions.map((c) => c.kind).sort()).toEqual(
      ['PLATFORM_DELIVERY_SHARE', 'RIDER_SHARE', 'SERVICE_FEE', 'VENDOR_COMMISSION', 'VENDOR_COMMISSION'].sort(),
    );

    // Settling twice is impossible.
    expect(await db.withTransaction((c) => settlement.settleOrder(c, o.order.id))).toBe(false);

    // The vendor sees it in their wallet.
    const wallet = (await call(grocer.token, 'get', '/wallets/me')).body.data;
    expect(wallet.balanceCents).toBeGreaterThanOrEqual(
      parts.find((p) => p.vendor_id === grocer.userId).vendor_payout_cents,
    );
    expect(wallet.entries[0]).toMatchObject({
      type: 'VENDOR_EARNING',
      direction: 'CREDIT',
      orderNumber: o.order.orderNumber,
    });
  });
});

// -----------------------------------------------------------------------------
describe('automatic refunds', () => {
  it("refunds a shop's part when it declines, and delivers the rest", async () => {
    const o = await paidOrder();
    await call(electronics.token, 'post', `/vendors/me/orders/${o.electronicsPart}/reject`, {
      reason: 'Out of stock today',
    });
    expect(await settlement.createDueRefunds()).toBeGreaterThanOrEqual(1);
    await settlement.createDueRefunds(); // running again creates nothing new
    const { rows } = await db.query(`SELECT * FROM refunds WHERE order_vendor_id = $1`, [o.electronicsPart]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'PART', amount_cents: 10_000, status: 'PENDING' });

    await settlement.processRefunds();
    expect((await paymentRow(o.payment.paymentId)).status).toBe('PARTIALLY_REFUNDED');
    // The order itself is still on: the grocer's part goes ahead.
    expect((await orderRow(o.order.id)).payment_status).toBe('SUCCESSFUL');
    const { rows: n } = await db.query(`SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'REFUND_COMPLETED'`, [
      o.customer.user.id,
    ]);
    expect(n).toHaveLength(1);
  });

  it('refunds everything, fees included, when a paid order is cancelled', async () => {
    const o = await paidOrder();
    const res = await call(o.customer.token, 'post', `/orders/${o.order.id}/cancel`, { reason: 'Ordered by mistake' });
    expect(res.status).toBe(200);
    await settlement.createDueRefunds();
    const { rows } = await db.query(
      `SELECT kind, sum(amount_cents)::bigint AS cents FROM refunds WHERE payment_id = $1 GROUP BY kind ORDER BY kind`,
      [o.payment.paymentId],
    );
    expect(rows.map((r) => r.kind)).toEqual(['FEES', 'PART']);
    expect(rows.reduce((n, r) => n + r.cents, 0)).toBe(o.order.totals.totalCents);

    await settlement.processRefunds();
    expect(await orderRow(o.order.id)).toMatchObject({ status: 'REFUNDED', payment_status: 'REFUNDED' });
    expect(await orderNet(o.order.id, 'ORDER_ESCROW')).toBe(0);
  });

  it('alerts finance when a refund payout fails, and lets them retry it', async () => {
    const o = await paidOrder();
    await call(o.customer.token, 'post', `/orders/${o.order.id}/cancel`, {});
    await settlement.createDueRefunds();
    // The simulator fails payouts to numbers ending 0002.
    await db.query(`UPDATE refunds SET phone_e164 = '+254711220002' WHERE payment_id = $1`, [o.payment.paymentId]);
    await settlement.processRefunds();
    const { rows: failed } = await db.query(`SELECT id, status FROM refunds WHERE payment_id = $1`, [
      o.payment.paymentId,
    ]);
    expect(failed.every((r) => r.status === 'FAILED')).toBe(true);
    const { rows: alerts } = await db.query(
      `SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'REFUND_FAILED'`,
      [admin.id],
    );
    expect(alerts.length).toBeGreaterThan(0);

    await db.query(`UPDATE refunds SET phone_e164 = $2 WHERE payment_id = $1`, [o.payment.paymentId, PAYER]);
    for (const r of failed) {
      const retry = await call(admin.token, 'post', `/admin/finance/refunds/${r.id}/retry`, {});
      expect(retry.body.data.status).toBe('PENDING');
    }
    await settlement.processRefunds();
    expect((await orderRow(o.order.id)).status).toBe('REFUNDED');
  });
});

// -----------------------------------------------------------------------------
describe('wallets and withdrawals', () => {
  let rider;
  let o;
  beforeAll(async () => {
    o = await paidOrder();
    rider = await deliver(o);
  });

  const withdraw = (token, amountCents, key = `w-${uniq()}-${uniq()}`) =>
    call(token, 'post', '/wallets/me/withdrawals', { amountCents }, { 'Idempotency-Key': key });

  it('checks the amount against the rules and the available balance', async () => {
    const wallet = (await call(rider.token, 'get', '/wallets/me')).body.data;
    expect(wallet.availableCents).toBeGreaterThan(0);
    expect((await withdraw(rider.token, 10_050)).body.errorCode).toBe('INVALID_AMOUNT'); // not whole shillings
    expect((await withdraw(rider.token, 100)).body.errorCode).toBe('INVALID_AMOUNT'); // below the minimum
    expect((await withdraw(rider.token, wallet.availableCents + 100_000)).body.errorCode).toBe('INSUFFICIENT_BALANCE');
    expect((await call(rider.token, 'post', '/wallets/me/withdrawals', { amountCents: 10_000 })).body.errorCode).toBe(
      'IDEMPOTENCY_KEY_REQUIRED',
    );
  });

  it('pays small withdrawals automatically to the registered phone only', async () => {
    await setSetting('withdrawals.min_cents', 100);
    try {
      const before = (await call(grocer.token, 'get', '/wallets/me')).body.data;
      const res = await withdraw(grocer.token, 10_000);
      expect(res.status).toBe(201);
      expect(res.body.data.status).toBe('APPROVED');
      const during = (await call(grocer.token, 'get', '/wallets/me')).body.data;
      expect(during.availableCents).toBe(before.availableCents - 10_000); // held while it is being paid

      await wallets.processWithdrawals();
      const after = (await call(grocer.token, 'get', '/wallets/me')).body.data;
      expect(after.balanceCents).toBe(before.balanceCents - 10_000);
      const list = (await call(grocer.token, 'get', '/wallets/me/withdrawals')).body.data;
      expect(list[0]).toMatchObject({ status: 'PAID', reference: expect.stringMatching(/^SIMB2C/) });
      const { rows } = await db.query(
        'SELECT w.phone_e164, u.phone_e164 AS own FROM withdrawals w JOIN users u ON u.id = w.requested_by WHERE w.id = $1',
        [list[0].id],
      );
      expect(rows[0].phone_e164).toBe(rows[0].own);
      // A body with a phone number is refused outright.
      const other = await call(
        grocer.token,
        'post',
        '/wallets/me/withdrawals',
        { amountCents: 10_000, phone: '0722000000' },
        {
          'Idempotency-Key': `w-${uniq()}-${uniq()}`,
        },
      );
      expect(other.status).toBe(422);
    } finally {
      await setSetting('withdrawals.min_cents', 10_000);
    }
  });

  it('sends larger withdrawals to an admin, whose decision is audited', async () => {
    await setSetting('withdrawals.auto_approve_max_cents', 0);
    await setSetting('withdrawals.min_cents', 100);
    try {
      const w1 = (await withdraw(electronics.token, 1_000)).body.data;
      const w2 = (await withdraw(electronics.token, 1_000)).body.data;
      expect(w1.status).toBe('REQUESTED');

      const queue = (await call(admin.token, 'get', '/admin/finance/withdrawals?status=REQUESTED')).body.data;
      expect(queue.map((w) => w.id)).toEqual(expect.arrayContaining([w1.id, w2.id]));

      const ok = await call(admin.token, 'post', `/admin/finance/withdrawals/${w1.id}/approve`, { note: 'Checked' });
      expect(ok.body.data.status).toBe('APPROVED');
      const no = await call(admin.token, 'post', `/admin/finance/withdrawals/${w2.id}/reject`, {
        reason: 'Duplicate request',
      });
      expect(no.body.data.status).toBe('REJECTED');
      expect((await call(admin.token, 'post', `/admin/finance/withdrawals/${w2.id}/approve`, {})).body.errorCode).toBe(
        'INVALID_STATE',
      );

      const { rows } = await db.query(`SELECT action FROM audit_logs WHERE target_id = ANY($1::text[]) ORDER BY id`, [
        [w1.id, w2.id],
      ]);
      expect(rows.map((r) => r.action)).toEqual(['WITHDRAWAL_APPROVED', 'WITHDRAWAL_REJECTED']);
      await wallets.processWithdrawals();
      expect((await db.query('SELECT status FROM withdrawals WHERE id = $1', [w1.id])).rows[0].status).toBe('PAID');
    } finally {
      await setSetting('withdrawals.auto_approve_max_cents', originalAutoApprove);
      await setSetting('withdrawals.min_cents', 10_000);
    }
  });

  it('lets a suspended vendor still withdraw what they already earned', async () => {
    await setSetting('withdrawals.min_cents', 100);
    try {
      const suspended = await call(admin.token, 'post', `/admin/vendors/${electronics.userId}/suspend`, {
        reason: 'Investigating late deliveries',
      });
      expect(suspended.status).toBe(200);
      const res = await withdraw(electronics.token, 1_000);
      expect(res.status).toBe(201);
    } finally {
      await call(admin.token, 'post', `/admin/vendors/${electronics.userId}/reactivate`, { reason: 'Test finished' });
      // Suspension closes the shop; reactivation leaves reopening to the vendor.
      await db.query('UPDATE shops SET is_open = true WHERE id = $1', [electronics.shop.id]);
      await setSetting('withdrawals.min_cents', 10_000);
    }
  });

  it('settles asynchronous M-Pesa payout results (and leaves timeouts for a human)', async () => {
    const wallet = await walletOf('RIDER', rider.userId);
    const insert = async (conversationId) =>
      (
        await db.query(
          `INSERT INTO withdrawals (wallet_id, amount_cents, phone_e164, status, requested_by, provider_conversation_id)
           VALUES ($1, 100, $2, 'PROCESSING', $3, $4) RETURNING id`,
          [wallet.id, PAYER, rider.userId, conversationId],
        )
      ).rows[0].id;
    const okId = await insert(`AG_OK_${uniq()}`);
    const slowId = await insert(`AG_SLOW_${uniq()}`);
    const post = (kind, conversationId, code) =>
      request(app)
        .post(`/api/v1/payments/mpesa/${kind}/${config.payments.callbackToken}`)
        .send({
          Result: {
            ConversationID: conversationId,
            ResultCode: code,
            ResultDesc: 'done',
            TransactionID: `TX${uniq()}`,
          },
        });

    const okConv = (await db.query('SELECT provider_conversation_id FROM withdrawals WHERE id = $1', [okId])).rows[0];
    const slowConv = (await db.query('SELECT provider_conversation_id FROM withdrawals WHERE id = $1', [slowId]))
      .rows[0];
    expect((await post('b2c-result', okConv.provider_conversation_id, 0)).body.ResultCode).toBe(0);
    await post('b2c-timeout', slowConv.provider_conversation_id, 1);
    const { rows } = await db.query('SELECT id, status FROM withdrawals WHERE id = ANY($1::uuid[])', [[okId, slowId]]);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.status]));
    expect(byId).toEqual({ [okId]: 'PAID', [slowId]: 'PROCESSING' });
    expect((await request(app).post('/api/v1/payments/mpesa/b2c-result/wrong').send({})).status).toBe(404);
  });

  it('only vendors and riders have wallets', async () => {
    const customer = await verifiedCustomer(app);
    expect((await call(customer.token, 'get', '/wallets/me')).status).toBe(403);
  });
});

// -----------------------------------------------------------------------------
describe('admin finance', () => {
  it('lists payments and the ledger, and exports it as an audited CSV', async () => {
    const o = await paidOrder();
    const payments = await call(admin.token, 'get', `/admin/finance/payments?q=${o.order.orderNumber}`);
    expect(payments.body.data).toHaveLength(1);
    const detail = (await call(admin.token, 'get', `/admin/finance/payments/${o.payment.paymentId}`)).body.data;
    expect(detail.callbacks[0]).toMatchObject({ resultCode: '0' });
    expect(JSON.stringify(detail)).not.toContain('254711223344'); // the payer's number stays masked

    const ledger = (await call(admin.token, 'get', `/admin/finance/transactions?q=${o.order.orderNumber}`)).body.data;
    expect(ledger.map((t) => t.type)).toEqual(['CUSTOMER_PAYMENT', 'CUSTOMER_PAYMENT']);

    const csv = await request(app)
      .get(`/api/v1/admin/finance/transactions/export?q=${o.order.orderNumber}`)
      .set(bearer(admin.token));
    expect(csv.headers['content-type']).toContain('text/csv');
    const lines = csv.text.trim().split('\r\n');
    expect(lines[0]).toContain('journal_id');
    expect(lines).toHaveLength(3);
    const { rows } = await db.query(
      `SELECT actor_user_id FROM audit_logs WHERE action = 'TRANSACTIONS_EXPORTED' ORDER BY id DESC LIMIT 1`,
    );
    expect(rows[0].actor_user_id).toBe(admin.id);

    const summary = (await call(admin.token, 'get', '/admin/finance/summary')).body.data;
    expect(summary.systemAccounts).toHaveProperty('ORDER_ESCROW');
    expect(summary.customerPayments.cents).toBeGreaterThan(0);
  });

  it('protects CSV exports against spreadsheet formula injection', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+254700')).toBe("'+254700");
    expect(csvCell('plain')).toBe('plain');
  });

  it('issues manual refunds only within what was paid, audited, funded correctly', async () => {
    const o = await paidOrder();
    const early = await call(admin.token, 'post', '/admin/finance/refunds', {
      paymentId: o.payment.paymentId,
      amountCents: 5_000,
      reason: 'Customer complaint',
    });
    expect(early.body.errorCode).toBe('INVALID_STATE'); // order still in progress

    await deliver(o);
    const tooMuch = await call(admin.token, 'post', '/admin/finance/refunds', {
      paymentId: o.payment.paymentId,
      amountCents: o.order.totals.totalCents + 100,
      reason: 'Customer complaint',
    });
    expect(tooMuch.body.errorCode).toBe('REFUND_TOO_LARGE');

    const revenueBefore = await orderNet(o.order.id, 'PLATFORM_REVENUE');
    const ok = await call(admin.token, 'post', '/admin/finance/refunds', {
      paymentId: o.payment.paymentId,
      amountCents: 5_000,
      reason: 'One item arrived damaged',
    });
    expect(ok.status).toBe(201);
    // Settled already: AfriCart pays it; the vendor's and rider's earnings are untouched.
    expect(await orderNet(o.order.id, 'PLATFORM_REVENUE')).toBe(revenueBefore - 5_000);
    const { rows } = await db.query(
      `SELECT new_value->>'fundedFrom' AS source FROM audit_logs WHERE action = 'REFUND_ISSUED' AND target_id = $1`,
      [o.payment.paymentId],
    );
    expect(rows[0].source).toBe('PLATFORM_REVENUE');
    await settlement.processRefunds();
    expect((await paymentRow(o.payment.paymentId)).status).toBe('PARTIALLY_REFUNDED');
    expect((await orderRow(o.order.id)).status).toBe('DELIVERED');
  });

  it('keeps the whole ledger balanced', async () => {
    expect(await ledgerTotal()).toBe(0);
    const { rows } = await db.query(
      `SELECT journal_id FROM transactions GROUP BY journal_id
        HAVING sum(CASE direction WHEN 'DEBIT' THEN amount_cents ELSE -amount_cents END) <> 0`,
    );
    expect(rows).toHaveLength(0);
  });
});
