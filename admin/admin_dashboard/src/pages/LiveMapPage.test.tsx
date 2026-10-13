import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import App from '../App';
import { fakeApi, ok } from '../test/fakeApi';
import { adminUser, renderApp, signedIn } from '../test/render';

const SHOPS = [
  {
    id: 's1',
    name: 'Naivas Westlands',
    slug: 'naivas-westlands',
    vendorId: 'v1',
    category: 'Supermarket',
    county: 'Nairobi',
    address: 'Westlands Mall',
    location: { lat: -1.2648, lng: 36.8065 },
    state: 'LIVE',
  },
  {
    id: 's2',
    name: 'Naivas Nakuru',
    slug: 'naivas-nakuru',
    vendorId: 'v1',
    category: 'Supermarket',
    county: 'Nakuru',
    address: 'Kenyatta Avenue',
    location: { lat: -0.3031, lng: 36.08 },
    state: 'PENDING',
  },
];
const RIDERS = [
  {
    id: 'r1',
    fullName: 'Otieno Ouma',
    availability: 'ONLINE',
    vehicle: { type: 'MOTORBIKE', plateNumber: 'KMDA 123A' },
    location: { lat: -1.27, lng: 36.81, recordedAt: '2026-10-13T08:00:00Z' },
    stale: false,
  },
];

describe('Live map', () => {
  it('pins every shop and branch and the online riders, with an OpenStreetMap credit', async () => {
    const fake = fakeApi({
      ...signedIn(adminUser(['vendors.view', 'riders.track'])),
      'GET /locations/counties': () => ok([{ id: 47, name: 'Nairobi' }]),
      'GET /admin/vendors/map': () => ok(SHOPS),
      'GET /admin/riders/map': () => ok(RIDERS),
    });
    const { container } = renderApp(<App />, { route: '/map' });

    // The first test to load the map page: allow it time on a busy machine.
    expect(await screen.findByRole('region', { name: 'Map of shops and online riders' }, { timeout: 15_000 })).toBeInTheDocument();
    expect(await screen.findByText('Taking orders (1)')).toBeInTheDocument();
    expect(screen.getByText('Waiting for approval (1)')).toBeInTheDocument();
    expect(screen.getByText('Riders online (1)')).toBeInTheDocument();
    for (const title of ['Naivas Westlands', 'Naivas Nakuru', 'Otieno Ouma']) {
      expect(container.querySelector(`.leaflet-marker-icon[title="${title}"]`)).not.toBeNull();
    }
    expect(container.querySelector('.leaflet-control-attribution')?.textContent).toContain('OpenStreetMap');
    expect(fake.callsTo('GET', '/admin/vendors/map')).toHaveLength(1);
  });

  it('shows only shops to an admin who may not track riders', async () => {
    const fake = fakeApi({
      ...signedIn(adminUser(['vendors.view'])),
      'GET /locations/counties': () => ok([]),
      'GET /admin/vendors/map': () => ok(SHOPS),
    });
    renderApp(<App />, { route: '/map' });
    expect(await screen.findByText('Taking orders (1)', undefined, { timeout: 15_000 })).toBeInTheDocument();
    expect(screen.queryByText(/Riders online/)).toBeNull();
    expect(fake.callsTo('GET', '/admin/riders/map')).toHaveLength(0);
  });
});
