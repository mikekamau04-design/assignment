'use strict';

/**
 * Phase 14 (part A): Super Admin controls - admin accounts, roles and
 * permissions, settings, Kenya locations, vendor themes and the system audit.
 */

const request = require('supertest');
const db = require('../src/config/database');
const settings = require('../src/services/settings.service');
const emailOutbox = require('../src/providers/email').outbox;
const { createApp } = require('../src/app');
const { PLACES, uniq, kenyanPhone } = require('./helpers/fixtures');
const { PASSWORD, bearer, adminLogin, vendorAccount, registerCustomer } = require('./helpers/api');

const app = createApp();
afterAll(() => db.close());

let sa;
let admin;
beforeAll(async () => {
  sa = await adminLogin(app, { role: 'SUPER_ADMIN', fullName: 'Wairimu Super' });
  admin = await adminLogin(app, { role: 'ADMIN', fullName: 'Kevin Ops' });
});

const call = (token, method, url, body) => request(app)[method](`/api/v1${url}`).set(bearer(token)).send(body);
const latestCode = (to) => {
  const msg = [...emailOutbox].reverse().find((m) => m.to === to);
  return msg.text.match(/\b(\d{6})\b/)[1];
};
const login = (identifier, password = PASSWORD) =>
  request(app).post('/api/v1/auth/login').send({ identifier, password, app: 'ADMIN' });
const auditActions = async (targetId) =>
  (await db.query('SELECT action FROM audit_logs WHERE target_id = $1 ORDER BY id', [String(targetId)])).rows.map(
    (r) => r.action,
  );

/** Invites an admin, lets them set their password, signs them in. */
async function invitedAdmin(roles) {
  const email = `staff-${uniq()}@africart.test`;
  const res = await call(sa.token, 'post', '/super-admin/admins', {
    fullName: 'New Staff Member',
    email,
    phone: kenyanPhone(),
    roles,
  });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  await request(app)
    .post('/api/v1/auth/password/reset')
    .send({ email, code: latestCode(email), newPassword: PASSWORD });
  const signIn = await login(email);
  return { id: res.body.data.id, email, token: signIn.body.data?.tokens.accessToken, signIn };
}

// -----------------------------------------------------------------------------
describe('admin management', () => {
  it('invites an admin who sets their own password (nobody else ever knows it)', async () => {
    const email = `invitee-${uniq()}@africart.test`;
    const res = await call(sa.token, 'post', '/super-admin/admins', {
      fullName: 'Achieng Support',
      email,
      phone: kenyanPhone(),
      roles: ['ADMIN'],
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ email, roles: ['ADMIN'], emailVerified: false });
    expect((await login(email, 'guess-the-password-1')).status).toBe(401); // no usable password yet

    await request(app)
      .post('/api/v1/auth/password/reset')
      .send({ email, code: latestCode(email), newPassword: PASSWORD });
    const signIn = await login(email);
    expect(signIn.status).toBe(200);
    expect(await auditActions(res.body.data.id)).toContain('ADMIN_CREATED');

    const list = (await call(sa.token, 'get', '/super-admin/admins')).body.data;
    expect(list.find((a) => a.email === email)).toMatchObject({ emailVerified: true });
  });

  it('deactivates an admin (signed out everywhere) and reactivates them', async () => {
    const staff = await invitedAdmin(['ADMIN']);
    await call(sa.token, 'post', `/super-admin/admins/${staff.id}/deactivate`, { reason: 'Left the company' });
    expect((await call(staff.token, 'get', '/admin/dashboard')).status).toBe(401);
    expect((await login(staff.email)).status).not.toBe(200);
    await call(sa.token, 'post', `/super-admin/admins/${staff.id}/reactivate`, { reason: 'Rehired' });
    expect((await login(staff.email)).status).toBe(200);
    expect(await auditActions(staff.id)).toEqual(expect.arrayContaining(['ADMIN_DEACTIVATED', 'ADMIN_REACTIVATED']));
  });

  it('protects Super Admin accounts', async () => {
    expect(
      (await call(sa.token, 'post', `/super-admin/admins/${sa.id}/deactivate`, { reason: 'Testing myself' })).status,
    ).toBe(403);
    const self = await call(sa.token, 'patch', `/super-admin/admins/${sa.id}`, { roles: ['ADMIN'], reason: 'Testing' });
    expect(self.status).toBe(403);
    // Ordinary admins cannot reach Admin Management at all.
    expect((await call(admin.token, 'get', '/super-admin/admins')).status).toBe(403);
  });

  it('refuses app roles and unknown roles for staff', async () => {
    const res = await call(sa.token, 'post', '/super-admin/admins', {
      fullName: 'Wrong Role',
      email: `wrong-${uniq()}@africart.test`,
      phone: kenyanPhone(),
      roles: ['VENDOR'],
    });
    expect(res.status).toBe(422);
  });
});

