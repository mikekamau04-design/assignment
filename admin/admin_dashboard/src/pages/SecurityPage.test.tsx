import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import App from '../App';
import { fakeApi, ok } from '../test/fakeApi';
import { adminUser, renderApp, signedIn } from '../test/render';

const EVENT = {
  id: 7,
  createdAt: '2026-10-04T11:52:00Z',
  type: 'PASSWORD_GUESSING_SUSPECTED',
  severity: 'HIGH',
  classification: 'POTENTIAL_THREAT',
  status: 'OPEN',
  ip: '198.51.100.7',
  method: null,
  endpoint: null,
  account: null,
  description: '30 failed sign-ins on 30 different accounts from one IP in 10 minutes.',
  metadata: { failed: 30 },
  actionTaken: 'TEMPORARY_IP_BLOCK_15_MIN',
  classifiedBy: null,
  resolvedBy: null,
  resolvedAt: null,
  resolutionNote: null,
  related: [],
};

describe('Security Center', () => {
  it('shows the status, tiles and the most active addresses', async () => {
    fakeApi({
      ...signedIn(adminUser(['security.view'])),
      'GET /admin/security/overview': () =>
        ok({
          hours: 24,
          status: { level: 'ELEVATED', label: 'Elevated: high-severity events need review' },
          openBySeverity: { INFO: 0, LOW: 3, MEDIUM: 1, HIGH: 1, CRITICAL: 0 },
          tiles: { activeThreats: 1, suspiciousOpen: 1, blockedIps: 1, blockedAutomatically: 1, confirmedIncidents: 0, failedLogins: 30, failedLoginSources: 1 },
          hourly: [{ hour: '2026-10-04T14:00', events: 24, high: 1 }],
          topSources: [{ ip: '198.51.100.7', events: 1, worst: 'HIGH', blocked: true }],
          topTypes: [{ type: 'INVALID_TOKEN', n: 22 }],
          recentIncidents: [],
        }),
    });
    renderApp(<App />, { route: '/security' });
    // The first test to load the (large) Security page: allow it time on a busy machine.
    expect(await screen.findByText(/Status: Elevated/, undefined, { timeout: 25_000 })).toBeInTheDocument();
    expect(screen.getByText('from 1 address')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '198.51.100.7' })).toBeInTheDocument();
  });

  it('requires a note to resolve an event, and saves the triage', async () => {
    const user = userEvent.setup();
    const fake = fakeApi({
      ...signedIn(adminUser(['security.view', 'security.manage'])),
      'GET /admin/security/events/types': () => ok(['PASSWORD_GUESSING_SUSPECTED']),
      'GET /admin/security/events': () => ok([EVENT], { meta: { page: 1, limit: 25, total: 1 } }),
      'GET /admin/security/events/7': () => ok(EVENT),
      'PATCH /admin/security/events/7': (c) => ok({ ...EVENT, ...(c.body as object) }),
    });
    renderApp(<App />, { route: '/security?tab=events' });
    const table = await screen.findByRole('table');
    await user.click(await within(table).findByText('Password guessing suspected'));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Triage');
    await user.selectOptions(within(dialog).getByLabelText('New status'), 'RESOLVED');
    const save = within(dialog).getByRole('button', { name: 'Save triage' });
    expect(save).toBeDisabled();
    await user.type(within(dialog).getByRole('textbox'), 'Credential list; address blocked');
    await user.click(save);
    expect(await within(dialog).findByText('Saved.')).toBeInTheDocument();
    expect(fake.callsTo('PATCH', '/admin/security/events/7')[0].body).toEqual({
      status: 'RESOLVED',
      note: 'Credential list; address blocked',
    });
  });

  it('lets only holders of security.block_ip_permanent choose a permanent block', async () => {
    const user = userEvent.setup();
    const routes = {
      'GET /admin/security/ip-rules': () => ok([], { meta: { page: 1, limit: 25, total: 0 } }),
    };
    fakeApi({ ...signedIn(adminUser(['security.view', 'security.block_ip'])), ...routes });
    const view = renderApp(<App />, { route: '/security?tab=ips' });
    await user.click(await screen.findByRole('button', { name: 'Block an address' }));
    const options = within(await screen.findByRole('dialog')).getAllByRole('option').map((o) => o.textContent);
    expect(options).not.toContain('Permanent');
    view.unmount();

    fakeApi({ ...signedIn(adminUser(['security.view', 'security.block_ip', 'security.block_ip_permanent'])), ...routes });
    renderApp(<App />, { route: '/security?tab=ips' });
    await user.click(await screen.findByRole('button', { name: 'Block an address' }));
    expect(within(await screen.findByRole('dialog')).getAllByRole('option').map((o) => o.textContent)).toContain('Permanent');
  });
});

