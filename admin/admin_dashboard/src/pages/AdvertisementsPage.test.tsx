import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import App from '../App';
import { fakeApi, ok } from '../test/fakeApi';
import { adminUser, renderApp, signedIn } from '../test/render';

const AD = {
  id: 'ad-1',
  title: 'Westlands weekend',
  description: null,
  imageUrl: 'http://img.test/ad.png',
  placement: 'IN_APP',
  inAppSlot: 'HOME',
  targeting: 'SUB_COUNTY',
  counties: [],
  subCounties: [{ id: 274, name: 'Westlands', county: { id: 47, name: 'Nairobi' } }],
  action: { type: 'NONE', value: null },
  startsAt: '2026-10-10T06:00:00Z',
  endsAt: '2026-10-20T06:00:00Z',
  displaySeconds: null,
  isDismissible: true,
  priority: 0,
  status: 'ACTIVE',
  state: 'SHOWING',
};

describe('Advertisement audience', () => {
  it('targets sub-counties picked county by county', async () => {
    const user = userEvent.setup();
    const fake = fakeApi({
      ...signedIn(adminUser(['ads.manage'])),
      'GET /admin/advertisements/ad-1': () => ok(AD),
      'GET /locations/counties': () =>
        ok([
          { id: 32, name: 'Nakuru' },
          { id: 47, name: 'Nairobi' },
        ]),
      'GET /locations/counties/47/sub-counties': () =>
        ok([
          { id: 274, countyId: 47, name: 'Westlands' },
          { id: 277, countyId: 47, name: "Lang'ata" },
        ]),
      'GET /locations/counties/32/sub-counties': () => ok([{ id: 167, countyId: 32, name: 'Njoro' }]),
      'PATCH /admin/advertisements/ad-1': () => ok(AD),
    });
    renderApp(<App />, { route: '/advertisements/ad-1/edit' });

    // The first test to load the advertisements page: allow it time on a busy machine.
    expect(await screen.findByRole('button', { name: /Westlands · Nairobi/ }, { timeout: 15_000 })).toBeInTheDocument();
    await user.click(await screen.findByRole('checkbox', { name: "Lang'ata" }));
    await user.selectOptions(screen.getByLabelText('County for sub-counties'), '32');
    await user.click(await screen.findByRole('checkbox', { name: 'Njoro' }));
    const chips = screen.getByLabelText('Chosen sub-counties');
    expect(
      within(chips)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Westlands · Nairobi ✕', "Lang'ata · Nairobi ✕", 'Njoro · Nakuru ✕']);
    await user.click(within(chips).getByRole('button', { name: /Westlands/ })); // remove one

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Westlands weekend'); // the detail page after saving
    const sent = fake.callsTo('PATCH', '/admin/advertisements/ad-1')[0].body as FormData;
    expect(sent.get('targeting')).toBe('SUB_COUNTY');
    expect(sent.get('subCountyIds')).toBe('277,167');
    expect(sent.get('countyIds')).toBe('');
  });
});