// -----------------------------------------------------------------------------
describe('roles and permissions', () => {
  it('creates a custom role whose holders get exactly its permissions, live', async () => {
    const code = `FINANCE_${
      uniq()
        .toUpperCase()
        .replace(/[^A-Z]/g, '')
        .slice(0, 8) || 'X'
    }`;
    const created = await call(sa.token, 'post', '/super-admin/roles', {
      code,
      name: 'Finance Admin',
      permissions: ['transactions.view', 'dashboard.view'],
    });
    expect(created.status).toBe(201);
    const staff = await invitedAdmin([code]);
    expect(staff.signIn.status).toBe(200); // custom roles may use the dashboard
    expect((await call(staff.token, 'get', '/admin/finance/summary')).status).toBe(200);
    expect((await call(staff.token, 'get', '/admin/users')).status).toBe(403);

    // Granting a permission applies on the very next request.
    await call(sa.token, 'patch', `/super-admin/roles/${code}`, {
      permissions: ['transactions.view', 'dashboard.view', 'users.view'],
      reason: 'Needs to look up customers for refunds',
    });
    expect((await call(staff.token, 'get', '/admin/users')).status).toBe(200);
    const [log] = (
      await db.query(
        `SELECT previous_value, new_value FROM audit_logs WHERE action = 'ROLE_PERMISSIONS_CHANGED' AND target_id = $1`,
        [code],
      )
    ).rows;
    expect(log.new_value.added).toEqual(['users.view']);

    // A role in use cannot be deleted.
    expect((await call(sa.token, 'delete', `/super-admin/roles/${code}`)).body.errorCode).toBe('INVALID_STATE');
  });

  it('never lets anyone grant a permission they do not hold', async () => {
    const code = `ROLEMGR_${
      uniq()
        .toUpperCase()
        .replace(/[^A-Z]/g, '')
        .slice(0, 6) || 'X'
    }`;
    await call(sa.token, 'post', '/super-admin/roles', {
      code,
      name: 'Role manager',
      permissions: ['roles.manage', 'users.view'],
    });
    const manager = await invitedAdmin([code]);
    const sneaky = await call(manager.token, 'post', '/super-admin/roles', {
      code: `SNEAKY_${
        uniq()
          .toUpperCase()
          .replace(/[^A-Z]/g, '')
          .slice(0, 6) || 'X'
      }`,
      name: 'Escalation',
      permissions: ['admins.manage'],
    });
    expect(sneaky.status).toBe(403);
    const self = await call(manager.token, 'patch', `/super-admin/roles/${code}`, {
      permissions: ['roles.manage', 'users.view', 'settings.edit'],
    });
    expect(self.status).toBe(403);
  });

  it('keeps the Super Admin role complete and app roles out of it', async () => {
    expect((await call(sa.token, 'patch', '/super-admin/roles/SUPER_ADMIN', { permissions: [] })).body.errorCode).toBe(
      'INVALID_STATE',
    );
    expect(
      (await call(sa.token, 'patch', '/super-admin/roles/CUSTOMER', { permissions: ['users.view'] })).body.errorCode,
    ).toBe('INVALID_STATE');
    const roles = (await call(sa.token, 'get', '/super-admin/roles')).body.data;
    const all = (await call(sa.token, 'get', '/super-admin/permissions')).body.data;
    expect(roles.find((r) => r.code === 'SUPER_ADMIN').permissions).toHaveLength(all.length);
  });
});

