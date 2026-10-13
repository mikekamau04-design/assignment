'use strict';

/**
 * Phase 4: customer addresses, Kenya-only location checks, the 50 km shopping
 * radius, shop ranking and availability, and account rights (export, deletion).
 */

const request = require('supertest');
const db = require('../src/config/database');
const settings = require('../src/services/settings.service');
const discovery = require('../src/services/discovery.service');
const { importBoundaries } = require('../src/services/location.service');
const { createApp } = require('../src/app');
const users = require('../src/models/user.model');
const { hashPassword } = require('../src/utils/password');
const { PLACES, uniq, kenyanPhone, createVendorWithShop } = require('./helpers/fixtures');
const { PASSWORD, bearer, registerCustomer } = require('./helpers/api');

const app = createApp();
afterAll(() => db.close());

const ADDRESS = {
  label: 'Home',
  lat: PLACES.nairobiCbd.lat,
  lng: PLACES.nairobiCbd.lng,
  addressLine: 'Kenyatta Avenue, ICEA Building, 4th floor',
  landmark: 'Opposite the GPO',
};

async function addAddress(token, overrides = {}) {
  return request(app)
    .post('/api/v1/customers/me/addresses')
    .set(bearer(token))
    .send({ ...ADDRESS, ...overrides });
}

async function setRadiusKm(km) {
  await db.query(`UPDATE settings SET value = $1 WHERE key = 'shopping.max_radius_km'`, [JSON.stringify(km)]);
  settings.clearCache();
}

// -----------------------------------------------------------------------------
describe('Kenya-only location resolution', () => {
  const resolve = (lat, lng) => request(app).post('/api/v1/locations/resolve').send({ lat, lng });

  it('places Nairobi CBD in Nairobi County (approximate until boundaries are imported)', async () => {
    const res = await resolve(PLACES.nairobiCbd.lat, PLACES.nairobiCbd.lng);
    expect(res.body.data).toMatchObject({
      inServiceArea: true,
      approximate: true,
      county: { id: 47, name: 'Nairobi' },
    });
  });

  it('places Mombasa and Kisumu in the right counties', async () => {
    expect((await resolve(-4.05, 39.67)).body.data.county.name).toBe('Mombasa');
    expect((await resolve(-0.1, 34.76)).body.data.county.name).toBe('Kisumu');
  });

  it('rejects points outside Kenya (Kampala, London)', async () => {
    expect((await resolve(0.3476, 32.5825)).body.data.inServiceArea).toBe(false);
    expect((await resolve(51.5072, -0.1276)).body.data.inServiceArea).toBe(false);
  });

  it('uses exact county boundaries once they are imported', async () => {
    // Synthetic 0.2-degree squares around each county HQ stand in for the real polygons.
    const { rows } = await db.query(
      'SELECT name, ST_X(hq_location::geometry) AS lng, ST_Y(hq_location::geometry) AS lat FROM counties',
    );
    const square = ({ lng, lat }) => ({
      type: 'Polygon',
      coordinates: [
        [
          [lng - 0.1, lat - 0.1],
          [lng + 0.1, lat - 0.1],
          [lng + 0.1, lat + 0.1],
          [lng - 0.1, lat + 0.1],
          [lng - 0.1, lat - 0.1],
        ],
      ],
    });
    const features = rows.map((r) => ({ properties: { COUNTY: r.name.toUpperCase() }, geometry: square(r) }));
    features.push({ properties: { COUNTY: 'Atlantis' }, geometry: square({ lng: 0, lat: 0 }) });

    try {
      const result = await importBoundaries(features, { level: 'county', nameProperty: 'COUNTY' });
      expect(result).toEqual({ updated: 47, unmatched: ['Atlantis'] });

      const inside = await resolve(PLACES.nairobiCbd.lat, PLACES.nairobiCbd.lng);
      expect(inside.body.data).toMatchObject({ inServiceArea: true, approximate: false, county: { name: 'Nairobi' } });

      // Inside Kenya's bounding box but in none of the (synthetic) county polygons.
      const gap = await resolve(1.0, 39.0);
      expect(gap.body.data).toMatchObject({ inServiceArea: false, approximate: false });
    } finally {
      await db.query('UPDATE counties SET boundary = NULL');
    }
  });

  it('validates coordinates', async () => {
    const res = await resolve(95, 36.8);
    expect(res.status).toBe(422);
  });
});