// ---- Live traffic, the attack shield and the protection catalogue ----------------------
const bucket = (t: number, total: number, extra: Record<string, number> = {}) => ({
  t,
  total,
  s2xx: total,
  s3xx: 0,
  s4xx: 0,
  s5xx: 0,
  blocked: 0,
  limited: 0,
  shed: 0,
  attack: 0,
  ms: 0,
  slowest: 0,
  ...extra,
});
const LEVELS = [
  { level: 'NORMAL', label: 'Normal', effects: ['Everyday request limits per address.'] },
  { level: 'ELEVATED', label: 'Elevated', effects: ['Burst limit per address halved.'] },
  { level: 'UNDER_ATTACK', label: 'Under attack', effects: ['Burst limit per address at a quarter.', 'The first breach blocks the address temporarily (normally it takes several).'] },
];
const shieldStatus = (level = 'UNDER_ATTACK', mode = 'AUTO') => ({
  mode,
  level,
  label: LEVELS.find((l) => l.level === level)!.label,
  since: '2026-10-07T09:00:00Z',
  reason: '24000 requests in a minute, 24× normal',
  effects: LEVELS.find((l) => l.level === level)!.effects,
  levels: LEVELS,
  signals: {
    requestsLastMinute: 24000,
    normalPerMinute: 1000,
    surgeRatio: 24,
    refusedOverloaded: 120,
    rateLimited: 3100,
    attackSignatures: 40,
    blockedAddresses: 900,
    eventLoopDelayMs: 450,
  },
  pauseSignupsUnderAttack: false,
});
const now = Math.floor(Date.now() / 1000);
const TRAFFIC = {
  at: '2026-10-07T09:05:00Z',
  servers: [{ instance: 'api-1-1234-abc', at: '2026-10-07T09:05:00Z', inFlight: 380, peakInFlight: 412, eventLoopDelayMs: 450 }],
  perSecond: Array.from({ length: 60 }, (_, i) => bucket(now - 59 + i, 400, { limited: 50 })),
  perMinute: Array.from({ length: 60 }, (_, i) => bucket(Math.floor(now / 60) - 59 + i, 1000)),
  lastMinute: bucket(now, 24000),
  topAddresses: [{ ip: '198.51.100.66', requests: 9000, refused: 8800, lastPath: 'GET /api/v1/products/search' }],
  topEndpoints: [{ route: 'GET /api/v1/products/search', requests: 20000, serverErrors: 3, avgMs: 210 }],
};

