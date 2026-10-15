import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import App from '../App';
import { fakeApi, ok } from '../test/fakeApi';
import { adminUser, renderApp, signedIn } from '../test/render';

const BASE = {
  orderId: 'o1',
  currency: 'KES',
  failureReason: null,
  refundedCents: 0,
  initiatedAt: '2026-10-13T08:00:00Z',
  confirmedAt: '2026-10-13T08:02:00Z',
  createdAt: '2026-10-13T08:00:00Z',
  checkoutUrl: null,
  resultCode: 'successful',
  lastCheckedAt: '2026-10-13T08:02:00Z',
};
const CARD = {
  ...BASE,
  paymentId: 'p-card',
  orderNumber: 'AFC-2610-CARD01',
  method: 'CARD',
  provider: 'FLUTTERWAVE',
  status: 'SUCCESSFUL',
  amountCents: 160_00,
  phone: null,
  card: 'Visa •••• 4242',
  feeCents: 6_08,
  receipt: 'FLW-MOCK-1234',
};
const MPESA = {
  ...BASE,
  paymentId: 'p-mpesa',
  orderNumber: 'AFC-2610-MPESA1',
  method: 'MPESA',
  provider: 'MPESA',
  status: 'SUCCESSFUL',
  amountCents: 345_00,
  phone: '+254711•••344',
  card: null,
  feeCents: null,
  receipt: 'QJK8X2ABCD',
};

describe('Payments & finance', () => {
  it('shows how each payment was made, and the card fee AfriCart pays', async () => {
    const user = userEvent.setup();
    fakeApi({
      ...signedIn(adminUser(['transactions.view', 'refunds.issue'])),
      'GET /admin/finance/payments': () => ok([CARD, MPESA], { meta: { page: 1, limit: 20, total: 2 } }),
      'GET /admin/finance/payments/p-card': () => ok({ ...CARD, callbacks: [], refunds: [] }),
    });
    renderApp(<App />, { route: '/finance?tab=payments' });

    // The first test to load the finance page: allow it time on a busy machine.
    expect(await screen.findByText('Visa •••• 4242', undefined, { timeout: 15_000 })).toBeInTheDocument();
    expect(screen.getByText('M-Pesa · +254711•••344')).toBeInTheDocument();

    await user.click(screen.getByText('AFC-2610-CARD01'));
    const detail = await screen.findByRole('dialog');
    expect(await within(detail).findByText('Card fee (paid by AfriCart)')).toBeInTheDocument();
    expect(within(detail).getByText('KES 6.08')).toBeInTheDocument();
    expect(within(detail).getByText('Card company receipt')).toBeInTheDocument();
    expect(within(detail).getByText('Card company notifications')).toBeInTheDocument();
    expect(within(detail).getByText('No notification received (the payment is confirmed by asking the card company directly).')).toBeInTheDocument();
  });
});