// -----------------------------------------------------------------------------
describe('saved delivery addresses', () => {
  it('saves the first address as the default and derives its county', async () => {
    const { token } = await registerCustomer(app);
    const res = await addAddress(token);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      label: 'Home',
      isDefault: true,
      county: { id: 47, name: 'Nairobi' },
      landmark: 'Opposite the GPO',
    });
    expect(res.body.data.location.lat).toBeCloseTo(PLACES.nairobiCbd.lat, 5);
  });

  it('switches the default and keeps exactly one', async () => {
    const { token, user } = await registerCustomer(app);
    const home = (await addAddress(token)).body.data;
    const work = (
      await addAddress(token, { label: 'Work', lat: PLACES.westlands.lat, lng: PLACES.westlands.lng, isDefault: true })
    ).body.data;

    const list = (await request(app).get('/api/v1/customers/me/addresses').set(bearer(token))).body.data;
    expect(list.map((a) => [a.label, a.isDefault])).toEqual([
      ['Work', true],
      ['Home', false],
    ]);
    const { rows } = await db.query('SELECT default_address_id FROM customers WHERE user_id = $1', [user.id]);
    expect(rows[0].default_address_id).toBe(work.id);

    // Deleting the default promotes the remaining address.
    await request(app).delete(`/api/v1/customers/me/addresses/${work.id}`).set(bearer(token));
    const after = (await request(app).get('/api/v1/customers/me/addresses').set(bearer(token))).body.data;
    expect(after).toEqual([expect.objectContaining({ id: home.id, isDefault: true })]);
  });

  it('refuses addresses outside Kenya and sub-counties from another county', async () => {
    const { token } = await registerCustomer(app);
    const abroad = await addAddress(token, { lat: 0.3476, lng: 32.5825 });
    expect(abroad.status).toBe(422);
    expect(abroad.body.errorCode).toBe('OUTSIDE_SERVICE_AREA');

    const { rows } = await db.query("SELECT id FROM sub_counties WHERE name = 'Nyali'");
    const mismatch = await addAddress(token, { countyId: 47, subCountyId: rows[0].id });
    expect(mismatch.body.errorCode).toBe('INVALID_LOCATION');
  });

  it('moves an address pin and re-derives the county', async () => {
    const { token } = await registerCustomer(app);
    const a = (await addAddress(token)).body.data;
    const moved = await request(app)
      .patch(`/api/v1/customers/me/addresses/${a.id}`)
      .set(bearer(token))
      .send({ lat: PLACES.mombasa.lat, lng: PLACES.mombasa.lng, addressLine: 'Moi Avenue, Mombasa' });
    expect(moved.status).toBe(200);
    expect(moved.body.data.county.name).toBe('Mombasa');

    const onlyLat = await request(app)
      .patch(`/api/v1/customers/me/addresses/${a.id}`)
      .set(bearer(token))
      .send({ lat: -1 });
    expect(onlyLat.status).toBe(422);
  });

  it("never exposes another customer's address", async () => {
    const alice = await registerCustomer(app);
    const bob = await registerCustomer(app);
    const a = (await addAddress(alice.token)).body.data;

    for (const [method, send] of [['get'], ['patch', { label: 'Mine now' }], ['delete']]) {
      const res = await request(app)
        [method](`/api/v1/customers/me/addresses/${a.id}`)
        .set(bearer(bob.token))
        .send(send);
      expect(res.status).toBe(404);
    }
  });

  it('limits how many addresses a customer can save', async () => {
    const { token, user } = await registerCustomer(app);
    for (let i = 0; i < 20; i += 1) {
      await db.query(
        `INSERT INTO addresses (customer_id, label, location, county_id, address_line)
         VALUES ($1, 'Extra', ST_SetSRID(ST_MakePoint(36.82, -1.28), 4326)::geography, 47, 'Somewhere in Nairobi')`,
        [user.id],
      );
    }
    const res = await addAddress(token);
    expect(res.status).toBe(422);
    expect(res.body.errorCode).toBe('ADDRESS_LIMIT_REACHED');
  });
});

