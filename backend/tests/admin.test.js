'use strict';

/**
 * Phase 13: the admin dashboard API - browser sessions (httpOnly cookie), the
 * dashboard overview, user management, the audit log viewer, reports and
 * read-only settings.
 */

const request = require('supertest');
const db = require('../src/config/database');
const users = require('../src/models/user.model');
const { hashPassword } = require('../src/utils/password');
const { createApp } = require('../src/app');
const { uniq, kenyanPhone, PLACES } = require('./helpers/fixtures');
const { PASSWORD, bearer, adminLogin, vendorAccount, verifiedCustomer, registerCustomer } = require('./helpers/api');

const app = createApp();
afterAll(() => db.close());

const WEB = { 'X-AfriCart-Client': 'admin-web' };

let admin;
let vendor;
beforeAll(async () => {
  admin = await adminLogin(app, { role: 'ADMIN', fullName: 'Njeri Operations' });
  vendor = await vendorAccount(app, { place: PLACES.westlands, name: `Admin Test Shop ${uniq()}` });
});

const call = (token, method, url, body) => request(app)[method](`/api/v1${url}`).set(bearer(token)).send(body);

async function adminCredentials() {
  const email = `web-admin-${uniq()}@africart.test`;
  const u = await users.create(db, {
    fullName: 'Web Admin',
    email,
    phone: kenyanPhone(),
    passwordHash: await hashPassword(PASSWORD),
    emailVerified: true,
  });
  await users.addRole(db, u.id, 'ADMIN');
  return { email, id: u.id };
}

const cookieFrom = (res) => (res.headers['set-cookie'] || []).find((c) => c.startsWith('africart_admin_rt='));
const cookieValue = (setCookie) => setCookie.split(';')[0];

// -----------------------------------------------------------------------------
describe('dashboard sign-in (browser session)', () => {
  it('keeps the refresh token in an httpOnly cookie, never in the page', async () => {
    const { email } = await adminCredentials();
    const res = await request(app)
      .post('/api/v1/auth/login')
      .set(WEB)
      .send({ identifier: email, password: PASSWORD, app: 'ADMIN' });
    expect(res.status).toBe(200);
    expect(res.body.data.tokens.accessToken).toEqual(expect.any(String));
    expect(res.body.data.tokens.refreshToken).toBeUndefined();
    const cookie = cookieFrom(res);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);

    // Refresh with the cookie: a new access token and a rotated cookie.
    const refreshed = await request(app)
      .post('/api/v1/auth/refresh')
      .set(WEB)
      .set('Cookie', cookieValue(cookie))
      .send({});
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.tokens.refreshToken).toBeUndefined();
    const rotated = cookieFrom(refreshed);
    expect(cookieValue(rotated)).not.toBe(cookieValue(cookie));

    // The old cookie again = theft signal: the whole session family ends.
    const reused = await request(app).post('/api/v1/auth/refresh').set(WEB).set('Cookie', cookieValue(cookie)).send({});
    expect(reused.body.errorCode).toBe('REFRESH_TOKEN_REUSED');
    expect(cookieFrom(reused)).toMatch(/Expires=Thu, 01 Jan 1970/); // cleared
  });

  it('ignores the cookie without the dashboard header (no cross-site use)', async () => {
    const { email } = await adminCredentials();
    const login = await request(app)
      .post('/api/v1/auth/login')
      .set(WEB)
      .send({ identifier: email, password: PASSWORD, app: 'ADMIN' });
    const res = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieValue(cookieFrom(login)))
      .send({});
    expect(res.body.errorCode).toBe('REFRESH_TOKEN_INVALID');
  });

  it('keeps the cookie when the server fails temporarily (no sign-out on a hiccup)', async () => {
    const authService = require('../src/services/auth.service');
    const { email } = await adminCredentials();
    const login = await request(app)
      .post('/api/v1/auth/login')
      .set(WEB)
      .send({ identifier: email, password: PASSWORD, app: 'ADMIN' });
    const spy = jest.spyOn(authService, 'refresh').mockRejectedValueOnce(new Error('database briefly unavailable'));
    try {
      const failed = await request(app)
        .post('/api/v1/auth/refresh')
        .set(WEB)
        .set('Cookie', cookieValue(cookieFrom(login)))
        .send({});
      expect(failed.status).toBe(500);
      expect(cookieFrom(failed)).toBeUndefined(); // not cleared
    } finally {
      spy.mockRestore();
    }
    const retried = await request(app)
      .post('/api/v1/auth/refresh')
      .set(WEB)
      .set('Cookie', cookieValue(cookieFrom(login)))
      .send({});
    expect(retried.status).toBe(200);
  });

  it('clears the cookie on sign-out', async () => {
    const { email } = await adminCredentials();
    const login = await request(app)
      .post('/api/v1/auth/login')
      .set(WEB)
      .send({ identifier: email, password: PASSWORD, app: 'ADMIN' });
    const out = await request(app)
      .post('/api/v1/auth/logout')
      .set(WEB)
      .set(bearer(login.body.data.tokens.accessToken))
      .send({});
    expect(cookieFrom(out)).toMatch(/Expires=Thu, 01 Jan 1970/);
    const again = await request(app)
      .post('/api/v1/auth/refresh')
      .set(WEB)
      .set('Cookie', cookieValue(cookieFrom(login)))
      .send({});
    expect(again.status).toBe(401);
  });

  it('leaves the mobile apps unchanged (refresh token in the body)', async () => {
    const c = await registerCustomer(app);
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ identifier: c.email, password: PASSWORD, app: 'CUSTOMER' });
    expect(res.body.data.tokens.refreshToken).toEqual(expect.any(String));
    expect(cookieFrom(res)).toBeUndefined();
  });
});

