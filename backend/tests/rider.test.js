'use strict';

/**
 * Phase 6: rider registration and verification, GO ONLINE / GO OFFLINE,
 * live location (only while online), admin map and rider ranking.
 */

const request = require('supertest');
const sharp = require('sharp');
const db = require('../src/config/database');
const { createApp } = require('../src/app');
const { blindIndex } = require('../src/utils/crypto');
const { uniq, kenyanPhone, createVendorWithShop } = require('./helpers/fixtures');
const { PASSWORD, bearer, registerCustomer, adminLogin } = require('./helpers/api');

const app = createApp();
afterAll(() => db.close());

// Kisumu keeps these riders away from riders created in other test files.
const KISUMU = { lat: -0.0917, lng: 34.768 };
const NEAR_KISUMU = { lat: -0.1, lng: 34.775 }; // ~1.2 km away
const FARTHER = { lat: -0.13, lng: 34.8 }; // ~5.5 km away

let PHOTO;
beforeAll(async () => {
  PHOTO = await sharp({ create: { width: 80, height: 80, channels: 3, background: '#335577' } })
    .jpeg()
    .toBuffer();
});

const randomPlate = () =>
  `KM${String.fromCharCode(65 + Math.floor(Math.random() * 26))}${String.fromCharCode(65 + Math.floor(Math.random() * 26))}${String(100 + Math.floor(Math.random() * 900))}${String.fromCharCode(65 + Math.floor(Math.random() * 26))}`;
const nationalId = () => String(30_000_000 + Math.floor(Math.random() * 60_000_000));

async function registerRider(overrides = {}, fileOverrides = {}) {
  const fields = {
    fullName: 'Otieno Ouma',
    email: `rider-${uniq()}@example.com`,
    phone: kenyanPhone(),
    password: PASSWORD,
    nationalId: nationalId(),
    vehicleType: 'MOTORBIKE',
    plateNumber: randomPlate().toLowerCase(),
    drivingLicenceNo: `DL${uniq().toUpperCase()}`,
    vehicleMake: 'Boxer',
    vehicleColor: 'Blue',
    countyId: '42',
    lat: String(KISUMU.lat),
    lng: String(KISUMU.lng),
    acceptTerms: 'true',
    locationConsent: 'true',
    ...overrides,
  };
  const files = {
    nationalIdFront: [PHOTO, 'id-front.jpg'],
    nationalIdBack: [PHOTO, 'id-back.jpg'],
    drivingLicence: [PHOTO, 'licence.jpg'],
    profilePhoto: [PHOTO, 'me.jpg'],
    ...fileOverrides,
  };
  const req = request(app).post('/api/v1/auth/register/rider');
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) req.field(k, v);
  for (const [k, spec] of Object.entries(files)) if (spec) req.attach(k, spec[0], spec[1]);
  const res = await req;
  return { res, fields, token: res.body.data?.tokens?.accessToken, id: res.body.data?.user?.id };
}

/** A verified rider (approved by an admin). */
async function activeRider(admin, overrides) {
  const r = await registerRider(overrides);
  expect(r.res.status).toBe(201);
  await request(app).post(`/api/v1/admin/riders/${r.id}/approve`).set(bearer(admin.token)).send({});
  return r;
}

const rider = (token) => ({
  get: (url) => request(app).get(`/api/v1/riders${url}`).set(bearer(token)),
  post: (url, body) => request(app).post(`/api/v1/riders${url}`).set(bearer(token)).send(body),
});