// -----------------------------------------------------------------------------
describe('shops near the customer (50 km radius, ranking)', () => {
  let customer;
  let addressId;
  let shops;
  const tag = uniq();

  beforeAll(async () => {
    customer = await registerCustomer(app);
    addressId = (await addAddress(customer.token)).body.data.id;
    shops = {
      westlands: (await createVendorWithShop(db, { name: `Westlands Grocer ${tag}`, place: PLACES.westlands })).shop,
      thika: (await createVendorWithShop(db, { name: `Thika Market ${tag}`, place: PLACES.thika })).shop,
      nakuru: (await createVendorWithShop(db, { name: `Nakuru Fresh ${tag}`, place: PLACES.nakuru })).shop,
      closed: (await createVendorWithShop(db, { name: `Closed Kiosk ${tag}`, place: PLACES.westlands, isOpen: false }))
        .shop,
      pending: (await createVendorWithShop(db, { name: `Pending Shop ${tag}`, place: PLACES.westlands })).shop,
    };
    await db.query(`UPDATE vendors SET account_status = 'PENDING_APPROVAL' WHERE user_id = $1`, [
      shops.pending.vendor_id,
    ]);
  });

  async function nearby(query) {
    return request(app)
      .get('/api/v1/vendors/nearby')
      .set(bearer(customer.token))
      .query({ addressId, limit: 50, ...query });
  }
  const ids = (res) => res.body.data.map((s) => s.id);

  it('includes shops within 50 km and excludes shops beyond it and unapproved vendors', async () => {
    const res = await nearby({ q: tag });
    expect(res.status).toBe(200);
    expect(ids(res)).toEqual(expect.arrayContaining([shops.westlands.id, shops.thika.id, shops.closed.id]));
    expect(ids(res)).not.toContain(shops.nakuru.id);
    expect(ids(res)).not.toContain(shops.pending.id);
    expect(res.body.meta).toMatchObject({ radiusKm: 50, page: 1 });

    const thika = res.body.data.find((s) => s.id === shops.thika.id);
    expect(thika.distanceKm).toBeGreaterThan(30);
    expect(thika.distanceKm).toBeLessThan(50);
  });

  it('follows the radius setting (the Super Admin can change it; nothing is hard-coded)', async () => {
    try {
      await setRadiusKm(30);
      const res = await nearby({ q: tag });
      expect(ids(res)).not.toContain(shops.thika.id);
      expect(res.body.meta.radiusKm).toBe(30);
    } finally {
      await setRadiusKm(50);
    }
  });

  it('ranks an open shop above an otherwise identical closed one, and can filter to open shops', async () => {
    const res = await nearby({ q: tag });
    const order = ids(res);
    expect(order.indexOf(shops.westlands.id)).toBeLessThan(order.indexOf(shops.closed.id));
    expect(res.body.data.find((s) => s.id === shops.closed.id).openNow).toBe(false);

    const openOnly = await nearby({ q: tag, openNow: 'true' });
    expect(ids(openOnly)).not.toContain(shops.closed.id);
  });

  it('prefers an established high rating over a single perfect review', async () => {
    const t2 = uniq();
    const established = (await createVendorWithShop(db, { name: `Established ${t2}`, place: PLACES.westlands })).shop;
    const newcomer = (await createVendorWithShop(db, { name: `Newcomer ${t2}`, place: PLACES.westlands })).shop;
    await db.query('UPDATE shops SET rating_avg = 4.8, rating_count = 120 WHERE id = $1', [established.id]);
    await db.query('UPDATE shops SET rating_avg = 5.0, rating_count = 1 WHERE id = $1', [newcomer.id]);

    const res = await nearby({ q: t2 });
    expect(ids(res)).toEqual([established.id, newcomer.id]);
  });

  it('searches by name and filters by category', async () => {
    const res = await nearby({ q: `Thika Market ${tag}` });
    expect(ids(res)[0]).toBe(shops.thika.id);

    const { rows } = await db.query("SELECT id FROM categories WHERE slug = 'electronics'");
    const none = await nearby({ q: tag, categoryId: rows[0].id });
    expect(ids(none)).toEqual([]);
  });

  it('treats search text literally (no SQL wildcards)', async () => {
    const res = await nearby({ q: '%%' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
  });

  it('can search from the phone GPS position, which must be in Kenya', async () => {
    const res = await request(app)
      .get('/api/v1/vendors/nearby')
      .set(bearer(customer.token))
      .query({ lat: PLACES.westlands.lat, lng: PLACES.westlands.lng, q: tag });
    expect(ids(res)).toContain(shops.westlands.id);

    const abroad = await request(app)
      .get('/api/v1/vendors/nearby')
      .set(bearer(customer.token))
      .query({ lat: 0.3476, lng: 32.5825 });
    expect(abroad.body.errorCode).toBe('OUTSIDE_SERVICE_AREA');
  });

  it('shows a shop page with theme and hours, but refuses shops outside the radius', async () => {
    const page = await request(app)
      .get(`/api/v1/vendors/${shops.westlands.slug}`)
      .set(bearer(customer.token))
      .query({ addressId });
    expect(page.status).toBe(200);
    expect(page.body.data).toMatchObject({ status: 'OPEN', acceptingOrders: true });
    expect(page.body.data.theme).toMatchObject({ primaryColor: '#0F7B5F', isPlatformDefault: true });

    const far = await request(app)
      .get(`/api/v1/vendors/${shops.nakuru.slug}`)
      .set(bearer(customer.token))
      .query({ addressId });
    expect(far.status).toBe(422);
    expect(far.body.errorCode).toBe('VENDOR_OUTSIDE_RADIUS');
  });

  it("will not measure the radius from another customer's address", async () => {
    const other = await registerCustomer(app);
    const res = await request(app).get('/api/v1/vendors/nearby').set(bearer(other.token)).query({ addressId });
    expect(res.status).toBe(404);
  });

  it('gives checkout a list of shops it must refuse', async () => {
    const problems = await discovery.checkShopsForOrdering(db, [shops.westlands.id, shops.nakuru.id, shops.closed.id], {
      lat: PLACES.nairobiCbd.lat,
      lng: PLACES.nairobiCbd.lng,
    });
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ shopId: shops.nakuru.id, reason: 'OUTSIDE_RADIUS' }),
        expect.objectContaining({ shopId: shops.closed.id, reason: 'NOT_ACCEPTING_ORDERS' }),
      ]),
    );
    expect(problems).toHaveLength(2);
  });
});

