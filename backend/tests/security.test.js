'use strict';

/**
 * Phase 16: Security Center - automatic detection and temporary blocking, IP
 * management, rate-limit events, triage, the overview, and data retention.
 * "Attackers" use documentation-range addresses (RFC 5737) via X-Forwarded-For.
 */

const request = require('supertest');
const db = require('../src/config/database');
const settings = require('../src/services/settings.service');
const securityEvents = require('../src/services/securityEvent.service');
const detector = require('../src/services/security/detector.service');
const maintenance = require('../src/services/security/maintenance.service');
const ipRules = require('../src/services/security/ipRules.service');
const { createApp } = require('../src/app');
const { PLACES, uniq } = require('./helpers/fixtures');
const { bearer, adminLogin, registerCustomer, vendorAccount } = require('./helpers/api');

const app = createApp();
let admin;
let n = 0;
/** A fresh address for each scenario, so scenarios never affect each other. */
const nextIp = () => `203.0.113.${(n += 1)}`;

const DEFAULTS = {
  'security.auto_block_enabled': false,
  'security.failed_login_ip_threshold': 30,
  'security.forbidden_ip_threshold': 20,
  'security.rate_limit_block_threshold': 5,
  'security.registrations_per_ip_hour': 15,
  'security.admin_sensitive_views_threshold': 20,
};
async function set(key, value) {
  await db.query('UPDATE settings SET value = $2 WHERE key = $1', [key, JSON.stringify(value)]);
  settings.clearCache();
}

beforeAll(async () => {
  admin = await adminLogin(app, { role: 'ADMIN', fullName: 'Mwangi Security' });
  await set('security.auto_block_enabled', true);
});
afterAll(async () => {
  for (const [k, v] of Object.entries(DEFAULTS)) await set(k, v);
  await db.close();
});

const from = (ip) => ({ 'X-Forwarded-For': ip });
const eventsFor = async (ip, type) =>
  (await db.query('SELECT * FROM security_events WHERE source_ip = $1 AND type = $2 ORDER BY id', [ip, type])).rows;
const call = (token, method, url, body) =>
  request(app)[method](`/api/v1/admin/security${url}`).set(bearer(token)).send(body);
const failLogin = (ip, identifier) =>
  request(app).post('/api/v1/auth/login').set(from(ip)).send({ identifier, password: 'Wrong-pass-1', app: 'CUSTOMER' });

