import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import App from '../../../App';
import { fail, fakeApi, ok } from '../../../test/fakeApi';
import { adminUser, renderApp, signedIn } from '../../../test/render';

const SUPER = adminUser(['finance.view', 'finance.correct', 'finance.approve', 'finance.audit', 'commissions.edit'], ['SUPER_ADMIN']);

const TX = {
  transactionId: 'pay-1',
  orderId: 'o1',
  orderNumber: 'AFC-2610-ABC123',
  customer: { id: 'c1', name: 'Wanjiku Kamau' },
  shops: [{ id: 's1', name: 'Mama Njeri Groceries', county: 'Nairobi' }],
  rider: { id: 'r1', name: 'Otieno Rider' },
  placedAt: '2026-10-10T08:00:00Z',
  subtotalCents: 120_000,
  discountCents: 0,
  deliveryFeeCents: 10_000,
  serviceFeeCents: 0,
  totalCents: 130_000,
  vendorCommission: { rateBps: 870, rates: [870], amountCents: 10_440, originalCents: 10_440 },
  riderCommission: { africartShareBps: 2000, amountCents: 2_000 },
  vendorPayableCents: 109_560,
  riderPayableCents: 8_000,
  africartRevenueCents: 12_440,
  revenueStatus: 'CONFIRMED',
  payment: { method: 'M-Pesa', reference: 'QJK8X2ABCD', status: 'SUCCESSFUL' },
  orderStatus: 'DELIVERED',
  paymentStatus: 'SUCCESSFUL',
  refundStatus: 'NONE',
  refundedCents: 0,
  pricingVersion: 2,
  adjustments: 0,
  lastModifiedAt: '2026-10-10T09:00:00Z',
  lastModifiedBy: null,
};
const DETAIL = {
  ...TX,
  settled: true,
  settledAt: '2026-10-10T09:00:00Z',
  deliveryId: 'd1',
  pricing: { version: 2, rules: null, legacySettings: null, routeKm: 4.2, riderShareBps: 8000 },
  parts: [
    {
      id: 'ov1',
      status: 'PICKED_UP',
      shop: { id: 's1', name: 'Mama Njeri Groceries', county: 'Nairobi' },
      vendorId: 'v1',
      items: 3,
      subtotalCents: 120_000,
      bracketBps: 870,
      original: { commissionBps: 870, commissionCents: 10_440, vendorPayableCents: 109_560 },
      current: { commissionCents: 10_440, vendorPayableCents: 109_560 },
    },
  ],
  riderEarning: { originalCents: 8_000, currentCents: 8_000 },
  payments: [],
  refunds: [],
  ledger: [],
  commissions: [],
  adjustmentHistory: [],
};
const PREVIEW = {
  kind: 'VENDOR_COMMISSION',
  amountCents: 2_000,
  approvalRequired: false,
  approvalReasons: [],
  details: {
    original: { commissionCents: 10_440, commissionBps: 870 },
    current: { commissionCents: 10_440, vendorPayableCents: 109_560 },
    proposed: { commissionCents: 8_440, commissionBps: 703, vendorPayableCents: 111_560 },
    differenceCents: -2_000,
    balances: [
      { account: 'Vendor wallet (Mama Njeri Groceries)', beforeCents: 50_000, afterCents: 52_000 },
      { account: 'AfriCart revenue', beforeCents: 900_000, afterCents: 898_000 },
    ],
  },
};