// -----------------------------------------------------------------------------
describe('operating hours (Nairobi time)', () => {
  let shop;
  const isOpenAt = async (iso) =>
    (await db.query('SELECT shop_is_accepting_orders($1, $2::timestamptz) AS open', [shop.id, iso])).rows[0].open;

  beforeAll(async () => {
    shop = (await createVendorWithShop(db)).shop;
    // Monday (1) 18:00 until 02:00 Tuesday; closed all Sunday (0).
    await db.query(
      `INSERT INTO shop_operating_hours (shop_id, day_of_week, opens_at, closes_at, is_closed)
       VALUES ($1, 1, '18:00', '02:00', false), ($1, 0, '08:00', '17:00', true)`,
      [shop.id],
    );
  });

  it('handles hours that run past midnight', async () => {
    expect(await isOpenAt('2026-09-28T17:59:00+03:00')).toBe(false); // Monday, before opening
    expect(await isOpenAt('2026-09-28T23:00:00+03:00')).toBe(true); // Monday night
    expect(await isOpenAt('2026-09-29T01:30:00+03:00')).toBe(true); // Tuesday, still Monday's shift
    expect(await isOpenAt('2026-09-29T02:00:00+03:00')).toBe(false); // closing time
  });

  it('uses Nairobi time even when the server clock is UTC', async () => {
    expect(await isOpenAt('2026-09-28T20:00:00Z')).toBe(true); // = 23:00 in Nairobi
    expect(await isOpenAt('2026-09-28T14:00:00Z')).toBe(false); // = 17:00 in Nairobi
  });

  it('respects closed days, the open/closed toggle and vendor suspension', async () => {
    expect(await isOpenAt('2026-09-27T12:00:00+03:00')).toBe(false); // Sunday: is_closed
    await db.query('UPDATE shops SET is_open = false WHERE id = $1', [shop.id]);
    expect(await isOpenAt('2026-09-28T23:00:00+03:00')).toBe(false);
    await db.query('UPDATE shops SET is_open = true WHERE id = $1', [shop.id]);
    await db.query(`UPDATE vendors SET account_status = 'SUSPENDED' WHERE user_id = $1`, [shop.vendor_id]);
    expect(await isOpenAt('2026-09-28T23:00:00+03:00')).toBe(false);
  });
});