// -----------------------------------------------------------------------------
describe('platform settings', () => {
  afterAll(async () => {
    await db.query(`UPDATE settings SET value = '50' WHERE key = 'shopping.max_radius_km'`);
    settings.clearCache();
  });

  it('changes a setting with a reason, keeps the history and audits it', async () => {
    const res = await call(sa.token, 'patch', '/super-admin/settings/shopping.max_radius_km', {
      value: 48,
      reason: 'Matatu routes reach further now',
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ value: 48, changed: true });
    expect(await settings.get('shopping.max_radius_km')).toBe(48); // the cache was refreshed

    const [h] = (
      await db.query(
        `SELECT * FROM settings_history WHERE setting_key = 'shopping.max_radius_km' ORDER BY version DESC LIMIT 1`,
      )
    ).rows;
    expect(h).toMatchObject({ new_value: 48, changed_by: sa.id, reason: 'Matatu routes reach further now' });
    const [a] = (await db.query(`SELECT * FROM audit_logs WHERE action = 'SETTING_CHANGED' ORDER BY id DESC LIMIT 1`))
      .rows;
    expect(a).toMatchObject({ actor_user_id: sa.id, target_id: 'shopping.max_radius_km' });
  });

  it('refuses the retired money settings: commissions and fees are pricing rules now', async () => {
    const res = await call(sa.token, 'patch', '/super-admin/settings/commission.vendor_default_bps', {
      value: 1200,
      reason: 'Old way of changing commissions',
    });
    expect(res.body.errorCode).toBe('VALIDATION_ERROR');
    expect(res.body.message).toMatch(/Pricing rules/);
    const list = (await call(sa.token, 'get', '/admin/settings')).body.data;
    expect(JSON.stringify(list)).not.toContain('commission.vendor_default_bps');
  });

  it('validates the value against the setting’s type and limits', async () => {
    const bad = (key, value) =>
      call(sa.token, 'patch', `/super-admin/settings/${key}`, { value, reason: 'Testing limits' });
    expect((await bad('shopping.max_radius_km', 500)).body.errorCode).toBe('VALIDATION_ERROR'); // max 200 km
    expect((await bad('commission.vendor_default_bps', 12.5)).body.errorCode).toBe('VALIDATION_ERROR');
    expect((await bad('orders.customer_cancel_before_accept', 'yes')).body.errorCode).toBe('VALIDATION_ERROR');
    expect((await bad('ranking.vendor_weights', { distance: 2 })).body.errorCode).toBe('VALIDATION_ERROR');
    const ok = await bad('shopping.max_radius_km', 45);
    expect(ok.body.data.value).toBe(45);
    expect((await call(sa.token, 'patch', '/super-admin/settings/shopping.max_radius_km', { value: 45 })).status).toBe(
      422,
    ); // reason required
  });

  it('is for the Super Admin only by default', async () => {
    const res = await call(admin.token, 'patch', '/super-admin/settings/shopping.max_radius_km', {
      value: 40,
      reason: 'Trying it out',
    });
    expect(res.status).toBe(403);
  });
});

// -----------------------------------------------------------------------------
describe('Kenya locations', () => {
  it('pauses service in a county (new addresses there are refused) and resumes it', async () => {
    const nakuru = PLACES.nakuru.countyId;
    const customer = await registerCustomer(app);
    await db.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [customer.user.id]);
    const addAddress = () =>
      request(app)
        .post('/api/v1/customers/me/addresses')
        .set(bearer(customer.token))
        .send({ lat: PLACES.nakuru.lat, lng: PLACES.nakuru.lng, addressLine: 'Kenyatta Lane, Nakuru' });
    try {
      const paused = await call(sa.token, 'patch', `/super-admin/counties/${nakuru}`, {
        isActive: false,
        reason: 'Service paused during floods',
      });
      expect(paused.body.data.isActive).toBe(false);
      expect((await addAddress()).body.errorCode).toBe('OUTSIDE_SERVICE_AREA');
    } finally {
      await call(sa.token, 'patch', `/super-admin/counties/${nakuru}`, { isActive: true, reason: 'Service resumed' });
    }
    expect((await addAddress()).status).toBe(201);
    expect(await auditActions(nakuru)).toEqual(
      expect.arrayContaining(['COUNTY_SERVICE_PAUSED', 'COUNTY_SERVICE_RESUMED']),
    );
  });

  it('adds and renames sub-counties without duplicates', async () => {
    const name = `Test Ward ${uniq()}`;
    const added = await call(sa.token, 'post', `/super-admin/counties/47/sub-counties`, { name });
    expect(added.status).toBe(201);
    const sub = added.body.data.subCounties.find((s) => s.name === name);
    expect((await call(sa.token, 'post', `/super-admin/counties/47/sub-counties`, { name })).body.errorCode).toBe(
      'CONFLICT',
    );
    const renamed = await call(sa.token, 'patch', `/super-admin/sub-counties/${sub.id}`, {
      name: `${name} North`,
      isActive: false,
    });
    expect(renamed.body.data.subCounties.find((s) => s.id === sub.id)).toMatchObject({
      name: `${name} North`,
      isActive: false,
    });
    // Leave the official list as it was (other tests check its exact size).
    await db.query('DELETE FROM sub_counties WHERE id = $1', [sub.id]);
  });
});

