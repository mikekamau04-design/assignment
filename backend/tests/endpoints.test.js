'use strict';

/**
 * Phase 17: the success path of every endpoint the other test files only
 * reached with errors (found by recording the whole suite, `npm run docs:examples`).
 * tests/openapi.test.js keeps it that way: every documented endpoint must have a
 * passing call somewhere in the suite.
 */

const request = require('supertest');
const sharp = require('sharp');
const db = require('../src/config/database');
const { createApp } = require('../src/app');
const { PLACES, uniq, kenyanPhone, createProduct } = require('./helpers/fixtures');
const {
  bearer,
  adminLogin,
  vendorAccount,
  riderAccount,
  registerCustomer,
  verifiedCustomer,
} = require('./helpers/api');
const { flow } = require('./helpers/flow');

const app = createApp();
afterAll(() => db.close());

const shops = {};
let admin;
let superAdmin;
let journeys;
let png;
beforeAll(async () => {
  shops.grocer = await vendorAccount(app, { place: PLACES.westlands, name: `Endpoint Grocer ${uniq()}` });
  shops.electronics = await vendorAccount(app, { place: PLACES.nairobiCbd, name: `Endpoint Electronics ${uniq()}` });
  admin = await adminLogin(app, { role: 'ADMIN', fullName: 'Achieng Operations' });
  superAdmin = await adminLogin(app, { role: 'SUPER_ADMIN', fullName: 'Mutua Super' });
  journeys = flow(app, shops);
  png = await sharp({ create: { width: 800, height: 400, channels: 3, background: '#0F7B5F' } })
    .png()
    .toBuffer();
});