// -----------------------------------------------------------------------------
describe('dashboard overview', () => {
  it("returns today's numbers, what needs attention and 14 days of trends", async () => {
    const res = await call(admin.token, 'get', '/admin/dashboard');
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.today).toEqual(expect.objectContaining({ paidOrders: expect.any(Number), gmvCents: expect.any(Number) }));
    expect(d.trend14d).toHaveLength(14);
    const { rows } = await db.query(`SELECT count(*)::int AS n FROM vendors WHERE account_status = 'PENDING_APPROVAL'`);
    expect(d.attention.vendorsToApprove).toBe(rows[0].n);
    expect(d.people.activeVendors).toBeGreaterThan(0);
  });

  it('is for admins only', async () => {
    expect((await call(vendor.token, 'get', '/admin/dashboard')).status).toBe(403);
  });
});

// -----------------------------------------------------------------------------
describe('users', () => {
  it('finds people by name, email or phone and shows their account', async () => {
    const c = await verifiedCustomer(app);
    const byEmail = (await call(admin.token, 'get', `/admin/users?q=${encodeURIComponent(c.email)}`)).body.data;
    expect(byEmail.map((u) => u.id)).toEqual([c.user.id]);
    const byPhone = (await call(admin.token, 'get', `/admin/users?q=${c.phone.slice(-7)}`)).body.data;
    expect(byPhone.map((u) => u.id)).toContain(c.user.id);
    const vendors = (await call(admin.token, 'get', '/admin/users?role=VENDOR&limit=100')).body.data;
    expect(vendors.every((u) => u.roles.includes('VENDOR'))).toBe(true);

    const detail = (await call(admin.token, 'get', `/admin/users/${c.user.id}`)).body.data;
    expect(detail).toMatchObject({ email: c.email, roles: ['CUSTOMER'], customer: { orders: 0 }, suspensions: [] });
  });

  it('does not match phone numbers when searching for an email that contains digits', async () => {
    const other = await registerCustomer(app);
    const digits = other.phone.slice(-6);
    const jane = await registerCustomer(app, { email: `jane${digits}-${uniq()}@example.com` });
    const found = (await call(admin.token, 'get', `/admin/users?q=${encodeURIComponent(jane.email)}`)).body.data;
    expect(found.map((u) => u.id)).toEqual([jane.user.id]);
    const byNumber = (
      await call(admin.token, 'get', `/admin/users?q=${encodeURIComponent(`+254 ${other.phone.slice(4)}`)}`)
    ).body.data;
    expect(byNumber.map((u) => u.id)).toContain(other.user.id);
  });

  it('lets an admin correct a name (audited), but not email or phone', async () => {
    const c = await registerCustomer(app);
    const res = await call(admin.token, 'patch', `/admin/users/${c.user.id}`, {
      fullName: 'Wanjiku Mwangi',
      reason: 'Customer asked to fix a typo',
    });
    expect(res.body.data.fullName).toBe('Wanjiku Mwangi');
    expect(
      (await call(admin.token, 'patch', `/admin/users/${c.user.id}`, { email: 'x@y.co', reason: 'Testing' })).status,
    ).toBe(422);
    const { rows } = await db.query(
      `SELECT previous_value, new_value, actor_user_id FROM audit_logs WHERE action = 'USER_UPDATED' AND target_id = $1`,
      [c.user.id],
    );
    expect(rows[0]).toMatchObject({
      previous_value: { fullName: 'Test Customer' },
      new_value: { fullName: 'Wanjiku Mwangi' },
      actor_user_id: admin.id,
    });
  });

  it('suspends a customer from shopping while they can still sign in, then reactivates', async () => {
    const c = await verifiedCustomer(app);
    const res = await call(admin.token, 'post', `/admin/users/${c.user.id}/suspend`, {
      scope: 'CUSTOMER',
      reason: 'Repeated fake orders',
    });
    expect(res.body.data.activeSuspensions).toEqual(['CUSTOMER']);
    const checkout = await request(app)
      .post('/api/v1/orders/checkout')
      .set({ ...bearer(c.token), 'Idempotency-Key': `k-${uniq()}-${uniq()}` })
      .send({ addressId: c.addressId });
    expect(checkout.body.errorCode).toBe('ROLE_SUSPENDED');
    expect((await call(c.token, 'get', '/auth/me')).status).toBe(200);

    await call(admin.token, 'post', `/admin/users/${c.user.id}/reactivate`, {
      scope: 'CUSTOMER',
      reason: 'Appeal accepted',
    });
    const after = (await call(admin.token, 'get', `/admin/users/${c.user.id}`)).body.data;
    expect(after.activeSuspensions).toEqual([]);
    expect(after.suspensions[0]).toMatchObject({ status: 'LIFTED', liftReason: 'Appeal accepted' });
    const { rows } = await db.query(
      `SELECT action FROM audit_logs WHERE target_id = $1 AND action LIKE 'CUSTOMER_%' ORDER BY id`,
      [c.user.id],
    );
    expect(rows.map((r) => r.action)).toEqual(['CUSTOMER_SUSPENDED', 'CUSTOMER_REACTIVATED']);
  });

  it('suspends a whole account: every session ends and sign-in is refused', async () => {
    const c = await registerCustomer(app);
    await call(admin.token, 'post', `/admin/users/${c.user.id}/suspend`, {
      scope: 'ACCOUNT',
      reason: 'Fraud investigation',
    });
    expect((await call(c.token, 'get', '/auth/me')).status).toBeGreaterThanOrEqual(401);
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ identifier: c.email, password: PASSWORD, app: 'CUSTOMER' });
    expect(login.body.errorCode).toBe('ACCOUNT_SUSPENDED');

    await call(admin.token, 'post', `/admin/users/${c.user.id}/reactivate`, { scope: 'ACCOUNT', reason: 'Cleared' });
    const again = await request(app)
      .post('/api/v1/auth/login')
      .send({ identifier: c.email, password: PASSWORD, app: 'CUSTOMER' });
    expect(again.status).toBe(200);
  });

  it('signs someone out everywhere (audited)', async () => {
    const c = await registerCustomer(app);
    const res = await call(admin.token, 'post', `/admin/users/${c.user.id}/sign-out`, { reason: 'Phone was stolen' });
    expect(res.body.data.sessionsEnded).toBe(1);
    expect((await call(c.token, 'get', '/auth/me')).status).toBe(401);
  });

  it('leaves admin accounts to the Super Admin, and no one can suspend themselves', async () => {
    const other = await adminLogin(app, { role: 'ADMIN' });
    const res = await call(admin.token, 'post', `/admin/users/${other.id}/suspend`, {
      scope: 'ACCOUNT',
      reason: 'Testing it',
    });
    expect(res.status).toBe(403);
    const self = await call(admin.token, 'post', `/admin/users/${admin.id}/suspend`, {
      scope: 'ACCOUNT',
      reason: 'Testing it',
    });
    expect(self.status).toBe(403);
  });
});