// -----------------------------------------------------------------------------
describe('vendor themes', () => {
  let vendor;
  beforeAll(async () => {
    vendor = await vendorAccount(app, { place: PLACES.westlands, name: `Themed Shop ${uniq()}` });
    await call(vendor.token, 'put', '/vendors/me/theme', { primaryColor: '#7B1FA2' });
  });
  afterAll(async () => {
    await db.query(
      `UPDATE settings SET value = '{"allowCustomColors":true,"allowBackgroundColor":true,"minContrastRatio":4.5}' WHERE key = 'themes.policy'`,
    );
    settings.clearCache();
  });

  it('lists vendor themes, disables an inappropriate one and enables it again', async () => {
    const overview = (await call(sa.token, 'get', '/super-admin/themes')).body.data;
    expect(overview.vendorThemes.find((t) => t.shopId === vendor.shop.id)).toMatchObject({ isDisabled: false });

    await call(sa.token, 'post', `/super-admin/themes/shops/${vendor.shop.id}/disable`, {
      reason: 'Colours imitate another brand',
    });
    const shown = (await call(vendor.token, 'get', '/vendors/me/theme')).body.data;
    expect(shown).toMatchObject({ source: 'DISABLED_BY_ADMIN', disabledReason: 'Colours imitate another brand' });
    expect((await call(vendor.token, 'put', '/vendors/me/theme', { primaryColor: '#123456' })).body.errorCode).toBe(
      'THEME_NOT_ALLOWED',
    );

    await call(sa.token, 'post', `/super-admin/themes/shops/${vendor.shop.id}/enable`, {
      reason: 'Vendor changed their branding',
    });
    await call(sa.token, 'post', `/super-admin/themes/shops/${vendor.shop.id}/reset`, {
      reason: 'Back to the default',
    });
    expect((await call(vendor.token, 'get', '/vendors/me/theme')).body.data.source).toBe('PLATFORM_DEFAULT');
    expect(await auditActions(vendor.shop.id)).toEqual([
      'SHOP_THEME_DISABLED',
      'SHOP_THEME_ENABLED',
      'SHOP_THEME_RESET',
    ]);
  });

  it('only accepts presets that are readable, and controls what vendors may change', async () => {
    const unreadable = await call(sa.token, 'post', '/super-admin/themes/presets', {
      name: `Low contrast ${uniq()}`,
      colors: {
        primaryColor: '#EEEEEE',
        secondaryColor: '#FFFFFF',
        accentColor: '#FAFAFA',
        buttonColor: '#F0F0F0',
        textColor: '#DDDDDD',
        backgroundColor: '#FFFFFF',
      },
    });
    expect(unreadable.body.errorCode).toBe('THEME_CONTRAST_TOO_LOW');
    const created = await call(sa.token, 'post', '/super-admin/themes/presets', {
      name: `Savannah ${uniq()}`,
      colors: {
        primaryColor: '#8D4B00',
        secondaryColor: '#FFF4E5',
        accentColor: '#B35C00',
        buttonColor: '#8D4B00',
        textColor: '#2B1A00',
        backgroundColor: '#FFFFFF',
      },
    });
    expect(created.status).toBe(201);

    await call(sa.token, 'put', '/super-admin/themes/policy', {
      policy: { allowCustomColors: false, allowBackgroundColor: false, minContrastRatio: 4.5 },
      reason: 'Presets only during the brand review',
    });
    expect((await call(vendor.token, 'put', '/vendors/me/theme', { primaryColor: '#123456' })).body.errorCode).toBe(
      'THEME_NOT_ALLOWED',
    );
    const low = await call(sa.token, 'put', '/super-admin/themes/policy', {
      policy: { allowCustomColors: true, allowBackgroundColor: true, minContrastRatio: 2 },
      reason: 'Trying to weaken accessibility',
    });
    expect(low.status).toBe(422); // never below WCAG's 3:1
  });
});

// -----------------------------------------------------------------------------
describe('system audit', () => {
  it('answers who changed commissions and who failed to sign in', async () => {
    // A commission change is a new pricing-rules version (password confirmed first).
    await call(sa.token, 'post', '/auth/reauthenticate', { password: PASSWORD });
    const current = (await call(sa.token, 'get', '/super-admin/finance/pricing')).body.data;
    const config = current.versions.find((x) => x.version === current.inForce).config;
    const changed = await call(sa.token, 'post', '/super-admin/finance/pricing', {
      config: { ...config, riderShareBps: config.riderShareBps === 8000 ? 8100 : 8000 },
      reason: 'Rider share review for the system audit test',
    });
    expect(changed.status).toBe(201);
    const questions = (await call(sa.token, 'get', '/super-admin/system-audit')).body.data;
    expect(questions).toHaveProperty('failedLogins');
    const commissions = (await call(sa.token, 'get', '/super-admin/system-audit/commissions')).body.data;
    expect(commissions.items[0]).toMatchObject({
      action: 'PRICING_RULES_SCHEDULED',
      actor: { name: 'Wairimu Super' },
    });
    await call(sa.token, 'post', '/super-admin/finance/pricing', { config, reason: 'Back to the agreed rider share' });

    const email = `nobody-${uniq()}@africart.test`;
    await request(app).post('/api/v1/auth/login').send({ identifier: email, password: 'Wrong-pass-123', app: 'ADMIN' });
    const failed = (await call(sa.token, 'get', '/super-admin/system-audit/failedLogins?app=ADMIN')).body.data;
    expect(failed.items[0]).toMatchObject({ success: false, user: null }); // unknown account: no identity stored
  });
});