const call = (token, method, url, body) => request(app)[method](`/api/v1${url}`).set(bearer(token)).send(body);
const ok = (res, status = 200) => {
  if (res.status !== status)
    throw new Error(`${res.req.method} ${res.req.path} -> ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
};

// -----------------------------------------------------------------------------
describe('customer account', () => {
  it('reads the profile and session, sends a verification email, and signs out everywhere', async () => {
    const c = await registerCustomer(app);
    expect(ok(await call(c.token, 'get', '/users/me'))).toMatchObject({ email: c.email, emailVerified: false });
    // Registration already emailed a code; a new one may be requested after 60 seconds.
    await db.query(`UPDATE verification_codes SET created_at = now() - interval '2 minutes' WHERE user_id = $1`, [
      c.user.id,
    ]);
    ok(await call(c.token, 'post', '/auth/email/send-code', {}));
    ok(await call(c.token, 'post', '/auth/logout-all', {}));
    expect((await call(c.token, 'get', '/users/me')).status).toBe(401);
  });

  it('removes a registered phone from push notifications', async () => {
    const c = await registerCustomer(app);
    const token = `fcm-${uniq()}-${'x'.repeat(30)}`;
    ok(await call(c.token, 'post', '/users/me/device-tokens', { token, platform: 'ANDROID' }));
    ok(await call(c.token, 'delete', '/users/me/device-tokens', { token }));
    const { rows } = await db.query('SELECT 1 FROM device_tokens WHERE fcm_token = $1', [token]);
    expect(rows).toHaveLength(0);
  });

  it('shows one saved address, lists orders, and empties the cart', async () => {
    const c = await verifiedCustomer(app);
    expect(ok(await call(c.token, 'get', `/customers/me/addresses/${c.addressId}`))).toMatchObject({ id: c.addressId });
    await call(c.token, 'post', '/cart/items', {
      productId: (await createProduct(db, shops.grocer.shop.id)).id,
      quantity: 1,
    });
    ok(await call(c.token, 'delete', '/cart'));
    expect(ok(await call(c.token, 'get', '/cart')).shops).toHaveLength(0);

    const o = await journeys.unpaidOrder();
    const list = ok(await call(o.customer.token, 'get', '/orders'));
    expect(list.map((x) => x.id)).toContain(o.order.id);
  });
});

// -----------------------------------------------------------------------------
describe('vendor and rider self-service', () => {
  it('lists the vendor’s products, edits the shop description, and uploads a logo and banner', async () => {
    const v = await vendorAccount(app, { place: PLACES.westlands, name: `Self Service ${uniq()}` });
    await createProduct(db, v.shop.id, { name: 'Sukuma wiki bunch' });
    const products = ok(await call(v.token, 'get', '/vendors/me/products'));
    expect(products.map((p) => p.name)).toContain('Sukuma wiki bunch');

    const shop = ok(
      await call(v.token, 'patch', '/vendors/me/shop', { description: 'Fresh produce from Kiambu every morning' }),
    );
    expect(JSON.stringify(shop)).toContain('Fresh produce from Kiambu every morning');

    for (const kind of ['logo', 'banner']) {
      const res = await request(app)
        .post(`/api/v1/vendors/me/shop/${kind}`)
        .set(bearer(v.token))
        .attach(kind, png, `${kind}.png`);
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body.data)).toMatch(/\.webp/);
    }
  });

  it('lets a rider update the vehicle description', async () => {
    const r = await riderAccount(app, {});
    const me = ok(
      await call(r.token, 'patch', '/riders/me/vehicle', { vehicleMake: 'TVS HLX 125', vehicleColor: 'Red' }),
    );
    expect(JSON.stringify(me)).toMatch(/TVS HLX 125/);
  });

  it('lets the rider report a failed delivery on the way to the customer', async () => {
    const o = await journeys.paidOrder();
    const rider = await journeys.deliver(o, { stopOnTheWay: true });
    ok(
      await call(rider.token, 'post', `/deliveries/${o.deliveryId}/fail`, {
        reason: 'Customer not reachable at the gate',
      }),
    );
    const view = ok(await call(admin.token, 'get', `/admin/deliveries/${o.deliveryId}`));
    expect(view).toMatchObject({ status: 'FAILED' });
  });
});

// -----------------------------------------------------------------------------
describe('admin views', () => {
  it('opens orders, deliveries, refunds and payments, and re-checks a payment with M-Pesa', async () => {
    const o = await journeys.paidOrder();
    expect(ok(await call(admin.token, 'get', `/admin/orders/${o.order.id}`))).toMatchObject({ id: o.order.id });
    // The list is a work queue, oldest first, so filter rather than look for this one.
    const deliveries = ok(await call(admin.token, 'get', '/admin/deliveries?status=PENDING_ASSIGNMENT'));
    expect(deliveries.length).toBeGreaterThan(0);
    expect(deliveries.every((d) => d.status === 'PENDING_ASSIGNMENT')).toBe(true);
    expect(ok(await call(admin.token, 'get', `/admin/deliveries/${o.deliveryId}`))).toMatchObject({
      deliveryId: o.deliveryId,
    });
    expect(Array.isArray(ok(await call(admin.token, 'get', '/admin/finance/refunds')))).toBe(true);
    const { paymentId } = o.payment;
    expect(ok(await call(admin.token, 'post', `/admin/finance/payments/${paymentId}/reconcile`, {}))).toMatchObject({
      status: 'SUCCESSFUL',
    });
  });

  it('manages categories: the full tree, renaming and removing a subcategory', async () => {
    const tree = ok(await call(admin.token, 'get', '/admin/categories'));
    const cat = tree.find((c) => c.slug === 'groceries');
    expect(cat.subcategories.length).toBeGreaterThan(0);
    const sub = ok(
      await call(admin.token, 'post', `/admin/categories/${cat.id}/subcategories`, { name: `Spices ${uniq()}` }),
      201,
    );
    const renamed = `Spices and herbs ${uniq()}`;
    ok(await call(admin.token, 'patch', `/admin/subcategories/${sub.id}`, { name: renamed }));
    const after = ok(await call(admin.token, 'get', '/admin/categories')).find((c) => c.id === cat.id);
    expect(after.subcategories.map((x) => x.name)).toContain(renamed);
    ok(await call(admin.token, 'delete', `/admin/subcategories/${sub.id}`));
  });

  it('shows one advertisement', async () => {
    const created = await request(app)
      .post('/api/v1/admin/advertisements')
      .set(bearer(admin.token))
      .field('title', `Endpoint ad ${uniq()}`)
      .field('placement', 'IN_APP')
      .field('inAppSlot', 'HOME')
      .field('targeting', 'NATIONWIDE')
      .field('startsAt', new Date(Date.now() - 3_600_000).toISOString())
      .field('endsAt', new Date(Date.now() + 86_400_000).toISOString())
      .attach('image', png, 'ad.png');
    const ad = ok(created, 201);
    expect(ok(await call(admin.token, 'get', `/admin/advertisements/${ad.id}`))).toMatchObject({
      id: ad.id,
      status: 'DRAFT',
    });
  });

  it('counts an ad impression anonymously', async () => {
    const created = await request(app)
      .post('/api/v1/admin/advertisements')
      .set(bearer(admin.token))
      .field('title', `Live ad ${uniq()}`)
      .field('placement', 'IN_APP')
      .field('inAppSlot', 'HOME')
      .field('targeting', 'NATIONWIDE')
      .field('startsAt', new Date(Date.now() - 3_600_000).toISOString())
      .field('endsAt', new Date(Date.now() + 86_400_000).toISOString())
      .attach('image', png, 'ad.png');
    const ad = ok(created, 201);
    ok(await call(admin.token, 'post', `/admin/advertisements/${ad.id}/activate`, {}));
    const res = await request(app)
      .post(`/api/v1/advertisements/${ad.id}/events`)
      .send({ event: 'IMPRESSION', countyId: 47 });
    expect(res.status).toBe(204);
  });

  it('opens one security event and lists IP rules', async () => {
    const securityEvents = require('../src/services/securityEvent.service');
    const id = await securityEvents.record({
      type: 'SUSPICIOUS_UPLOAD',
      severity: 'MEDIUM',
      classification: 'SUSPICIOUS',
      ctx: { ip: '203.0.113.200', method: 'POST', endpoint: '/api/v1/vendors/register' },
      description: 'A PDF with embedded script was refused.',
      actionTaken: 'REJECTED',
    });
    expect(ok(await call(admin.token, 'get', `/admin/security/events/${id}`))).toMatchObject({
      id,
      type: 'SUSPICIOUS_UPLOAD',
    });
    expect(Array.isArray(ok(await call(admin.token, 'get', '/admin/security/ip-rules')))).toBe(true);
  });
});

// -----------------------------------------------------------------------------
describe('Super Admin', () => {
  it('edits an admin, re-sends their invitation, and removes an unused role', async () => {
    const invited = ok(
      await call(superAdmin.token, 'post', '/super-admin/admins', {
        fullName: 'Njeri Wambui',
        email: `njeri-${uniq()}@africart.test`,
        phone: kenyanPhone(),
        roles: ['ADMIN'],
      }),
      201,
    );
    const id = invited.id || invited.user?.id;
    expect(
      ok(await call(superAdmin.token, 'patch', `/super-admin/admins/${id}`, { fullName: 'Njeri Wambui Kariuki' })),
    ).toBeTruthy();
    ok(await call(superAdmin.token, 'post', `/super-admin/admins/${id}/resend-invite`, {}));

    const code = `TEMP_${
      uniq()
        .replace(/[^A-Za-z]/g, '')
        .toUpperCase() || 'ROLE'
    }`;
    ok(
      await call(superAdmin.token, 'post', '/super-admin/roles', {
        code,
        name: 'Temporary role',
        permissions: ['dashboard.view'],
      }),
      201,
    );
    ok(await call(superAdmin.token, 'delete', `/super-admin/roles/${code}`));
  });

  it('lists Kenya locations and edits a theme preset', async () => {
    const locations = ok(await call(superAdmin.token, 'get', '/super-admin/locations'));
    expect(JSON.stringify(locations)).toMatch(/Nairobi/);

    const overview = ok(await call(superAdmin.token, 'get', '/super-admin/themes'));
    const base = overview.presets[0];
    const name = `Savanna ${uniq()}`;
    const created = ok(
      await call(superAdmin.token, 'post', '/super-admin/themes/presets', { name, colors: base.colors }),
      201,
    );
    const preset = created.presets.find((p) => p.name === name);
    const newName = `Savanna Dusk ${uniq()}`;
    const saved = ok(
      await call(superAdmin.token, 'patch', `/super-admin/themes/presets/${preset.id}`, {
        name: newName,
        reason: 'Clearer name',
      }),
    );
    expect(saved.presets.map((p) => p.name)).toContain(newName);
  });

  it('offers analytics filter options and product search', async () => {
    const options = ok(await call(superAdmin.token, 'get', '/super-admin/analytics/options'));
    expect(options).toBeTruthy();
    const name = `Unga ya ngano ${uniq()}`;
    await createProduct(db, shops.grocer.shop.id, { name });
    const found = ok(
      await call(superAdmin.token, 'get', `/super-admin/analytics/product-search?q=${encodeURIComponent('Unga ya')}`),
    );
    expect(Array.isArray(found)).toBe(true);
  });
});