// -----------------------------------------------------------------------------
describe('rider registration', () => {
  it('registers a motorbike rider pending verification, with a public photo and private documents', async () => {
    const admin = await adminLogin(app);
    const { res, fields } = await registerRider({ plateNumber: 'kmxy  123q' });
    expect(res.status).toBe(201);
    expect(res.body.data.user.roles).toEqual(['RIDER']);
    expect(res.body.data.rider).toMatchObject({
      status: 'PENDING_VERIFICATION',
      availability: 'OFFLINE',
      vehicle: { type: 'MOTORBIKE', plateNumber: 'KMXY 123Q', make: 'Boxer', color: 'Blue' },
      nationalIdLast4: fields.nationalId.slice(-4),
      locationSharing: { active: false, reportEverySeconds: null },
    });
    expect(res.body.data.rider.photoUrl).toMatch(/\/media\/rider-photos\/.+\.webp$/);
    expect(res.body.data.rider.documents.map((d) => d.type).sort()).toEqual([
      'DRIVING_LICENCE',
      'NATIONAL_ID_BACK',
      'NATIONAL_ID_FRONT',
    ]);

    const { rows } = await db.query(
      `SELECT (SELECT count(*) FROM wallets WHERE owner_type = 'RIDER' AND owner_id = $1) AS wallets,
              (SELECT count(*) FROM notifications WHERE user_id = $2 AND type = 'RIDER_REGISTERED') AS alerts`,
      [res.body.data.user.id, admin.id],
    );
    expect(rows[0].wallets).toBe(1);
    expect(rows[0].alerts).toBeGreaterThan(0);
  });

  it('lets cyclists register without a plate or licence, but not motorbike riders', async () => {
    const bike = await registerRider(
      { vehicleType: 'BICYCLE', plateNumber: undefined, drivingLicenceNo: undefined },
      { drivingLicence: null },
    );
    expect(bike.res.status).toBe(201);

    const moto = await registerRider({ plateNumber: undefined });
    expect(moto.res.status).toBe(422);
    expect(moto.res.body.details.map((d) => d.field)).toContain('plateNumber');
  });

  it('requires a profile photo, the driving licence for motor vehicles, and location consent', async () => {
    expect((await registerRider({}, { profilePhoto: null })).res.body.errorCode).toBe('FILE_REQUIRED');
    expect((await registerRider({}, { drivingLicence: null })).res.body.errorCode).toBe('FILE_REQUIRED');
    const noConsent = await registerRider({ locationConsent: 'false' });
    expect(noConsent.res.status).toBe(422);
    expect(noConsent.res.body.details.map((d) => d.field)).toContain('locationConsent');
  });

  it('refuses a plate already registered (in any format)', async () => {
    const plate = randomPlate();
    expect((await registerRider({ plateNumber: plate })).res.status).toBe(201);
    const dup = await registerRider({ plateNumber: `${plate.slice(0, 4).toLowerCase()} ${plate.slice(4)}` });
    expect(dup.res.status).toBe(409);
    expect(dup.res.body.errorCode).toBe('PLATE_TAKEN');
  });

  it('refuses a National ID already used by a vendor (one person cannot be both)', async () => {
    const id = nationalId();
    const { shop } = await createVendorWithShop(db);
    await db.query('UPDATE vendors SET national_id_hash = $2 WHERE user_id = $1', [
      shop.vendor_id,
      blindIndex('national_id', id),
    ]);
    const res = (await registerRider({ nationalId: id })).res;
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe('NATIONAL_ID_TAKEN');
  });

  it('refuses registration from outside Kenya', async () => {
    const res = (await registerRider({ lat: '-6.8', lng: '39.28' })).res; // Dar es Salaam
    expect(res.body.errorCode).toBe('OUTSIDE_SERVICE_AREA');
  });
});