describe('Security Center: live traffic and the attack shield', () => {
  it('shows the shield level, why, what it does, and what is hitting the API', async () => {
    fakeApi({
      ...signedIn(adminUser(['security.view'])),
      'GET /admin/security/shield': () => ok(shieldStatus()),
      'GET /admin/security/traffic': () => ok(TRAFFIC),
    });
    renderApp(<App />, { route: '/security?tab=traffic' });
    const level = await screen.findByText(/Attack shield: Under attack/);
    const banner = level.closest('.shield') as HTMLElement;
    expect(within(banner).getByText(/24× normal/)).toBeInTheDocument();
    expect(within(banner).getByText(/first breach blocks the address/)).toBeInTheDocument();
    expect(await screen.findByText('198.51.100.66')).toBeInTheDocument();
    expect(screen.getByText('8,800')).toBeInTheDocument(); // refused from that address
    expect(screen.getAllByText('GET /api/v1/products/search').length).toBeGreaterThan(0);
    expect(screen.getAllByText('450 ms').length).toBeGreaterThan(0); // server delay, in the summary and per server
    // Without security.shield, no controls and no block buttons.
    expect(screen.getByText(/Only a Super Admin/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Block' })).not.toBeInTheDocument();
  });

  it('lets a Super Admin fix the level, with a reason', async () => {
    const user = userEvent.setup();
    let current = shieldStatus('NORMAL');
    const fake = fakeApi({
      ...signedIn(adminUser(['security.view', 'security.shield', 'security.block_ip'])),
      'GET /admin/security/shield': () => ok(current),
      'GET /admin/security/traffic': () => ok(TRAFFIC),
      'PUT /admin/security/shield': () => {
        current = shieldStatus('ELEVATED', 'ELEVATED');
        return ok(current);
      },
    });
    renderApp(<App />, { route: '/security?tab=traffic' });
    await user.selectOptions(await screen.findByLabelText('New shield mode'), 'ELEVATED');
    await user.click(screen.getByRole('button', { name: 'Review change' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Burst limit per address halved.')).toBeInTheDocument();
    const confirm = within(dialog).getByRole('button', { name: 'Fix the level' });
    expect(confirm).toBeDisabled(); // a reason is required
    await user.type(within(dialog).getByRole('textbox'), 'Black Friday promotion tonight');
    await user.click(confirm);
    expect(fake.callsTo('PUT', '/admin/security/shield')[0].body).toEqual({ mode: 'ELEVATED', reason: 'Black Friday promotion tonight' });
    expect(await screen.findByText(/Attack shield: Elevated/)).toBeInTheDocument();
    // The busiest address can be blocked from the table.
    await user.click(screen.getByRole('button', { name: 'Block' }));
    expect(within(await screen.findByRole('dialog')).getByDisplayValue('198.51.100.66')).toBeInTheDocument();
  });

  it('lists every protection with its threat, thresholds, activity and playbook', async () => {
    const user = userEvent.setup();
    const fake = fakeApi({
      ...signedIn(adminUser(['security.view', 'settings.edit'])),
      'GET /admin/security/protections': () =>
        ok({
          shield: { mode: 'AUTO', level: 'NORMAL', label: 'Normal' },
          categories: [
            { id: 'FLOOD', name: 'Floods and overload (DDoS)' },
            { id: 'PROBING', name: 'Scanning and injection' },
          ],
          protections: [
            {
              id: 'burst-limit',
              category: 'FLOOD',
              categoryName: 'Floods and overload (DDoS)',
              name: 'Burst limit per address',
              threat: 'One address sending many requests in seconds.',
              how: 'Counts requests per address in 10-second windows.',
              action: 'Refuses the extra requests.',
              automatic: true,
              settings: [{ key: 'security.burst_per_ip_per_ten_seconds', value: 150, type: 'INTEGER', min: 20, max: 10000, description: 'Requests one address may send in 10 seconds.' }],
              events: ['RATE_LIMIT_EXCEEDED'],
              playbook: ['Block repeat offenders for longer.'],
              triggeredLast24h: 14,
              lastTriggeredAt: '2026-10-07T08:00:00Z',
            },
            {
              id: 'scanner-probes',
              category: 'PROBING',
              categoryName: 'Scanning and injection',
              name: 'Vulnerability scanners',
              threat: 'Automated scanners.',
              how: 'Paths this platform never has.',
              action: 'Answered "not found".',
              automatic: true,
              settings: [],
              events: ['SCANNER_PROBE'],
              playbook: ['Usually internet background noise.'],
              triggeredLast24h: 0,
              lastTriggeredAt: null,
            },
          ],
        }),
      'PATCH /super-admin/settings/security.burst_per_ip_per_ten_seconds': () => ok({ key: 'security.burst_per_ip_per_ten_seconds', value: 300 }),
    });
    renderApp(<App />, { route: '/security?tab=protections' });
    expect(await screen.findByRole('heading', { name: 'Floods and overload (DDoS)' })).toBeInTheDocument();
    expect(screen.getByText('Fired 14 times in 24 h')).toBeInTheDocument();
    expect(screen.getByText('Quiet in the last 24 h')).toBeInTheDocument();
    await user.click(screen.getByText('Burst limit per address')); // open its details
    expect(screen.getByText('Block repeat offenders for longer.')).toBeVisible();

    await user.selectOptions(screen.getByLabelText('Activity'), 'FIRED');
    expect(screen.queryByText('Vulnerability scanners')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Change Requests one address/ }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByLabelText('New value');
    await user.clear(input);
    await user.type(input, '300');
    await user.type(within(dialog).getByLabelText(/Reason/), 'Promotion traffic from shared mobile networks');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(fake.callsTo('PATCH', '/super-admin/settings/security.burst_per_ip_per_ten_seconds')[0].body).toEqual({
      value: 300,
      reason: 'Promotion traffic from shared mobile networks',
    });
  });
});