// -----------------------------------------------------------------------------
describe('audit log', () => {
  it('filters by action and target, with previous and new values', async () => {
    const c = await registerCustomer(app);
    await call(admin.token, 'patch', `/admin/users/${c.user.id}`, { fullName: 'Audit Target', reason: 'Spelling fix' });
    const res = await call(admin.token, 'get', `/admin/audit-logs?action=USER_UPDATED&targetId=${c.user.id}`);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({
      actor: { id: admin.id, name: 'Njeri Operations', role: 'ADMIN' },
      action: 'USER_UPDATED',
      target: { type: 'USER', id: c.user.id },
      newValue: { fullName: 'Audit Target' },
      reason: 'Spelling fix',
    });
    const facets = (await call(admin.token, 'get', '/admin/audit-logs/facets')).body.data;
    expect(facets.actions).toContain('USER_UPDATED');
  });

  it('detects any tampering with the log', async () => {
    const ok = (await call(admin.token, 'get', '/admin/audit-logs/verify')).body.data;
    expect(ok).toMatchObject({ intact: true, problems: [] });
    expect(ok.rowsChecked).toBeGreaterThan(0);

    // Simulate someone with database access editing a row (rolled back afterwards).
    const ROLLBACK = new Error('rollback');
    let problems = [];
    await db
      .withTransaction(async (c) => {
        await c.query('ALTER TABLE audit_logs DISABLE TRIGGER USER');
        await c.query(`UPDATE audit_logs SET reason = 'nothing to see' WHERE id = (SELECT min(id) FROM audit_logs)`);
        problems = (await c.query('SELECT * FROM verify_audit_chain()')).rows;
        throw ROLLBACK;
      })
      .catch((err) => {
        if (err !== ROLLBACK) throw err;
      });
    expect(problems.length).toBeGreaterThan(0);
    expect((await call(admin.token, 'get', '/admin/audit-logs/verify')).body.data.intact).toBe(true);
  });

  it('exports as CSV, and the export is itself audited', async () => {
    const res = await request(app).get('/api/v1/admin/audit-logs/export?action=USER_UPDATED').set(bearer(admin.token));
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.text.split('\r\n')[0]).toContain('actor_name');
    const { rows } = await db.query(
      `SELECT actor_user_id FROM audit_logs WHERE action = 'AUDIT_LOG_EXPORTED' ORDER BY id DESC LIMIT 1`,
    );
    expect(rows[0].actor_user_id).toBe(admin.id);
  });
});