// -----------------------------------------------------------------------------
describe('GO ONLINE / GO OFFLINE and live location', () => {
  let admin;
  beforeAll(async () => {
    admin = await adminLogin(app);
  });

  it('keeps unverified riders offline and refuses their location', async () => {
    const { token } = await registerRider();
    const online = await rider(token).post('/me/online', KISUMU);
    expect(online.status).toBe(403);
    expect(online.body.errorCode).toBe('RIDER_NOT_ACTIVE');

    const loc = await rider(token).post('/me/location', {
      points: [{ ...KISUMU, recordedAt: new Date().toISOString() }],
    });
    expect(loc.status).toBe(409);
    expect(loc.body.errorCode).toBe('RIDER_OFFLINE');
  });

  it('goes online after verification and reports every 60 s while idle', async () => {
    const { token, id } = await activeRider(admin);
    const res = await rider(token).post('/me/online', KISUMU);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      availability: 'ONLINE',
      locationSharing: { active: true, reportEverySeconds: 60 },
    });
    const { rows } = await db.query('SELECT 1 FROM rider_locations WHERE rider_id = $1', [id]);
    expect(rows).toHaveLength(1);
  });

  it('accepts sensible points, drops glitches, and never moves the rider backwards in time', async () => {
    const { token, id } = await activeRider(admin);
    await rider(token).post('/me/online', KISUMU);
    const now = Date.now();
    const res = await rider(token).post('/me/location', {
      points: [
        { ...NEAR_KISUMU, recordedAt: new Date(now).toISOString(), speed: 8.5, heading: 90, accuracy: 12 },
        { ...KISUMU, recordedAt: new Date(now + 10 * 60_000).toISOString() }, // future timestamp
        { lat: 51.5, lng: -0.12, recordedAt: new Date(now).toISOString() }, // outside Kenya
      ],
    });
    expect(res.body.data).toMatchObject({ accepted: 1, rejected: 2, reportEverySeconds: 60 });

    // An older point arriving late must not replace the newer position.
    // (Also: going online stamps its position slightly in the past, so the phone's real points
    // always win even if the phone clock is a little behind the server's.)
    await rider(token).post('/me/location', {
      points: [{ ...FARTHER, recordedAt: new Date(now - 60_000).toISOString() }],
    });
    const { rows } = await db.query(
      'SELECT ST_Y(location::geometry) AS lat, speed_mps FROM rider_locations WHERE rider_id = $1',
      [id],
    );
    expect(rows[0].lat).toBeCloseTo(NEAR_KISUMU.lat, 5);
    expect(rows[0].speed_mps).toBeCloseTo(8.5, 1);
  });

  it('validates location payloads', async () => {
    const { token } = await activeRider(admin);
    await rider(token).post('/me/online', KISUMU);
    const tooMany = Array.from({ length: 21 }, () => ({ ...KISUMU, recordedAt: new Date().toISOString() }));
    expect((await rider(token).post('/me/location', { points: tooMany })).status).toBe(422);
    expect((await rider(token).post('/me/location', { points: [{ ...KISUMU, recordedAt: 'yesterday' }] })).status).toBe(
      422,
    );
  });

  it('deletes the stored position when going offline (no tracking while offline)', async () => {
    const { token, id } = await activeRider(admin);
    await rider(token).post('/me/online', KISUMU);
    const res = await rider(token).post('/me/offline');
    expect(res.body.data).toMatchObject({ availability: 'OFFLINE', locationSharing: { active: false } });
    const { rows } = await db.query('SELECT 1 FROM rider_locations WHERE rider_id = $1', [id]);
    expect(rows).toHaveLength(0);
  });

  it('cannot go offline or be suspended in the middle of a delivery, and reports every 15 s then', async () => {
    const { token, id } = await activeRider(admin);
    await rider(token).post('/me/online', KISUMU);
    await db.query(`UPDATE riders SET availability = 'ON_DELIVERY' WHERE user_id = $1`, [id]);

    expect((await rider(token).get('/me')).body.data.locationSharing.reportEverySeconds).toBe(15);
    expect((await rider(token).post('/me/offline')).body.errorCode).toBe('RIDER_ON_DELIVERY');
    const suspend = await request(app)
      .post(`/api/v1/admin/riders/${id}/suspend`)
      .set(bearer(admin.token))
      .send({ reason: 'Customer complaint' });
    expect(suspend.body.errorCode).toBe('RIDER_ON_DELIVERY');
  });

  it('keeps rider endpoints for rider-app tokens only', async () => {
    const customer = await registerCustomer(app);
    expect((await rider(customer.token).get('/me')).status).toBe(403);
  });
});