// -----------------------------------------------------------------------------
describe('own account (profile, devices, Data Protection Act rights)', () => {
  it('reads and updates the profile and home county', async () => {
    const { token } = await registerCustomer(app);
    const upd = await request(app)
      .patch('/api/v1/users/me')
      .set(bearer(token))
      .send({ fullName: 'Juma Mwangi', countyId: 1 });
    expect(upd.status).toBe(200);
    expect(upd.body.data).toMatchObject({ fullName: 'Juma Mwangi', customer: { county: { id: 1, name: 'Mombasa' } } });

    const bad = await request(app).patch('/api/v1/users/me').set(bearer(token)).send({ email: 'new@example.com' });
    expect(bad.status).toBe(422); // email changes need their own verified flow
  });

  it('registers a push device and moves it if the phone changes hands', async () => {
    const a = await registerCustomer(app);
    const b = await registerCustomer(app);
    const token = `fcm-${uniq()}-${'x'.repeat(40)}`;
    await request(app).post('/api/v1/users/me/device-tokens').set(bearer(a.token)).send({ token, platform: 'ANDROID' });
    await request(app).post('/api/v1/users/me/device-tokens').set(bearer(b.token)).send({ token, platform: 'ANDROID' });
    const { rows } = await db.query('SELECT user_id FROM device_tokens WHERE fcm_token = $1', [token]);
    expect(rows).toEqual([{ user_id: b.user.id }]);
  });

  it("exports the customer's data", async () => {
    const { token, email } = await registerCustomer(app);
    await addAddress(token);
    const res = await request(app).get('/api/v1/users/me/export').set(bearer(token));
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.body.data.profile.email).toBe(email);
    expect(res.body.data.addresses).toHaveLength(1);
    expect(res.body.data.consents.map((c) => c.type)).toEqual(expect.arrayContaining(['TERMS', 'PRIVACY']));
  });

  it('deletes (anonymises) the account after password confirmation', async () => {
    const { token, email, user } = await registerCustomer(app);
    await addAddress(token);

    const noConfirm = await request(app)
      .delete('/api/v1/users/me')
      .set(bearer(token))
      .send({ password: PASSWORD, confirm: 'yes' });
    expect(noConfirm.status).toBe(422);
    const wrongPw = await request(app)
      .delete('/api/v1/users/me')
      .set(bearer(token))
      .send({ password: 'Wrong12345', confirm: 'DELETE' });
    expect(wrongPw.body.errorCode).toBe('INVALID_CREDENTIALS');

    const ok = await request(app)
      .delete('/api/v1/users/me')
      .set(bearer(token))
      .send({ password: PASSWORD, confirm: 'DELETE' });
    expect(ok.status).toBe(200);

    expect((await request(app).get('/api/v1/auth/me').set(bearer(token))).status).toBe(401);
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, app: 'CUSTOMER' });
    expect(login.body.errorCode).toBe('INVALID_CREDENTIALS');

    const { rows } = await db.query(
      `SELECT u.full_name, u.email, (SELECT count(*) FROM addresses WHERE customer_id = u.id) AS addresses
         FROM users u WHERE u.id = $1`,
      [user.id],
    );
    expect(rows[0]).toMatchObject({ full_name: 'Deleted user', addresses: 0 });
    expect(rows[0].email).not.toBe(email);

    // The email is free for a new account.
    await expect(registerCustomer(app, { email })).resolves.toBeDefined();
  });
});

// -----------------------------------------------------------------------------
describe('access rules', () => {
  it('keeps customer endpoints for customer-app tokens only', async () => {
    const email = `admin-${uniq()}@africart.test`;
    const admin = await users.create(db, {
      fullName: 'Ops Admin',
      email,
      phone: kenyanPhone(),
      passwordHash: await hashPassword(PASSWORD),
      emailVerified: true,
    });
    await users.addRole(db, admin.id, 'ADMIN');
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, app: 'ADMIN' });
    const res = await request(app)
      .get('/api/v1/customers/me/addresses')
      .set(bearer(login.body.data.tokens.accessToken));
    expect(res.status).toBe(403);
  });

  it('publishes only the settings marked public', async () => {
    const res = await request(app).get('/api/v1/settings/public');
    expect(res.body.data['shopping.max_radius_km']).toBe(50);
    expect(res.body.data['commission.vendor_default_bps']).toBeUndefined();
  });
});