// -----------------------------------------------------------------------------
describe('automatic protection', () => {
  it('detects password guessing across many accounts, alerts, and blocks the address for a short time', async () => {
    await set('security.failed_login_ip_threshold', 10);
    const ip = nextIp();
    for (let i = 0; i < 10; i += 1) await failLogin(ip, `victim-${i % 6}-${uniq()}@example.com`);

    const [finding] = await eventsFor(ip, 'PASSWORD_GUESSING_SUSPECTED');
    expect(finding).toMatchObject({ severity: 'HIGH', classification: 'POTENTIAL_THREAT', status: 'OPEN' });
    expect(finding.action_taken).toMatch(/^TEMPORARY_IP_BLOCK_15_MIN$/);
    const blocked = await request(app).get('/api/v1/categories').set(from(ip));
    expect(blocked.status).toBe(403);
    expect(blocked.body.errorCode).toBe('IP_BLOCKED');
    expect((await request(app).get('/api/v1/categories').set(from(nextIp()))).status).toBe(200); // others unaffected
    expect((await request(app).get('/api/v1/health').set(from(ip))).status).toBe(200); // health checks still work

    const { rows } = await db.query(`SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'SECURITY_ALERT'`, [
      admin.id,
    ]);
    expect(rows.length).toBeGreaterThan(0);
    const [rule] = (await db.query('SELECT * FROM ip_rules WHERE ip_range = $1::cidr', [`${ip}/32`])).rows;
    expect(rule).toMatchObject({ source: 'AUTOMATIC', list: 'BLOCK', created_by: null });
  });

  it('does not treat many failures on ONE account as password guessing (that is an account lockout)', async () => {
    await set('security.failed_login_ip_threshold', 10);
    const ip = nextIp();
    const c = await registerCustomer(app);
    for (let i = 0; i < 12; i += 1) await failLogin(ip, c.email);
    expect(await eventsFor(ip, 'PASSWORD_GUESSING_SUSPECTED')).toHaveLength(0);
    expect((await eventsFor(ip, 'ACCOUNT_LOCKOUT')).length).toBeGreaterThan(0);
    expect((await request(app).get('/api/v1/categories').set(from(ip))).status).toBe(200);
  });

  it('flags repeated access to restricted endpoints, then blocks if it continues', async () => {
    await set('security.forbidden_ip_threshold', 5);
    const ip = nextIp();
    const c = await registerCustomer(app);
    const probe = () =>
      request(app)
        .get('/api/v1/admin/users')
        .set({ ...bearer(c.token), ...from(ip) });
    for (let i = 0; i < 5; i += 1) await probe();
    expect(await eventsFor(ip, 'RESTRICTED_ENDPOINT_PROBING')).toEqual([
      expect.objectContaining({ severity: 'MEDIUM', classification: 'SUSPICIOUS', action_taken: 'ALERTED' }),
    ]);
    expect((await request(app).get('/api/v1/categories').set(from(ip))).status).toBe(200); // warned, not blocked
    for (let i = 0; i < 5; i += 1) await probe();
    expect(await eventsFor(ip, 'RESTRICTED_ENDPOINT_PROBING_BLOCKED')).toHaveLength(1);
    expect((await request(app).get('/api/v1/categories').set(from(ip))).body.errorCode).toBe('IP_BLOCKED');
  });

  it('records a rate-limit breach once (not once per refused request), and blocks repeat offenders', async () => {
    await set('security.rate_limit_block_threshold', 2);
    const ip = nextIp();
    const forgot = () =>
      request(app)
        .post('/api/v1/auth/password/forgot')
        .set({ ...from(ip), 'X-Test-Rate-Limit': 'on' })
        .send({ email: `x-${uniq()}@example.com` });
    let refused = 0;
    for (let i = 0; i < 20; i += 1) if ((await forgot()).status === 429) refused += 1;
    expect(refused).toBe(5); // limit 15 per window
    await new Promise((r) => setTimeout(r, 100)); // the breach is recorded in the background
    expect(await eventsFor(ip, 'RATE_LIMIT_EXCEEDED')).toHaveLength(1);
    // A second breach (another limit) completes the pattern.
    await securityEvents.record({
      type: 'RATE_LIMIT_EXCEEDED',
      ctx: { ip },
      description: 'Request limit "login" exceeded.',
    });
    expect(await eventsFor(ip, 'API_ABUSE_SUSPECTED')).toHaveLength(1);
    expect(await ipRules.isBlocked(ip)).toBe(true);
  });

  it('never blocks an allow-listed address, and lets it past rate limits', async () => {
    await set('security.failed_login_ip_threshold', 10);
    const ip = nextIp();
    expect(
      (await call(admin.token, 'post', '/ip-rules', { ip, list: 'ALLOW', reason: 'Office network', hours: null }))
        .status,
    ).toBe(201);
    for (let i = 0; i < 10; i += 1) await failLogin(ip, `staff-${i}-${uniq()}@example.com`);
    const [finding] = await eventsFor(ip, 'PASSWORD_GUESSING_SUSPECTED');
    expect(finding.action_taken).toMatch(/allow-listed/); // still alerted, never blocked
    expect((await request(app).get('/api/v1/categories').set(from(ip))).status).toBe(200);
    for (let i = 0; i < 20; i += 1) {
      const r = await request(app)
        .post('/api/v1/auth/password/forgot')
        .set({ ...from(ip), 'X-Test-Rate-Limit': 'on' })
        .send({ email: `o-${uniq()}@example.com` });
      expect(r.status).not.toBe(429);
    }
  });

  it('doubles the block for a repeat offender (and never blocks forever automatically)', async () => {
    const ip = nextIp();
    const first = await ipRules.autoBlock(ip, { minutes: 15, reason: 'Test 1' });
    await db.query(
      `UPDATE ip_rules SET expires_at = now() - interval '1 second', created_at = now() - interval '1 hour' WHERE id = $1`,
      [first.id],
    );
    ipRules.invalidate();
    const second = await ipRules.autoBlock(ip, { minutes: 15, reason: 'Test 2' });
    expect([first.minutes, second.minutes]).toEqual([15, 30]);
    const { rows } = await db.query(
      `SELECT count(*)::int AS n FROM ip_rules WHERE source = 'AUTOMATIC' AND expires_at IS NULL`,
    );
    expect(rows[0].n).toBe(0);
  });

  it('flags many new accounts from one address for review (never blocks)', async () => {
    await set('security.registrations_per_ip_hour', 3);
    const ip = nextIp();
    for (let i = 0; i < 3; i += 1) {
      const res = await request(app)
        .post('/api/v1/auth/register/customer')
        .set(from(ip))
        .send({
          fullName: 'Signup Person',
          email: `signup-${uniq()}@example.com`,
          phone: `+2547${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
          password: 'Safari2026pass',
          countyId: 47,
          acceptTerms: true,
        });
      expect(res.status).toBe(201);
    }
    await detector.evaluate({ trigger: 'REGISTERED', ip }); // the check also runs after each sign-up
    const [finding] = await eventsFor(ip, 'MULTIPLE_ACCOUNTS_ONE_SOURCE');
    expect(finding).toMatchObject({ severity: 'MEDIUM', classification: 'SUSPICIOUS', action_taken: 'ALERTED' });
    expect(await ipRules.isBlocked(ip)).toBe(false);
  });

  it('flags an admin opening an unusual number of ID numbers', async () => {
    await set('security.admin_sensitive_views_threshold', 5);
    const reviewer = await adminLogin(app, { role: 'ADMIN', fullName: 'Curious Reviewer' });
    const shop = await vendorAccount(app, { place: PLACES.westlands, name: `ID View Shop ${uniq()}` });
    for (let i = 0; i < 5; i += 1)
      await request(app).get(`/api/v1/admin/vendors/${shop.userId}`).set(bearer(reviewer.token));
    await new Promise((r) => setTimeout(r, 200));
    const { rows } = await db.query(
      `SELECT * FROM security_events WHERE type = 'ABNORMAL_ADMIN_ACTIVITY' AND user_id = $1`,
      [reviewer.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].description).toContain('Curious Reviewer');
  });

  it('reports a traffic spike against the normal rate', async () => {
    const base = Date.UTC(2030, 0, 1, 12, 0, 0);
    for (let m = 0; m < 20; m += 1) for (let i = 0; i < 100; i += 1) detector.countRequest(base + m * 60_000);
    for (let i = 0; i < 1000; i += 1) detector.countRequest(base + 20 * 60_000);
    expect(await detector.checkTrafficSpike(base + 21 * 60_000 + 1)).toBe(true);
    const { rows } = await db.query(
      `SELECT metadata FROM security_events WHERE type = 'TRAFFIC_SPIKE' ORDER BY id DESC LIMIT 1`,
    );
    expect(rows[0].metadata).toMatchObject({ requests: 1000, normalPerMinute: 100 });
  });
});

// -----------------------------------------------------------------------------
describe('IP management', () => {
  it('blocks, shows and unblocks an address by hand, all audited', async () => {
    const ip = '198.51.100.7';
    const res = await call(admin.token, 'post', '/ip-rules', {
      ip,
      list: 'BLOCK',
      reason: 'Excessive malicious requests',
      hours: 24,
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      ip: `${ip}/32`,
      list: 'BLOCK',
      source: 'MANUAL',
      active: true,
      createdBy: { name: 'Mwangi Security' },
    });
    expect((await request(app).get('/api/v1/categories').set(from(ip))).body.errorCode).toBe('IP_BLOCKED');

    const look = (await call(admin.token, 'get', `/ips/${ip}`)).body.data;
    expect(look).toMatchObject({ status: 'BLOCKED', activeRule: { reason: 'Excessive malicious requests' } });
    expect(look.signIns30d).toEqual(expect.objectContaining({ failed: expect.any(Number) }));

    await call(admin.token, 'delete', `/ip-rules/${res.body.data.id}`, {
      reason: 'Customer called; shared office line',
    });
    expect((await request(app).get('/api/v1/categories').set(from(ip))).status).toBe(200);
    const { rows } = await db.query(
      `SELECT action, reason FROM audit_logs WHERE target_type = 'IP' AND target_id = $1 ORDER BY id`,
      [`${ip}/32`],
    );
    expect(rows.map((r) => r.action)).toEqual(['IP_BLOCKED', 'IP_UNBLOCKED']);
  });

  it('refuses ranges that could cut off a mobile network, and blocking yourself', async () => {
    const wide = await call(admin.token, 'post', '/ip-rules', {
      ip: '105.0.0.0/8',
      list: 'BLOCK',
      reason: 'Too wide a range',
      hours: 1,
    });
    expect(wide.status).toBe(422);
    const ip = nextIp();
    const self = await request(app)
      .post('/api/v1/admin/security/ip-rules')
      .set({ ...bearer(admin.token), ...from(ip) })
      .send({ ip, list: 'BLOCK', reason: 'Oops, my own address', hours: 1 });
    expect(self.body.errorCode).toBe('INVALID_STATE');
  });

  it('keeps permanent blocks for holders of security.block_ip_permanent', async () => {
    const ip = nextIp();
    const asAdmin = await call(admin.token, 'post', '/ip-rules', {
      ip,
      list: 'BLOCK',
      reason: 'Known bad host',
      hours: null,
    });
    expect(asAdmin.status).toBe(403);
    const sa = await adminLogin(app, { role: 'SUPER_ADMIN', fullName: 'Wanjiru Super' });
    const asSuper = await call(sa.token, 'post', '/ip-rules', {
      ip,
      list: 'BLOCK',
      reason: 'Known bad host',
      hours: null,
    });
    expect(asSuper.status).toBe(201);
    expect(asSuper.body.data.expiresAt).toBeNull();
    await call(sa.token, 'delete', `/ip-rules/${asSuper.body.data.id}`, { reason: 'Test clean-up' });
  });
});

// -----------------------------------------------------------------------------
describe('incident log and triage', () => {
  it('lets a person confirm an incident and resolve it; the facts stay unchanged', async () => {
    const ip = nextIp();
    const id = await securityEvents.record({
      type: 'FORGED_PAYMENT_CALLBACK',
      severity: 'HIGH',
      classification: 'POTENTIAL_THREAT',
      ctx: { ip, endpoint: '/api/v1/payments/mpesa/callback/x', method: 'POST' },
      description: 'A request tried to deliver a payment callback without the secret token.',
      actionTaken: 'REJECTED',
    });
    const list = (await call(admin.token, 'get', `/events?ip=${ip}`)).body.data;
    expect(list[0]).toMatchObject({
      id,
      severity: 'HIGH',
      status: 'OPEN',
      endpoint: '/api/v1/payments/mpesa/callback/x',
    });

    const noNote = await call(admin.token, 'patch', `/events/${id}`, { status: 'RESOLVED' });
    expect(noNote.status).toBe(422);
    await call(admin.token, 'patch', `/events/${id}`, {
      classification: 'CONFIRMED_INCIDENT',
      status: 'ACKNOWLEDGED',
      note: 'Confirmed with Safaricom logs',
    });
    const done = await call(admin.token, 'patch', `/events/${id}`, {
      status: 'RESOLVED',
      note: 'Callback token rotated',
    });
    expect(done.body.data).toMatchObject({
      status: 'RESOLVED',
      classification: 'CONFIRMED_INCIDENT',
      resolvedBy: 'Mwangi Security',
      resolutionNote: 'Callback token rotated',
    });
    const { rows } = await db.query(
      `SELECT action FROM audit_logs WHERE target_type = 'SECURITY_EVENT' AND target_id = $1 ORDER BY id`,
      [String(id)],
    );
    expect(rows.map((r) => r.action)).toEqual(['SECURITY_INCIDENT_CONFIRMED', 'SECURITY_EVENT_TRIAGED']);
    await expect(db.query(`UPDATE security_events SET description = 'edited' WHERE id = $1`, [id])).rejects.toThrow();
    await expect(db.query('DELETE FROM security_events WHERE id = $1', [id])).rejects.toThrow();
  });

  it('shows the overview with tiles, status and top sources', async () => {
    const o = (await call(admin.token, 'get', '/overview?hours=24')).body.data;
    expect(o.status.level).toMatch(/^(NORMAL|WATCH|ELEVATED|CRITICAL)$/);
    expect(o.tiles.blockedIps).toBeGreaterThan(0);
    expect(o.tiles.failedLogins).toBeGreaterThan(0);
    expect(o.tiles.authenticationAlerts).toBeGreaterThan(0);
    expect(o.hourly.length).toBeGreaterThanOrEqual(24);
    expect(o.topSources.length).toBeGreaterThan(0);
    expect((await call(admin.token, 'get', '/events/types')).body.data).toContain('PASSWORD_GUESSING_SUSPECTED');
  });

  it('is for admins with the Security permissions only', async () => {
    const shop = await vendorAccount(app, { place: PLACES.westlands, name: `Sec Shop ${uniq()}` });
    expect((await call(shop.token, 'get', '/overview')).status).toBe(403);
  });
});

// -----------------------------------------------------------------------------
describe('data retention', () => {
  it('deletes old sign-in records (they hold IP addresses) but keeps the incident history', async () => {
    await db.query(
      `INSERT INTO login_attempts (identifier_hash, ip, success, created_at) VALUES ('old', '192.0.2.1', false, now() - interval '200 days')`,
    );
    const before = (await db.query('SELECT count(*)::int AS n FROM security_events')).rows[0].n;
    expect(await maintenance.run()).toBeGreaterThanOrEqual(1);
    expect((await db.query(`SELECT 1 FROM login_attempts WHERE identifier_hash = 'old'`)).rows).toHaveLength(0);
    expect((await db.query('SELECT count(*)::int AS n FROM security_events')).rows[0].n).toBe(before);
  });
});