// -----------------------------------------------------------------------------
describe('admin: verification, suspension, map and rider search', () => {
  let admin;
  beforeAll(async () => {
    admin = await adminLogin(app, { fullName: 'Wafula Ops' });
  });
  const asAdmin = (method, url) => request(app)[method](`/api/v1/admin${url}`).set(bearer(admin.token));

  it('reviews an application: audited ID view, document file, rejection and resubmission', async () => {
    const { id, token, fields } = await registerRider();

    const list = await asAdmin('get', '/riders').query({ status: 'PENDING_VERIFICATION', q: fields.email });
    expect(list.body.data).toEqual([expect.objectContaining({ id, status: 'PENDING_VERIFICATION' })]);

    const detail = await asAdmin('get', `/riders/${id}`);
    expect(detail.body.data.nationalId).toBe(fields.nationalId);
    const file = await asAdmin('get', `/riders/${id}/documents/${detail.body.data.documents[0].id}/file`);
    expect(file.headers['content-type']).toBe('image/webp');

    const { rows } = await db.query(
      `SELECT action, actor_name FROM audit_logs WHERE target_id IN ($1, $2) ORDER BY id`,
      [id, detail.body.data.documents[0].id],
    );
    expect(rows).toEqual([
      { action: 'RIDER_ID_VIEWED', actor_name: 'Wafula Ops' },
      { action: 'RIDER_DOCUMENT_VIEWED', actor_name: 'Wafula Ops' },
    ]);

    await asAdmin('post', `/riders/${id}/reject`).send({ reason: 'Driving licence has expired' });
    expect((await rider(token).get('/me')).body.data).toMatchObject({
      status: 'INACTIVE',
      rejectionReason: 'Driving licence has expired',
    });

    const resubmit = await request(app)
      .post('/api/v1/riders/me/documents')
      .set(bearer(token))
      .attach('drivingLicence', PHOTO, 'new-licence.jpg');
    expect(resubmit.body.data.status).toBe('PENDING_VERIFICATION');
  });

  it('suspends an online rider (forced offline, position deleted) and reactivates', async () => {
    const { id, token } = await activeRider(admin);
    await rider(token).post('/me/online', KISUMU);

    const s = await asAdmin('post', `/riders/${id}/suspend`).send({ reason: 'Repeated late deliveries' });
    expect(s.status).toBe(200);
    expect((await rider(token).get('/me')).body.data).toMatchObject({ status: 'SUSPENDED', availability: 'OFFLINE' });
    expect((await db.query('SELECT 1 FROM rider_locations WHERE rider_id = $1', [id])).rows).toHaveLength(0);
    expect((await rider(token).post('/me/online', KISUMU)).body.errorCode).toBe('RIDER_NOT_ACTIVE');

    await asAdmin('post', `/riders/${id}/reactivate`).send({ reason: 'Warning given' });
    expect((await rider(token).post('/me/online', KISUMU)).status).toBe(200);

    const { rows } = await db.query(
      `SELECT action FROM audit_logs WHERE target_id = $1 AND action IN ('RIDER_SUSPENDED', 'RIDER_REACTIVATED') ORDER BY id`,
      [id],
    );
    expect(rows.map((r) => r.action)).toEqual(['RIDER_SUSPENDED', 'RIDER_REACTIVATED']);
  });

  it('ranks available riders by distance and rating, excluding stale, offline and busy riders', async () => {
    const near = await activeRider(admin);
    const far = await activeRider(admin);
    const stale = await activeRider(admin);
    const busy = await activeRider(admin);
    await rider(near.token).post('/me/online', NEAR_KISUMU);
    await rider(far.token).post('/me/online', FARTHER);
    await rider(stale.token).post('/me/online', NEAR_KISUMU);
    await rider(busy.token).post('/me/online', NEAR_KISUMU);
    await db.query(`UPDATE rider_locations SET recorded_at = now() - interval '20 minutes' WHERE rider_id = $1`, [
      stale.id,
    ]);
    await db.query(`UPDATE riders SET availability = 'ON_DELIVERY' WHERE user_id = $1`, [busy.id]);

    const res = await asAdmin('get', '/riders/nearest').query({ ...KISUMU, radiusKm: 10 });
    const ids = res.body.data.map((r) => r.id);
    expect(ids.indexOf(near.id)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(near.id)).toBeLessThan(ids.indexOf(far.id));
    expect(ids).not.toContain(stale.id);
    expect(ids).not.toContain(busy.id);
    expect(res.body.data.find((r) => r.id === near.id).distanceKm).toBeCloseTo(1.2, 0);

    // Distance dominates (60% weight): inside a 10 km search, a 4 km detour outweighs a better rating...
    await db.query('UPDATE riders SET rating_avg = 1.5, rating_count = 80 WHERE user_id = $1', [near.id]);
    await db.query('UPDATE riders SET rating_avg = 4.9, rating_count = 200 WHERE user_id = $1', [far.id]);
    const tight = (await asAdmin('get', '/riders/nearest').query({ ...KISUMU, radiusKm: 10 })).body.data.map(
      (r) => r.id,
    );
    expect(tight.indexOf(near.id)).toBeLessThan(tight.indexOf(far.id));
    // ...but across a 30 km search the same 4 km matters less, and the well-rated rider wins.
    const wide = (await asAdmin('get', '/riders/nearest').query({ ...KISUMU, radiusKm: 30 })).body.data.map(
      (r) => r.id,
    );
    expect(wide.indexOf(far.id)).toBeLessThan(wide.indexOf(near.id));

    const map = await asAdmin('get', '/riders/map').query({ countyId: 42 });
    const staleOnMap = map.body.data.find((r) => r.id === stale.id);
    expect(staleOnMap.stale).toBe(true);
    expect(map.body.data.find((r) => r.id === busy.id).availability).toBe('ON_DELIVERY');
  });

  it('never shows offline riders on the live map', async () => {
    const r = await activeRider(admin);
    await rider(r.token).post('/me/online', KISUMU);
    await rider(r.token).post('/me/offline');
    const map = await asAdmin('get', '/riders/map');
    expect(map.body.data.map((x) => x.id)).not.toContain(r.id);
  });
});