describe('Financial management', () => {
  it('corrects a transaction: preview, confirm, password check, applied once with an idempotency key', async () => {
    const user = userEvent.setup();
    let attempts = 0;
    const fake = fakeApi({
      ...signedIn(SUPER),
      'GET /super-admin/finance/transactions': () => ok([TX], { meta: { page: 1, limit: 25, total: 1 } }),
      'GET /super-admin/finance/transactions/o1': () => ok(DETAIL),
      'POST /super-admin/finance/adjustments/preview': () => ok(PREVIEW),
      'POST /super-admin/finance/adjustments': () => {
        attempts += 1;
        return attempts === 1
          ? fail(403, 'REAUTH_REQUIRED', 'Please confirm your password to continue.')
          : ok({ id: 'a1', reference: 'ADJ-000042', status: 'COMPLETED', kind: 'VENDOR_COMMISSION', refund: null, result: {} }, {}, 201);
      },
      'POST /auth/reauthenticate': () => ok({ confirmedUntil: '2026-10-10T10:10:00Z' }),
    });
    renderApp(<App />, { route: '/financial-management?tab=transactions' });

    // The first test to load the finance pages: allow it time on a busy machine.
    await user.click(await screen.findByText('AFC-2610-ABC123', undefined, { timeout: 15_000 }));
    expect(screen.getAllByText('KSh 1,300').length).toBeGreaterThanOrEqual(2); // list and detail
    await user.click(await screen.findByRole('button', { name: 'Correct Transaction' }));
    await user.type(screen.getByLabelText('Correct commission (KSh)'), '84.40');
    await user.click(screen.getByRole('button', { name: 'Preview change' }));
    expect(await screen.findByText('Vendor wallet (Mama Njeri Groceries)')).toBeInTheDocument();
    expect(fake.callsTo('POST', '/super-admin/finance/adjustments/preview')[0].body).toEqual({
      kind: 'VENDOR_COMMISSION',
      input: { orderVendorId: 'ov1', correctCommissionCents: 8_440 },
    });

    const apply = screen.getByRole('button', { name: 'Apply correction' });
    expect(apply).toBeDisabled(); // needs a reason and the confirmation tick
    await user.type(screen.getByLabelText(/^Reason/), 'Promo items were charged commission by mistake');
    await user.click(screen.getByRole('checkbox', { name: /I checked the amounts/ }));
    await user.click(apply);

    // The server asks for the password again; the same request is then retried.
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it’s you' });
    await user.type(within(dialog).getByLabelText('Your password'), 'DevSuper2026pass');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText(/Applied as a separate ledger entry linked to ADJ-000042/)).toBeInTheDocument();
    const sent = fake.callsTo('POST', '/super-admin/finance/adjustments');
    expect(sent).toHaveLength(2);
    expect(sent[0].headers['Idempotency-Key']).toBeTruthy();
    expect(sent[1].headers['Idempotency-Key']).toBe(sent[0].headers['Idempotency-Key']);
  });

  it('lets another Super Admin approve; the requester can only cancel', async () => {
    const user = userEvent.setup();
    const pending = (requestedBy: string) => ({
      id: requestedBy,
      reference: requestedBy === 'mine' ? 'ADJ-000001' : 'ADJ-000002',
      kind: 'WALLET_ADJUSTMENT',
      category: 'OVERPAYMENT_RECOVERY',
      status: 'PENDING_APPROVAL',
      orderId: null,
      orderNumber: null,
      amountCents: 700_000,
      details: { original: { balanceCents: 0 }, proposed: { balanceCents: -700_000 }, differenceCents: -700_000, balances: [] },
      reason: 'Recover a double payout made by mistake',
      evidenceReference: null,
      hasEvidenceFile: false,
      approvalRequired: true,
      approvalReason: 'The amount is KSh 5,000 or more',
      requestedBy: { id: requestedBy === 'mine' ? SUPER.id : 'someone-else', fullName: requestedBy === 'mine' ? 'Achieng Otieno' : 'Mutua Approver' },
      requestedAt: '2026-10-10T08:00:00Z',
      decidedBy: null,
      decidedAt: null,
      decisionNote: null,
      refund: null,
      result: null,
      completedAt: null,
    });
    const fake = fakeApi({
      ...signedIn(SUPER),
      'GET /super-admin/finance/adjustments': () => ok([pending('mine'), pending('theirs')], { meta: { page: 1, limit: 25, total: 2 } }),
      'GET /super-admin/finance/adjustments/mine': () => ok(pending('mine')),
      'GET /super-admin/finance/adjustments/theirs': () => ok(pending('theirs')),
      'POST /super-admin/finance/adjustments/theirs/approve': () => ok({ ...pending('theirs'), status: 'COMPLETED' }),
    });
    renderApp(<App />, { route: '/financial-management?tab=corrections' });
    await user.click(await screen.findByText('ADJ-000001', undefined, { timeout: 15_000 }));
    expect(await screen.findByRole('button', { name: 'Cancel request' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve Adjustment' })).not.toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

    await user.click(screen.getByText('ADJ-000002'));
    expect(await screen.findByRole('button', { name: 'Reject Adjustment' })).toBeDisabled(); // a note is needed
    await user.click(screen.getByRole('button', { name: 'Approve Adjustment' }));
    expect(fake.callsTo('POST', '/super-admin/finance/adjustments/theirs/approve')).toHaveLength(1);
  });

  it('shows the commission brackets in words and previews a change before scheduling it', async () => {
    const user = userEvent.setup();
    const config = {
      vendorCommission: {
        brackets: [
          { upToCents: 99_900, bps: 1000 },
          { upToCents: null, bps: 870 },
        ],
        categoryOverrides: true,
      },
      riderShareBps: 8000,
      delivery: {
        baseCents: 6000,
        includedKm: 3,
        perKmCents: 1800,
        extraStopEnabled: true,
        perExtraStopCents: 5000,
        limitsEnabled: true,
        minCents: 6000,
        maxCents: 150_000,
        roundToCents: 1000,
        rounding: 'NEAREST',
      },
      serviceFee: { enabled: true, bps: 0, flatCents: 0 },
    };
    const fake = fakeApi({
      ...signedIn(SUPER),
      'GET /super-admin/finance/pricing': () =>
        ok({
          inForce: 2,
          versions: [
            {
              version: 2,
              status: 'IN_FORCE',
              config,
              effectiveFrom: '2026-10-10T08:00:00Z',
              reason: 'Agreed brackets',
              reference: null,
              restoredFrom: null,
              createdBy: null,
              createdAt: '2026-10-10T08:00:00Z',
              cancelledAt: null,
              cancelReason: null,
              ordersPriced: 12,
            },
          ],
        }),
      'POST /super-admin/finance/pricing/preview': () =>
        ok({
          days: 30,
          comparedWith: 2,
          totals: {
            orders: 12,
            actual: { vendorCommission: 1000, deliveryFees: 0, riderEarnings: 0, serviceFees: 0, africartRevenue: 1000 },
            proposed: { vendorCommission: 900, deliveryFees: 0, riderEarnings: 0, serviceFees: 0, africartRevenue: 900 },
            customersPayMore: 0,
            customersPayLess: 0,
          },
          difference: { vendorCommission: -100, deliveryFees: 0, riderEarnings: 0, serviceFees: 0, africartRevenue: -100 },
          examples: { commission: [], delivery: [] },
        }),
      'POST /super-admin/finance/pricing': () => ok({ version: 3, status: 'SCHEDULED' }, {}, 201),
    });
    renderApp(<App />, { route: '/financial-management?tab=pricing' });
    expect(await screen.findByText(/10% from KSh 0 up to and including KSh 999; 8.7% above KSh 999/, undefined, { timeout: 15_000 })).toBeInTheDocument();
    expect(screen.getByText(/AfriCart keeps 20% of the delivery fee/)).toBeInTheDocument();
    expect(screen.getByText('KSh 60 covers the first 3 km, then KSh 18 per km')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit Commission' }));
    const rates = screen.getAllByLabelText('Commission');
    await user.clear(rates[1]);
    await user.type(rates[1], '8');
    await user.click(screen.getByRole('button', { name: 'Preview impact' }));
    expect(await screen.findByText(/If these rules had applied to the last 30 days \(12 paid orders\)/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Reason (saved in the audit log)'), 'Lower rate for big baskets');
    await user.click(screen.getByRole('checkbox', { name: /I reviewed the impact/ }));
    await user.click(screen.getByRole('button', { name: 'Schedule change' }));
    const body = fake.callsTo('POST', '/super-admin/finance/pricing')[0].body as { config: typeof config; reason: string };
    expect(body.config.vendorCommission.brackets).toEqual([
      { upToCents: 99_900, bps: 1000 },
      { upToCents: null, bps: 800 },
    ]);
    expect(body.reason).toBe('Lower rate for big baskets');
  });

  it('is not in the menu for an ordinary admin', async () => {
    fakeApi({ ...signedIn(adminUser(['dashboard.view'])), 'GET /admin/dashboard': () => ok({}) });
    renderApp(<App />, { route: '/status' });
    await screen.findByRole('navigation');
    expect(screen.queryByRole('link', { name: /Financial management/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Top performers/ })).not.toBeInTheDocument();
  });
});

describe('Top performers', () => {
  it('ranks each branch on its own and exports a PDF', async () => {
    const user = userEvent.setup();
    const fake = fakeApi({
      ...signedIn(adminUser(['analytics.view', 'reports.export'], ['SUPER_ADMIN'])),
      'GET /locations/counties': () => ok([{ id: 47, name: 'Nairobi' }]),
      'GET /super-admin/rankings': () =>
        ok({
          label: 'Highest sales',
          period: { from: '2026-09-10T00:00:00Z', to: '2026-10-10T00:00:00Z' },
          items: [
            {
              rank: 1,
              id: 'b1',
              name: 'Naivas Nairobi',
              branch: { county: 'Nairobi', subCounty: 'Westlands', ofBrand: true },
              category: 'Groceries',
              vendor: { owner: 'Naivas Ltd', branches: 2 },
              orders: 40,
              units: 120,
              salesCents: 5_000_000,
              earningsCents: 4_565_000,
              commissionCents: 435_000,
              rating: { average: 4.9, count: 30, fiveStar: 27 },
            },
            {
              rank: 2,
              id: 'b2',
              name: 'Naivas Nakuru',
              branch: { county: 'Nakuru', subCounty: null, ofBrand: true },
              category: 'Groceries',
              vendor: { owner: 'Naivas Ltd', branches: 2 },
              orders: 25,
              units: 70,
              salesCents: 3_000_000,
              earningsCents: 2_739_000,
              commissionCents: 261_000,
              rating: { average: null, count: 0, fiveStar: 0 },
            },
          ],
        }),
    });
    renderApp(<App />, { route: '/rankings' });
    expect(await screen.findByText('Naivas Nairobi', undefined, { timeout: 15_000 })).toBeInTheDocument();
    expect(screen.getByText('Naivas Nakuru')).toBeInTheDocument();
    expect(screen.getByText('KSh 50,000')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Ranking'), 'rating');
    expect(fake.calls.some((c) => c.path === '/super-admin/rankings' && c.query.get('metric') === 'rating' && c.query.get('minRatings') === '3')).toBe(true);
    expect(screen.getByRole('button', { name: 'Export PDF' })).toBeInTheDocument();
  });
});
