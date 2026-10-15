'use strict';

/**
 * Super Admin financial management: versioned pricing rules (commission brackets,
 * rider share, delivery formula), the transactions dashboard, corrections and
 * wallet adjustments with second-person approval, re-authentication,
 * idempotency, concurrency, rollback, refunds, reconciliation, audit and exports.
 */

const request = require('supertest');
const db = require('../src/config/database');
const settings = require('../src/services/settings.service');
const ledger = require('../src/services/ledger.service');
const rules = require('../src/services/finance/pricingRules.service');
const { createApp } = require('../src/app');
const { PLACES, uniq } = require('./helpers/fixtures');
const { PASSWORD, bearer, adminLogin, vendorAccount, riderAccount } = require('./helpers/api');
const { flow, resetRiders } = require('./helpers/flow');

const app = createApp();
const shops = {};
const { paidOrder, deliver } = flow(app, shops);

let sa;
let sa2;
let admin;
const call = (token, method, url, body, headers = {}) =>
  request(app)
    [method](`/api/v1${url}`)
    .set({ ...bearer(token), ...headers })
    .send(body);
const fin = (token, method, path, body, headers) => call(token, method, `/super-admin/finance${path}`, body, headers);
const confirm = (token) => call(token, 'post', '/auth/reauthenticate', { password: PASSWORD });
const key = () => `fin-${uniq()}-${uniq()}`;

async function setSetting(k, value) {
  await db.query('UPDATE settings SET value = $2::jsonb WHERE key = $1', [k, JSON.stringify(value)]);
  settings.clearCache();
}
const walletOf = async (type, ownerId) =>
  Number(
    (await db.query('SELECT balance_cents FROM wallets WHERE owner_type = $1 AND owner_id = $2', [type, ownerId]))
      .rows[0].balance_cents,
  );
const ledgerSum = async () =>
  Number((await db.query('SELECT coalesce(sum(balance_cents), 0) AS s FROM wallets')).rows[0].s);

beforeAll(async () => {
  shops.grocer = await vendorAccount(app, { place: PLACES.westlands, name: `Fin Grocer ${uniq()}` });
  shops.electronics = await vendorAccount(app, { place: PLACES.nairobiCbd, name: `Fin Electronics ${uniq()}` });
  sa = await adminLogin(app, { role: 'SUPER_ADMIN', fullName: 'Achieng Finance' });
  sa2 = await adminLogin(app, { role: 'SUPER_ADMIN', fullName: 'Mutua Approver' });
  admin = await adminLogin(app, { role: 'ADMIN', fullName: 'Ordinary Admin' });
  await confirm(sa.token);
  await confirm(sa2.token);
});
afterAll(() => db.close());

// -----------------------------------------------------------------------------
describe('pricing formulas (the agreed rules, version 2)', () => {
  let cfg;
  beforeAll(async () => {
    cfg = (await db.query('SELECT config FROM pricing_rule_versions WHERE version = 2')).rows[0].config;
  });

  it('charges 10% up to and including KSh 999 and 8.7% above, per shop part', () => {
    const c = (cents) => rules.vendorCommission(cfg, [{ lineTotalCents: cents }]);
    expect(c(50_000)).toMatchObject({ bracketBps: 1000, commissionCents: 5_000 });
    expect(c(99_900)).toMatchObject({ bracketBps: 1000, commissionCents: 9_990 }); // exactly KSh 999
    expect(c(100_000)).toMatchObject({ bracketBps: 870, commissionCents: 8_700 }); // KSh 1,000
    expect(c(1_000_000)).toMatchObject({ bracketBps: 870, commissionCents: 87_000, vendorPayoutCents: 913_000 });
  });

  it('keeps a category’s own rate, item by item, when overrides are on', () => {
    const items = [
      { lineTotalCents: 100_000, categoryId: 5 },
      { lineTotalCents: 100_000, categoryId: 2 },
    ];
    expect(rules.vendorCommission(cfg, items, { 5: 500 }).commissionCents).toBe(5_000 + 8_700);
    const off = { ...cfg, vendorCommission: { ...cfg.vendorCommission, categoryOverrides: false } };
    expect(rules.vendorCommission(off, items, { 5: 500 }).commissionCents).toBe(17_400);
  });

  it('delivery: KSh 60 covers 3 km, then KSh 18/km, rounded to the nearest KSh 10; rider keeps 80%', () => {
    const fee = (km, stops = 1) => rules.deliveryFee(cfg, km, stops);
    expect(fee(0.5)).toBe(6_000);
    expect(fee(3)).toBe(6_000);
    expect(fee(5)).toBe(10_000); // 60 + 2 x 18 = 96 -> 100
    expect(fee(10)).toBe(19_000); // 60 + 7 x 18 = 186 -> 190
    expect(fee(3, 2)).toBe(11_000); // + KSh 50 for the second shop
    expect(fee(200)).toBe(150_000); // the KSh 1,500 maximum
    expect(rules.riderEarning(cfg, 19_000)).toBe(15_200); // AfriCart keeps 20%
  });
});

