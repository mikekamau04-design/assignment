import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import App from '../App';
import { fakeApi, ok } from '../test/fakeApi';
import { adminUser, renderApp, signedIn } from '../test/render';

const promo = (over: Record<string, unknown>) => ({
  id: 'p1',
  code: 'WELCOME100',
  fundedBy: 'AFRICART',
  shop: null,
  summary: 'KES 100 off, on KES 500 or more',
  startsAt: '2026-10-15T08:00:00Z',
  endsAt: null,
  maxUses: 500,
  maxUsesPerCustomer: 1,
  firstOrderOnly: true,
  isActive: true,
  description: null,
  uses: 12,
  discountGivenCents: 120_000,
  createdAt: '2026-10-15T08:00:00Z',
  ...over,
});

describe('Promotions', () => {
  it('lists AfriCart and shop codes, creates an AfriCart code and stops one', async () => {
    const user = userEvent.setup();
    let codes = [
      promo({}),
      promo({ id: 'p2', code: 'MAMA10', fundedBy: 'SHOP', shop: { id: 's1', name: 'Mama Njeri Groceries' }, summary: '10% off', uses: 3, maxUses: null }),
    ];
    const fake = fakeApi({
      ...signedIn(adminUser(['promotions.manage'])),
      'GET /admin/promotions': () => ok(codes, { meta: { page: 1, limit: 50, total: codes.length } }),
      'POST /admin/promotions': (c) => {
        const created = promo({ id: 'p3', code: (c.body as { code: string }).code, summary: '10% off (up to KES 200)', uses: 0, discountGivenCents: 0 });
        codes = [created, ...codes];
        return ok(created, {}, 201);
      },
      'PATCH /admin/promotions/p1': (c) => {
        codes = codes.map((p) => (p.id === 'p1' ? { ...p, isActive: (c.body as { isActive: boolean }).isActive } : p));
        return ok(codes.find((p) => p.id === 'p1'));
      },
    });
    renderApp(<App />, { route: '/promotions' });

    // The first test to load this page: allow it time on a busy machine.
    expect(await screen.findByText('WELCOME100', undefined, { timeout: 15_000 })).toBeInTheDocument();
    const shopRow = screen.getByText('MAMA10').closest('tr')!;
    expect(within(shopRow).getByText('Mama Njeri Groceries')).toBeInTheDocument();
    const africartRow = screen.getByText('WELCOME100').closest('tr')!;
    expect(within(africartRow).getByText('AfriCart')).toBeInTheDocument();
    expect(within(africartRow).getByText('12 / 500')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'New AfriCart code' }));
    const dialog = await screen.findByRole('dialog', { name: 'New AfriCart promo code' });
    await user.type(within(dialog).getByLabelText('Code'), 'launch10');
    await user.type(within(dialog).getByLabelText('Discount'), '10');
    await user.type(within(dialog).getByLabelText('Most it can take off (KES, optional)'), '200');
    await user.click(within(dialog).getByRole('button', { name: 'Create code' }));
    expect(await screen.findByText('LAUNCH10')).toBeInTheDocument();
    expect(fake.callsTo('POST', '/admin/promotions')[0].body).toEqual({ code: 'LAUNCH10', percent: 10, maxDiscountCents: 20_000, firstOrderOnly: false });

    await user.click(within(screen.getByText('WELCOME100').closest('tr')!).getByRole('button', { name: 'Stop' }));
    expect(await within(screen.getByText('WELCOME100').closest('tr')!).findByRole('button', { name: 'Restart' })).toBeInTheDocument();
    expect(fake.callsTo('PATCH', '/admin/promotions/p1')[0].body).toEqual({ isActive: false });
  });
});