// -----------------------------------------------------------------------------
describe('reports', () => {
  it('produces each report as a table, without customer personal details', async () => {
    for (const type of ['orders', 'shop-sales', 'rider-deliveries']) {
      const res = await call(admin.token, 'get', `/admin/reports/${type}`);
      expect(res.status).toBe(200);
      expect(res.body.data.columns.length).toBeGreaterThan(3);
    }
    const orders = (await call(admin.token, 'get', '/admin/reports/orders')).body.data;
    const keys = orders.columns.map((c) => c.key).join(',');
    expect(keys).not.toMatch(/name|email|phone|address/);
    const shops = (await call(admin.token, 'get', '/admin/reports/shop-sales?limit=1')).body.data;
    expect(shops.rows.map((r) => r.shop)).toContain(vendor.shop.name);
  });

  it('downloads CSV (audited) and validates the request', async () => {
    const res = await request(app)
      .get('/api/v1/admin/reports/shop-sales?format=csv&countyId=47')
      .set(bearer(admin.token));
    expect(res.headers['content-disposition']).toMatch(/africart-shop-sales-.*\.csv/);
    expect(res.text.split('\r\n')[0]).toContain('Sales (KES)');
    const { rows } = await db.query(
      `SELECT target_id FROM audit_logs WHERE action = 'REPORT_EXPORTED' ORDER BY id DESC LIMIT 1`,
    );
    expect(rows[0].target_id).toBe('shop-sales');
    expect((await call(admin.token, 'get', '/admin/reports/customers')).status).toBe(422);
    const backwards = await call(admin.token, 'get', '/admin/reports/orders?from=2026-09-30&to=2026-09-01');
    expect(backwards.status).toBe(422);
  });
});

// -----------------------------------------------------------------------------
describe('settings (read-only for admins)', () => {
  it('lists every setting with its description and version, and its history', async () => {
    const list = (await call(admin.token, 'get', '/admin/settings')).body.data;
    const radius = list.find((s) => s.key === 'shopping.max_radius_km');
    expect(radius).toMatchObject({ type: 'NUMBER', category: 'Shopping', min: 1, max: 200 });
    const history = await call(admin.token, 'get', '/admin/settings/shopping.max_radius_km/history');
    expect(history.status).toBe(200);
    expect(Array.isArray(history.body.data)).toBe(true);
  });

  it('cannot be changed through the admin API', async () => {
    const res = await call(admin.token, 'patch', '/admin/settings/shopping.max_radius_km', { value: 80 });
    expect(res.status).toBe(404);
  });
});