// -----------------------------------------------------------------------------
describe('pricing rules versions', () => {
  const baseConfig = async () =>
    (await fin(sa.token, 'get', '/pricing')).body.data.versions.find((v) => v.status === 'IN_FORCE').config;

  it('needs a recent password check, and only Super Admins', async () => {
    const fresh = await adminLogin(app, { role: 'SUPER_ADMIN', fullName: 'Not Confirmed' });
    const config = await baseConfig();
    const res = await fin(fresh.token, 'post', '/pricing', { config, reason: 'Trying without the password check' });
    expect([res.status, res.body.errorCode]).toEqual([403, 'REAUTH_REQUIRED']);
    const wrong = await call(fresh.token, 'post', '/auth/reauthenticate', { password: 'Not-the-password-1' });
    expect([wrong.status, wrong.body.errorCode]).toEqual([401, 'INVALID_CREDENTIALS']);

    expect((await fin(admin.token, 'get', '/pricing')).status).toBe(403); // ordinary admin
    expect((await fin(shops.grocer.token, 'get', '/pricing')).status).toBe(403); // a vendor
    // The finance permissions can never be given to another role.
    const role = await call(sa.token, 'post', '/super-admin/roles', {
      code: `FIN_${uniq()
        .toUpperCase()
        .replace(/[^A-Z]/g, '')
        .slice(0, 8)}`,
      name: 'Finance helper',
      permissions: ['finance.view'],
    });
    expect(role.status).toBe(403);
  });

  it('validates the rules', async () => {
    const config = await baseConfig();
    const bad = async (change, field) => {
      const c = structuredClone(config);
      change(c);
      const res = await fin(sa.token, 'post', '/pricing', { config: c, reason: 'Validation test run' });
      expect(res.status).toBe(422);
      if (field) expect(res.body.details.map((d) => d.field)).toContain(field);
    };
    await bad((c) => (c.riderShareBps = -5), 'riderShareBps');
    await bad((c) => (c.vendorCommission.brackets[0].bps = 6000), 'vendorCommission.brackets.0.bps');
    await bad(
      (c) => (c.vendorCommission.brackets = [{ upToCents: 99_900, bps: 1000 }]),
      'vendorCommission.brackets.0.upToCents',
    );
    await bad(
      (c) =>
        (c.vendorCommission.brackets = [
          { upToCents: 99_900, bps: 1000 },
          { upToCents: 50_000, bps: 900 },
          { upToCents: null, bps: 870 },
        ]),
      'vendorCommission.brackets.1.upToCents',
    );
    await bad((c) => (c.delivery.minCents = c.delivery.maxCents + 100), 'delivery.minCents');
    await bad((c) => (c.delivery.perKmCents = 1850), 'delivery');
    const past = await fin(sa.token, 'post', '/pricing', {
      config: { ...config, riderShareBps: 7900 },
      effectiveFrom: new Date(Date.now() - 86_400_000).toISOString(),
      reason: 'Back-dating is not allowed',
    });
    expect(past.body.details[0].field).toBe('effectiveFrom');
  });

  it('schedules a future change without touching today’s orders, previews it, and can cancel it', async () => {
    const config = await baseConfig();
    const proposed = structuredClone(config);
    proposed.vendorCommission.brackets[1].bps = 800;
    const preview = await fin(sa.token, 'post', '/pricing/preview', { config: proposed, days: 30 });
    expect(preview.status).toBe(200);
    expect(preview.body.data.examples.commission.find((e) => e.subtotalCents === 100_000)).toMatchObject({
      current: 8_700,
      proposed: 8_000,
    });

    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    const res = await fin(sa.token, 'post', '/pricing', {
      config: proposed,
      effectiveFrom: tomorrow,
      reason: 'Lower commission for big baskets from tomorrow',
      reference: 'BOARD-2026-11',
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'SCHEDULED', reference: 'BOARD-2026-11' });
    const version = res.body.data.version;
    expect((await rules.inForce()).config.vendorCommission.brackets[1].bps).toBe(870); // not yet

    const audit = (
      await db.query(`SELECT * FROM audit_logs WHERE action = 'PRICING_RULES_SCHEDULED' AND target_id = $1`, [
        String(version),
      ])
    ).rows[0];
    expect(audit.new_value.changes).toEqual([
      {
        field: 'vendorCommission.brackets',
        from: config.vendorCommission.brackets,
        to: proposed.vendorCommission.brackets,
      },
    ]);

    const cancelled = await fin(sa.token, 'post', `/pricing/${version}/cancel`, {
      reason: 'The board changed its mind',
    });
    expect(cancelled.body.data.status).toBe('CANCELLED');
    // The version in force cannot be cancelled, and versions are never deleted or edited.
    const inForce = (await rules.inForce()).version;
    expect(
      (await fin(sa.token, 'post', `/pricing/${inForce}/cancel`, { reason: 'Cancel the live version' })).body.errorCode,
    ).toBe('INVALID_STATE');
    await expect(db.query('DELETE FROM pricing_rule_versions WHERE version = $1', [version])).rejects.toThrow(
      /cannot be deleted/,
    );
    await expect(
      db.query(`UPDATE pricing_rule_versions SET reason = 'edited history' WHERE version = 1`),
    ).rejects.toThrow();
  });

  it('restores an older version as a new version (the past stays as it was)', async () => {
    const before = (await rules.inForce()).version;
    const res = await fin(sa.token, 'post', '/pricing/1/restore', { reason: 'Testing restore of the old rules' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ restoredFrom: 1, status: 'IN_FORCE' });
    expect((await rules.inForce()).config.vendorCommission.brackets).toEqual([{ upToCents: null, bps: 1000 }]);
    // Back to the agreed rules.
    const back = await fin(sa.token, 'post', '/pricing/2/restore', { reason: 'Back to the agreed brackets' });
    expect(back.status).toBe(201);
    expect(before).toBeLessThan(back.body.data.version);
    expect((await rules.inForce()).config.vendorCommission.brackets).toHaveLength(2);
  });
});

// -----------------------------------------------------------------------------
describe('transactions, corrections and adjustments', () => {
  let order; // a delivered, settled order
  let rider;
  beforeAll(async () => {
    await resetRiders();
    order = await paidOrder();
    rider = await deliver(order);
  });

  it('lists the paid order with its full split and the original rates', async () => {
    const res = await fin(sa.token, 'get', `/transactions?orderNumber=${order.order.orderNumber}`);
    expect(res.status).toBe(200);
    const t = res.body.data[0];
    expect(t).toMatchObject({
      orderNumber: order.order.orderNumber,
      revenueStatus: 'CONFIRMED',
      payment: { method: 'M-Pesa', status: 'SUCCESSFUL' },
      refundStatus: 'NONE',
      rider: { id: rider.userId },
    });
    expect(t.vendorCommission.amountCents + t.vendorPayableCents).toBe(t.subtotalCents);
    expect(t.africartRevenueCents).toBe(
      t.vendorCommission.amountCents + t.riderCommission.amountCents + t.serviceFeeCents,
    );
    expect(JSON.stringify(t)).not.toMatch(/\+2547|phone/i); // no customer phone numbers

    const detail = (await fin(sa.token, 'get', `/transactions/${order.order.id}`)).body.data;
    expect(detail.pricing.version).toBeGreaterThan(0);
    expect(detail.parts).toHaveLength(2);
    expect(detail.ledger.some((l) => l.type === 'VENDOR_EARNING')).toBe(true);
    expect(detail.commissions.every((c) => c.pricingVersion === detail.pricing.version)).toBe(true);
  });

  it('corrects a vendor commission with a separate, linked journal (the original stays)', async () => {
    const part = order.grocerPart;
    const { rows: before } = await db.query('SELECT * FROM order_vendors WHERE id = $1', [part]);
    const vendorBefore = await walletOf('VENDOR', shops.grocer.userId);
    const sumBefore = await ledgerSum();
    const proposed = before[0].commission_cents - 500; // AfriCart took KSh 5 too much

    const preview = await fin(sa.token, 'post', '/adjustments/preview', {
      kind: 'VENDOR_COMMISSION',
      input: { orderVendorId: part, correctCommissionCents: proposed },
    });
    expect(preview.body.data).toMatchObject({ approvalRequired: false, details: { differenceCents: -500 } });

    const k = key();
    const body = {
      kind: 'VENDOR_COMMISSION',
      category: 'INCORRECT_VENDOR_COMMISSION',
      input: { orderVendorId: part, correctCommissionCents: proposed },
      reason: 'Promo items should not have been charged commission',
      evidenceReference: 'Ticket SUP-1042',
    };
    const res = await fin(sa.token, 'post', '/adjustments', body, { 'Idempotency-Key': k });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      status: 'COMPLETED',
      approvalRequired: false,
      reference: expect.stringMatching(/^ADJ-\d{6}$/),
    });
    expect(res.body.data.result.checks).toMatchObject({ allWalletsSumToZero: true });

    // Retrying the same request does not apply it twice; a different body with the same key is refused.
    const retry = await fin(sa.token, 'post', '/adjustments', body, { 'Idempotency-Key': k });
    expect([retry.status, retry.body.data.id, retry.body.data.replayed]).toEqual([200, res.body.data.id, true]);
    const reused = await fin(
      sa.token,
      'post',
      '/adjustments',
      { ...body, reason: 'A different reason this time' },
      { 'Idempotency-Key': k },
    );
    expect(reused.body.errorCode).toBe('IDEMPOTENCY_KEY_REUSED');

    expect(await walletOf('VENDOR', shops.grocer.userId)).toBe(vendorBefore + 500);
    expect(await ledgerSum()).toBe(sumBefore);
    const { rows: after } = await db.query('SELECT * FROM order_vendors WHERE id = $1', [part]);
    expect(after[0].commission_cents).toBe(before[0].commission_cents); // history is not overwritten
    const { rows: lines } = await db.query(
      'SELECT direction, amount_cents, type FROM transactions WHERE adjustment_id = $1 ORDER BY line_no',
      [res.body.data.id],
    );
    expect(lines).toEqual([
      { direction: 'DEBIT', amount_cents: 500, type: 'ADJUSTMENT' },
      { direction: 'CREDIT', amount_cents: 500, type: 'ADJUSTMENT' },
    ]);
    const detail = (await fin(sa.token, 'get', `/transactions/${order.order.id}`)).body.data;
    const p = detail.parts.find((x) => x.id === part);
    expect(p.original.commissionCents).toBe(before[0].commission_cents);
    expect(p.current.commissionCents).toBe(proposed);
    expect((await fin(sa.token, 'get', '/transactions?adjusted=true')).body.data.map((t) => t.orderId)).toContain(
      order.order.id,
    );

    // The request itself can never be edited or deleted.
    await expect(
      db.query(`UPDATE financial_adjustments SET reason = 'changed later' WHERE id = $1`, [res.body.data.id]),
    ).rejects.toThrow(/final/);
    await expect(db.query('DELETE FROM financial_adjustments WHERE id = $1', [res.body.data.id])).rejects.toThrow(
      /cannot be deleted/,
    );
  });

  it('needs a second Super Admin for large corrections; nobody approves their own', async () => {
    await setSetting('finance.approval_threshold_cents', 1000); // KSh 10 for this test
    try {
      const res = await fin(
        sa.token,
        'post',
        '/adjustments',
        {
          kind: 'RIDER_EARNING',
          category: 'INCORRECT_RIDER_COMMISSION',
          input: {
            deliveryId: order.deliveryId,
            correctRiderEarningCents:
              (await db.query('SELECT rider_earning_cents FROM deliveries WHERE id = $1', [order.deliveryId])).rows[0]
                .rider_earning_cents + 2000,
          },
          reason: 'The rider waited 40 minutes at the shop; agreed waiting pay',
        },
        { 'Idempotency-Key': key() },
      );
      expect(res.body.data).toMatchObject({ status: 'PENDING_APPROVAL', approvalRequired: true });
      expect(res.body.data.approvalReason).toMatch(/or more/);
      const id = res.body.data.id;
      const riderBefore = await walletOf('RIDER', rider.userId);

      // A second request for the same delivery waits until this one is decided.
      const second = await fin(
        sa2.token,
        'post',
        '/adjustments',
        {
          kind: 'RIDER_EARNING',
          category: 'INCORRECT_RIDER_PAYABLE',
          input: { deliveryId: order.deliveryId, correctRiderEarningCents: 1 },
          reason: 'A conflicting correction request',
        },
        { 'Idempotency-Key': key() },
      );
      expect(second.body.errorCode).toBe('INVALID_STATE');

      expect((await fin(sa.token, 'post', `/adjustments/${id}/approve`, {})).status).toBe(403); // own request
      expect((await fin(admin.token, 'post', `/adjustments/${id}/approve`, {})).status).toBe(403); // not a Super Admin
      const approved = await fin(sa2.token, 'post', `/adjustments/${id}/approve`, { note: 'Checked the rider log' });
      expect(approved.body.data).toMatchObject({ status: 'COMPLETED', decidedBy: { fullName: 'Mutua Approver' } });
      expect(await walletOf('RIDER', rider.userId)).toBe(riderBefore + 2000);

      const actions = (await db.query('SELECT action FROM audit_logs WHERE target_id = $1 ORDER BY id', [id])).rows.map(
        (r) => r.action,
      );
      expect(actions).toEqual(['FINANCE_ADJUSTMENT_REQUESTED', 'FINANCE_ADJUSTMENT_APPROVED']);
    } finally {
      await setSetting('finance.approval_threshold_cents', 500_000);
    }
  });

  it('rejects, and refuses a stale request whose values changed in the meantime', async () => {
    const vendorBefore = await walletOf('VENDOR', shops.electronics.userId);
    const debitBig = (reason) =>
      fin(
        sa.token,
        'post',
        '/adjustments',
        {
          kind: 'WALLET_ADJUSTMENT',
          category: 'OVERPAYMENT_RECOVERY',
          input: {
            ownerType: 'VENDOR',
            ownerId: shops.electronics.userId,
            direction: 'DEBIT',
            amountCents: vendorBefore + 10_000,
          },
          reason,
        },
        { 'Idempotency-Key': key() },
      );
    const first = await debitBig('Recover a double payout made by mistake');
    expect(first.body.data).toMatchObject({ status: 'PENDING_APPROVAL' });
    expect(first.body.data.approvalReason).toMatch(/below zero/);
    const rejected = await fin(sa2.token, 'post', `/adjustments/${first.body.data.id}/reject`, {
      note: 'Recover through the vendor directly',
    });
    expect(rejected.body.data).toMatchObject({
      status: 'REJECTED',
      decisionNote: 'Recover through the vendor directly',
    });
    expect(await walletOf('VENDOR', shops.electronics.userId)).toBe(vendorBefore);

    const second = await debitBig('Recover a double payout made by mistake (again)');
    // The wallet changes before approval (e.g. a new settlement) ...
    const revenue = await ledger.systemWallet(db, 'PLATFORM_REVENUE');
    const wallet = await ledger.ownerWallet(db, 'VENDOR', shops.electronics.userId);
    await db.withTransaction((c) =>
      ledger.postJournal(c, [ledger.debit(revenue, 100, 'ADJUSTMENT'), ledger.credit(wallet, 100, 'ADJUSTMENT')], {
        reference: `TEST-${uniq()}`,
      }),
    );
    // ... so approving it would apply an out-of-date calculation: refused and recorded as failed.
    const stale = await fin(sa2.token, 'post', `/adjustments/${second.body.data.id}/approve`, {});
    expect(stale.body.errorCode).toBe('STALE_ADJUSTMENT');
    expect((await fin(sa.token, 'get', `/adjustments/${second.body.data.id}`)).body.data).toMatchObject({
      status: 'FAILED',
      result: { error: 'STALE_ADJUSTMENT' },
    });
  });

  it('rolls everything back when applying fails half-way', async () => {
    const before = await walletOf('VENDOR', shops.grocer.userId);
    const spy = jest
      .spyOn(ledger, 'postJournal')
      .mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: '53100' }));
    try {
      const res = await fin(
        sa.token,
        'post',
        '/adjustments',
        {
          kind: 'WALLET_ADJUSTMENT',
          category: 'GOODWILL_CREDIT',
          input: { ownerType: 'VENDOR', ownerId: shops.grocer.userId, direction: 'CREDIT', amountCents: 300 },
          reason: 'Goodwill credit after the outage',
        },
        { 'Idempotency-Key': key() },
      );
      expect(res.status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(await walletOf('VENDOR', shops.grocer.userId)).toBe(before);
    const { rows } = await db.query(
      `SELECT a.status, (SELECT count(*) FROM transactions t WHERE t.adjustment_id = a.id) AS lines
         FROM financial_adjustments a WHERE a.reason = 'Goodwill credit after the outage'`,
    );
    expect(rows).toEqual([{ status: 'PENDING_APPROVAL', lines: 0 }]); // saved request, nothing applied; it can be cancelled
  });

  it('handles concurrent corrections of the same thing safely', async () => {
    const part = order.electronicsPart;
    const { rows } = await db.query('SELECT commission_cents FROM order_vendors WHERE id = $1', [part]);
    const vendorBefore = await walletOf('VENDOR', shops.electronics.userId);
    const send = (cents) =>
      fin(
        sa.token,
        'post',
        '/adjustments',
        {
          kind: 'VENDOR_COMMISSION',
          category: 'INCORRECT_VENDOR_COMMISSION',
          input: { orderVendorId: part, correctCommissionCents: cents },
          reason: 'Concurrent correction test',
        },
        { 'Idempotency-Key': key() },
      );
    const results = await Promise.all([send(rows[0].commission_cents - 100), send(rows[0].commission_cents - 200)]);
    const done = results.filter((r) => r.body.data && r.body.data.status === 'COMPLETED').map((r) => r.body.data);
    expect(done.length).toBeGreaterThanOrEqual(1);
    const applied = done.reduce((n, a) => n - a.details.differenceCents, 0);
    expect(await walletOf('VENDOR', shops.electronics.userId)).toBe(vendorBefore + applied);
    expect(await ledgerSum()).toBe(0);
  });

  it('reverses a duplicated internal journal once, with approval', async () => {
    const revenue = await ledger.systemWallet(db, 'PLATFORM_REVENUE');
    const wallet = await ledger.ownerWallet(db, 'RIDER', rider.userId);
    const post = () =>
      db.withTransaction((c) =>
        ledger.postJournal(
          c,
          [ledger.debit(revenue, 700, 'RIDER_EARNING'), ledger.credit(wallet, 700, 'RIDER_EARNING')],
          {
            reference: order.order.orderNumber,
            orderId: order.order.id,
          },
        ),
      );
    const original = await post();
    const duplicate = await post(); // the bug: the same booking twice
    const riderBefore = await walletOf('RIDER', rider.userId);
    const res = await fin(
      sa.token,
      'post',
      '/adjustments',
      {
        kind: 'DUPLICATE_JOURNAL',
        category: 'DUPLICATE_LEDGER_ENTRY',
        input: { journalId: duplicate, duplicateOfJournalId: original },
        reason: 'Settlement retried twice after a timeout',
      },
      { 'Idempotency-Key': key() },
    );
    expect(res.body.data).toMatchObject({ status: 'PENDING_APPROVAL' }); // always needs approval
    const approved = await fin(sa2.token, 'post', `/adjustments/${res.body.data.id}/approve`, {});
    expect(approved.body.data.status).toBe('COMPLETED');
    expect(await walletOf('RIDER', rider.userId)).toBe(riderBefore - 700);
    const { rows } = await db.query(
      `SELECT count(*)::int AS n FROM transactions WHERE type = 'REVERSAL' AND reverses_id IS NOT NULL AND adjustment_id = $1`,
      [res.body.data.id],
    );
    expect(rows[0].n).toBe(2);
    const again = await fin(sa.token, 'post', '/adjustments/preview', {
      kind: 'DUPLICATE_JOURNAL',
      input: { journalId: duplicate, duplicateOfJournalId: original },
    });
    expect(again.body.errorCode).toBe('INVALID_STATE');
  });

  it('refunds an overcharged customer through M-Pesa (not marked paid until confirmed)', async () => {
    const res = await fin(
      sa.token,
      'post',
      '/adjustments',
      {
        kind: 'CUSTOMER_REFUND',
        category: 'INCORRECT_DELIVERY_CHARGE',
        input: { paymentId: order.payment.paymentId, amountCents: 2000 },
        reason: 'Delivery fee charged for a longer route than used',
      },
      { 'Idempotency-Key': key() },
    );
    expect(res.body.data).toMatchObject({ status: 'COMPLETED', refund: { status: 'PENDING' } });
    const { rows } = await db.query('SELECT status, amount_cents, completed_at FROM refunds WHERE id = $1', [
      res.body.data.refund.id,
    ]);
    expect(rows[0]).toMatchObject({ status: 'PENDING', amount_cents: 2000, completed_at: null });
    const tooMuch = await fin(sa.token, 'post', '/adjustments/preview', {
      kind: 'CUSTOMER_REFUND',
      input: { paymentId: order.payment.paymentId, amountCents: 100_000_000 },
    });
    expect(tooMuch.body.errorCode).toBe('REFUND_TOO_LARGE');
  });

  it('checks a payment with M-Pesa and records the answer without changing it by hand', async () => {
    const res = await fin(
      sa.token,
      'post',
      '/adjustments',
      {
        kind: 'PAYMENT_RECONCILIATION',
        category: 'PROVIDER_DISCREPANCY',
        input: { paymentId: order.payment.paymentId },
        reason: 'Customer says the receipt number is different',
      },
      { 'Idempotency-Key': key() },
    );
    expect(res.body.data).toMatchObject({ status: 'COMPLETED', amountCents: 0 });
    expect(res.body.data.result.provider).toMatchObject({
      asked: true,
      match: true,
      provider: { state: 'SUCCESSFUL' },
    });
  });

  it('refuses a wallet adjustment that bypasses a settled order’s correction', async () => {
    const res = await fin(sa.token, 'post', '/adjustments/preview', {
      kind: 'WALLET_ADJUSTMENT',
      input: {
        ownerType: 'VENDOR',
        ownerId: shops.grocer.userId,
        direction: 'CREDIT',
        amountCents: 100,
        orderId: order.order.id,
      },
    });
    expect(res.body.errorCode).toBe('INVALID_STATE');
    expect(res.body.message).toMatch(/Correct Transaction/);
  });

  it('keeps an audit trail, filters it, and exports CSV and PDF (also audited)', async () => {
    const history = await fin(sa.token, 'get', '/audit?action=FINANCE_ADJUSTMENT_APPROVED');
    expect(history.body.data.length).toBeGreaterThanOrEqual(2);
    expect(history.body.data[0]).toMatchObject({
      actor: { name: expect.any(String) },
      target: { type: 'FINANCIAL_ADJUSTMENT' },
    });
    expect((await fin(admin.token, 'get', '/audit')).status).toBe(403);

    const csv = await fin(sa.token, 'get', `/transactions/export?format=csv&orderNumber=${order.order.orderNumber}`);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text.split('\r\n')[0]).toMatch(/^transaction_id,order,customer/);
    expect(csv.text).toContain(order.order.orderNumber);
    const pdf = await fin(sa.token, 'get', '/summary/export?format=pdf')
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.body.subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
    const exported = (
      await db.query(
        `SELECT count(*)::int AS n FROM audit_logs WHERE action = 'FINANCE_EXPORTED' AND actor_user_id = $1`,
        [sa.id],
      )
    ).rows[0].n;
    expect(exported).toBeGreaterThanOrEqual(2);
  });

  it('attaches evidence, lists and cancels a request, and exports the audit history', async () => {
    const sharp = require('sharp');
    const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#0f7b5f' } })
      .png()
      .toBuffer();
    const up = await request(app)
      .post('/api/v1/super-admin/finance/evidence')
      .set(bearer(sa.token))
      .attach('file', png, 'statement.png');
    expect(up.status).toBe(201);
    expect(up.body.data.evidenceKey).toMatch(/^finance-evidence\//);

    await setSetting('finance.approval_threshold_cents', 100);
    let id;
    try {
      const res = await fin(
        sa.token,
        'post',
        '/adjustments',
        {
          kind: 'WALLET_ADJUSTMENT',
          category: 'GOODWILL_CREDIT',
          input: { ownerType: 'RIDER', ownerId: rider.userId, direction: 'CREDIT', amountCents: 500 },
          reason: 'Goodwill credit for a long wait at the shop',
          evidenceKey: up.body.data.evidenceKey,
        },
        { 'Idempotency-Key': key() },
      );
      expect(res.body.data).toMatchObject({ status: 'PENDING_APPROVAL', hasEvidenceFile: true });
      id = res.body.data.id;
    } finally {
      await setSetting('finance.approval_threshold_cents', 500_000);
    }
    const file = await fin(sa.token, 'get', `/adjustments/${id}/evidence`);
    expect([file.status, file.headers['content-type']]).toEqual([200, 'image/webp']); // photos are re-encoded on upload

    const waiting = await fin(sa.token, 'get', '/adjustments?status=PENDING_APPROVAL');
    expect(waiting.body.data.map((a) => a.id)).toContain(id);
    expect((await fin(sa2.token, 'post', `/adjustments/${id}/cancel`, {})).body.errorCode).toBe('FORBIDDEN'); // not theirs
    const cancelled = await fin(sa.token, 'post', `/adjustments/${id}/cancel`, { note: 'Raised by mistake' });
    expect(cancelled.body.data.status).toBe('CANCELLED');

    const csv = await fin(sa.token, 'get', '/audit/export?format=csv&action=FINANCE_ADJUSTMENT_CANCELLED');
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain('FINANCE_ADJUSTMENT_CANCELLED');
  });

  it('summarises confirmed income separately from pending, refunds and adjustments', async () => {
    const pending = await paidOrder(); // paid, not delivered
    const s = (await fin(sa.token, 'get', '/summary')).body.data;
    expect(s.confirmed.completedOrders).toBeGreaterThanOrEqual(1);
    expect(s.pending.orders).toBeGreaterThanOrEqual(1);
    expect(s.pending.estimatedRevenueCents).toBeGreaterThan(0);
    expect(s.confirmed.netAfricartRevenueCents).toBe(
      s.confirmed.vendorCommissionCents +
        s.confirmed.riderCommissionCents +
        s.confirmed.serviceFeeCents +
        s.confirmed.revenueAdjustmentsCents -
        s.confirmed.refundsPaidByAfricartCents -
        s.confirmed.promoDiscountsPaidByAfricartCents, // AfriCart promo codes (UPDATE-7)
    );
    expect(s.adjustments.completed).toBeGreaterThanOrEqual(4);
    expect(s.rules.length).toBeGreaterThan(2);
    expect(s.discrepancies.find((d) => d.kind === 'LEDGER_IMBALANCE')).toBeUndefined();
    const forShop = (await fin(sa.token, 'get', `/summary?shopId=${shops.grocer.shop.id}`)).body.data;
    expect(forShop.confirmed.completedOrders).toBeLessThanOrEqual(s.confirmed.completedOrders);
    expect(pending.order.id).toBeTruthy();
  });
});

describe('the rest of AfriCart still works with versioned pricing', () => {
  it('a rider can still be created and the old settings are hidden', async () => {
    await riderAccount(app, { place: PLACES.westlands, fullName: 'Check Rider' });
    const list = (await call(sa.token, 'get', '/admin/settings')).body.data;
    expect(JSON.stringify(list)).not.toContain('delivery.fee.base_cents');
    expect(JSON.stringify(list)).toContain('finance.approval_threshold_cents');
  });
});
