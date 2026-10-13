'use strict';

/**
 * Phase 12: advertisements (splash and in-app), nationwide or county targeting,
 * dates, statuses, anonymous statistics, and the admin audit trail.
 */

const request = require('supertest');
const sharp = require('sharp');
const db = require('../src/config/database');
const settings = require('../src/services/settings.service');
const { createApp } = require('../src/app');
const { PLACES, uniq } = require('./helpers/fixtures');
const {
  bearer,
  adminLogin,
  vendorAccount,
  riderAccount,
  verifiedCustomer,
  registerCustomer,
} = require('./helpers/api');

const app = createApp();
afterAll(() => db.close());

const NAIROBI = 47;
const NAKURU = 32;
const HOUR = 3_600_000;
const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();

let IMAGE;
let admin;
let shop;
beforeAll(async () => {
  IMAGE = await sharp({ create: { width: 1200, height: 600, channels: 3, background: '#1B5E20' } })
    .png()
    .toBuffer();
  admin = await adminLogin(app, { role: 'ADMIN', fullName: 'Otieno Marketing' });
  shop = await vendorAccount(app, { place: PLACES.westlands, name: `Advertised Shop ${uniq()}` });
});

// Each test controls exactly which ads exist.
beforeEach(async () => {
  await db.query(`UPDATE advertisements SET status = 'ARCHIVED', archived_at = now() WHERE status <> 'ARCHIVED'`);
});

/** Creates an ad through the admin API (multipart). */
function createAd(fields = {}, { image = IMAGE, token = admin.token } = {}) {
  const body = {
    title: `Ad ${uniq()}`,
    placement: 'IN_APP',
    inAppSlot: 'HOME',
    targeting: 'NATIONWIDE',
    startsAt: iso(-HOUR),
    endsAt: iso(24 * HOUR),
    ...fields,
  };
  const req = request(app).post('/api/v1/admin/advertisements').set(bearer(token));
  for (const [k, v] of Object.entries(body)) if (v !== undefined) req.field(k, String(v));
  if (image) req.attach('image', image, 'ad.png');
  return req;
}

async function liveAd(fields) {
  const res = await createAd(fields);
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  const act = await request(app)
    .post(`/api/v1/admin/advertisements/${res.body.data.id}/activate`)
    .set(bearer(admin.token))
    .send({});
  return act.body.data;
}

const serve = (query, token) => {
  const req = request(app).get('/api/v1/advertisements').query(query);
  return token ? req.set(bearer(token)) : req;
};
const servedIds = async (query, token) => (await serve(query, token)).body.data.items.map((a) => a.id);
const auditOf = async (adId) =>
  (await db.query('SELECT * FROM audit_logs WHERE target_id = $1 ORDER BY id', [adId])).rows;
const adminCall = (method, url, body) =>
  request(app)[method](`/api/v1/admin/advertisements${url}`).set(bearer(admin.token)).send(body);

// -----------------------------------------------------------------------------
describe('creating and publishing', () => {
  it('saves a new ad as a draft, shows it only once activated, and audits both', async () => {
    const res = await createAd({ placement: 'SPLASH', inAppSlot: undefined, title: 'Mega Sale Weekend' });
    expect(res.status).toBe(201);
    const ad = res.body.data;
    expect(ad).toMatchObject({
      status: 'DRAFT',
      state: 'DRAFT',
      placement: 'SPLASH',
      inAppSlot: null,
      displaySeconds: await settings.get('ads.splash_default_seconds'),
      isDismissible: true,
      imageUrl: expect.stringMatching(/advertisements\/.+\.webp$/),
    });
    expect(await servedIds({ placement: 'SPLASH' })).toEqual([]);

    const act = await adminCall('post', `/${ad.id}/activate`, {});
    expect(act.body.data).toMatchObject({ status: 'ACTIVE', state: 'LIVE' });
    const served = (await serve({ placement: 'SPLASH' })).body.data.items;
    expect(served).toHaveLength(1);
    expect(served[0]).toMatchObject({ id: ad.id, title: 'Mega Sale Weekend', displaySeconds: 5, isDismissible: true });

    const log = await auditOf(ad.id);
    expect(log.map((l) => l.action)).toEqual(['ADVERTISEMENT_CREATED', 'ADVERTISEMENT_ACTIVATED']);
    expect(log[0]).toMatchObject({ actor_user_id: admin.id, actor_name: 'Otieno Marketing' });
  });

  it.each([
    ['an end before the start', { startsAt: iso(HOUR), endsAt: iso(-HOUR) }],
    ['county targeting without counties', { targeting: 'COUNTY' }],
    ['nationwide with counties', { countyIds: `${NAIROBI}` }],
    ['a splash longer than allowed', { placement: 'SPLASH', inAppSlot: undefined, displaySeconds: 25 }],
    ['an in-app ad without a slot', { inAppSlot: undefined }],
    ['an http (not https) link', { actionType: 'URL', actionValue: 'http://example.com' }],
    ['a script link', { actionType: 'URL', actionValue: 'javascript:alert(1)' }],
    [
      'a link to a shop that does not exist',
      { actionType: 'SHOP', actionValue: '0190f0a0-0000-7000-8000-000000000000' },
    ],
    ['an unknown county', { targeting: 'COUNTY', countyIds: '99' }],
  ])('refuses %s', async (_, fields) => {
    const res = await createAd(fields);
    expect(res.status).toBe(422);
  });

  it('requires a real image', async () => {
    expect((await createAd({}, { image: null })).body.errorCode).toBe('FILE_REQUIRED');
    const res = await createAd({}, { image: Buffer.from('<svg onload="alert(1)"></svg>') });
    expect(res.body.errorCode).toBe('UNSUPPORTED_FILE_TYPE');
  });

  it('resolves link actions for the app', async () => {
    const shopAd = await liveAd({ actionType: 'SHOP', actionValue: shop.shop.id });
    const urlAd = await liveAd({ actionType: 'URL', actionValue: 'https://africart.co.ke/offers' });
    const items = (await serve({ placement: 'IN_APP', slot: 'HOME' })).body.data.items;
    const byId = Object.fromEntries(items.map((a) => [a.id, a.action]));
    const { rows } = await db.query('SELECT slug FROM shops WHERE id = $1', [shop.shop.id]);
    expect(byId[shopAd.id]).toEqual({ type: 'SHOP', shopId: shop.shop.id, shopSlug: rows[0].slug });
    expect(byId[urlAd.id]).toEqual({ type: 'URL', url: 'https://africart.co.ke/offers' });
  });
});

// -----------------------------------------------------------------------------
describe('county targeting', () => {
  let nairobi;
  let nakuru;
  let national;
  beforeEach(async () => {
    nairobi = await liveAd({ targeting: 'COUNTY', countyIds: `${NAIROBI}`, title: 'Nairobi offer' });
    nakuru = await liveAd({ targeting: 'COUNTY', countyIds: `${NAKURU}`, title: 'Nakuru offer' });
    national = await liveAd({ title: 'Kenya-wide offer' });
  });

  const home = { placement: 'IN_APP', slot: 'HOME' };

  it("uses the device's location to find the county", async () => {
    expect(await servedIds({ ...home, lat: PLACES.nairobiCbd.lat, lng: PLACES.nairobiCbd.lng })).toEqual([
      nairobi.id,
      national.id,
    ]); // the county's own ad first
    expect(await servedIds({ ...home, lat: PLACES.nakuru.lat, lng: PLACES.nakuru.lng })).toEqual([
      nakuru.id,
      national.id,
    ]);
    expect(await servedIds({ ...home, lat: PLACES.mombasa.lat, lng: PLACES.mombasa.lng })).toEqual([national.id]);
    // Outside Kenya: nationwide ads only, no error.
    expect(await servedIds({ ...home, lat: 51.5, lng: -0.12 })).toEqual([national.id]);
  });

  it('falls back to a saved address, a chosen county, then the customer profile', async () => {
    const customer = await verifiedCustomer(app, { place: PLACES.nakuru });
    expect(await servedIds({ ...home, addressId: customer.addressId }, customer.token)).toEqual([
      nakuru.id,
      national.id,
    ]);
    expect(await servedIds({ ...home, countyId: NAIROBI })).toEqual([nairobi.id, national.id]);
    const registered = await registerCustomer(app, { countyId: NAIROBI });
    expect(await servedIds(home, registered.token)).toEqual([nairobi.id, national.id]);
    expect(await servedIds(home)).toEqual([national.id]); // anonymous, no location
    // Another customer's address is ignored.
    expect(await servedIds({ ...home, addressId: customer.addressId }, registered.token)).toEqual([
      nairobi.id,
      national.id,
    ]);
  });

  it('gives the splash to the county ad, and respects priority', async () => {
    const splashNational = await liveAd({ placement: 'SPLASH', inAppSlot: undefined, priority: 0 });
    const splashNairobi = await liveAd({
      placement: 'SPLASH',
      inAppSlot: undefined,
      targeting: 'COUNTY',
      countyIds: `${NAIROBI}`,
    });
    expect(await servedIds({ placement: 'SPLASH', countyId: NAIROBI })).toEqual([splashNairobi.id]);
    expect(await servedIds({ placement: 'SPLASH', countyId: NAKURU })).toEqual([splashNational.id]);
    await adminCall('patch', `/${splashNational.id}`).field('priority', '10');
    expect(await servedIds({ placement: 'SPLASH', countyId: NAIROBI })).toEqual([splashNational.id]);
  });

  it('serves each in-app ad only in its slot', async () => {
    const feed = await liveAd({ inAppSlot: 'FEED' });
    expect(await servedIds({ placement: 'IN_APP', slot: 'FEED' })).toEqual([feed.id]);
    expect(await servedIds(home)).not.toContain(feed.id);
  });
});

// -----------------------------------------------------------------------------
describe('dates and status', () => {
  it('shows ads only between their start and end dates', async () => {
    const later = await liveAd({ startsAt: iso(2 * HOUR), endsAt: iso(48 * HOUR) });
    const now = await liveAd({});
    expect(later.state).toBe('SCHEDULED');
    expect(await servedIds({ placement: 'IN_APP', slot: 'HOME' })).toEqual([now.id]);

    // Time passes: the ad expires and stops showing by itself.
    await db.query(
      `UPDATE advertisements SET ends_at = now() - interval '1 minute', starts_at = now() - interval '2 days' WHERE id = $1`,
      [now.id],
    );
    expect(await servedIds({ placement: 'IN_APP', slot: 'HOME' })).toEqual([]);
    const expired = (await adminCall('get', '?state=EXPIRED')).body.data;
    expect(expired.map((a) => a.id)).toContain(now.id);

    // An ended ad cannot be switched back on without new dates.
    await adminCall('post', `/${now.id}/deactivate`, {});
    expect((await adminCall('post', `/${now.id}/activate`, {})).body.errorCode).toBe('INVALID_STATE');
  });

  it('can be deactivated, reactivated and archived; archived ads are final', async () => {
    const ad = await liveAd({});
    await adminCall('post', `/${ad.id}/deactivate`, { reason: 'Client paused the campaign' });
    expect(await servedIds({ placement: 'IN_APP', slot: 'HOME' })).toEqual([]);
    await adminCall('post', `/${ad.id}/activate`, {});
    expect(await servedIds({ placement: 'IN_APP', slot: 'HOME' })).toEqual([ad.id]);
    const archived = await adminCall('post', `/${ad.id}/archive`, { reason: 'Campaign over' });
    expect(archived.body.data).toMatchObject({ status: 'ARCHIVED', archivedAt: expect.any(String) });
    expect(await servedIds({ placement: 'IN_APP', slot: 'HOME' })).toEqual([]);
    expect((await adminCall('post', `/${ad.id}/activate`, {})).body.errorCode).toBe('INVALID_STATE');
    expect((await adminCall('patch', `/${ad.id}`).field('title', 'New title')).body.errorCode).toBe('INVALID_STATE');
    const log = await auditOf(ad.id);
    expect(log.find((l) => l.action === 'ADVERTISEMENT_DEACTIVATED').reason).toBe('Client paused the campaign');
  });

  it('deletes only drafts that were never shown', async () => {
    const draft = (await createAd({})).body.data;
    expect((await adminCall('delete', `/${draft.id}`, {})).status).toBe(200);
    expect((await adminCall('get', `/${draft.id}`)).status).toBe(404);
    expect((await auditOf(draft.id)).map((l) => l.action)).toContain('ADVERTISEMENT_DELETED');

    const shown = await liveAd({});
    expect((await adminCall('delete', `/${shown.id}`, {})).body.errorCode).toBe('INVALID_STATE');
  });
});

// -----------------------------------------------------------------------------
describe('editing', () => {
  it('records exactly what changed, with the previous and new values', async () => {
    const ad = await liveAd({ title: 'Back to school' });
    const res = await adminCall('patch', `/${ad.id}`)
      .field('title', 'Back to school deals')
      .field('targeting', 'COUNTY')
      .field('countyIds', `${NAIROBI},${NAKURU}`)
      .field('reason', 'Campaign extended to Nakuru')
      .attach('image', IMAGE, 'new.png');
    expect(res.status).toBe(200);
    expect(res.body.data.counties.map((c) => c.id).sort()).toEqual([NAKURU, NAIROBI].sort());
    expect(res.body.data.imageUrl).not.toBe(ad.imageUrl);

    const update = (await auditOf(ad.id)).find((l) => l.action === 'ADVERTISEMENT_UPDATED');
    expect(update.previous_value).toEqual({
      title: 'Back to school',
      targeting: 'NATIONWIDE',
      countyIds: [],
      imageKey: expect.any(String),
    });
    expect(update.new_value).toMatchObject({
      title: 'Back to school deals',
      targeting: 'COUNTY',
      countyIds: [NAKURU, NAIROBI],
    });
    expect(update.reason).toBe('Campaign extended to Nakuru');
    expect(await servedIds({ placement: 'IN_APP', slot: 'HOME', countyId: 1 })).toEqual([]); // no longer in Mombasa
  });
});

// -----------------------------------------------------------------------------
describe('statistics', () => {
  it('counts anonymous impressions, clicks and dismissals per county', async () => {
    const ad = await liveAd({ targeting: 'COUNTY', countyIds: `${NAIROBI},${NAKURU}` });
    const send = (event, countyId) =>
      request(app).post(`/api/v1/advertisements/${ad.id}/events`).send({ event, countyId });
    for (let i = 0; i < 4; i += 1) expect((await send('IMPRESSION', NAIROBI)).status).toBe(204);
    await send('IMPRESSION', NAKURU);
    await send('CLICK', NAIROBI);
    await send('DISMISS', NAKURU);

    const stats = (await adminCall('get', `/${ad.id}/stats`)).body.data;
    expect(stats.totals).toEqual({ impressions: 5, clicks: 1, dismissals: 1, clickThroughRate: 20 });
    expect(stats.byCounty[0]).toMatchObject({ countyId: NAIROBI, impressions: 4, clicks: 1 });
    expect(stats.byDay).toHaveLength(1);

    // Events carry no user identity.
    const { rows } = await db.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'advertisement_events'`,
    );
    expect(rows.map((r) => r.column_name)).not.toContain('user_id');

    const listed = (await adminCall('get', '')).body.data.find((a) => a.id === ad.id);
    expect(listed.stats).toEqual({ impressions: 5, clicks: 1 });
  });

  it('ignores events for ads that are not showing, and bad input', async () => {
    const draft = (await createAd({})).body.data;
    const res = await request(app).post(`/api/v1/advertisements/${draft.id}/events`).send({ event: 'CLICK' });
    expect(res.status).toBe(404);
    const live = await liveAd({});
    const bad = await request(app).post(`/api/v1/advertisements/${live.id}/events`).send({ event: 'PURCHASE' });
    expect(bad.status).toBe(422);
  });

  it('limits how fast events can be sent', async () => {
    const ad = await liveAd({});
    let limited = false;
    for (let i = 0; i < 70 && !limited; i += 1) {
      const res = await request(app)
        .post(`/api/v1/advertisements/${ad.id}/events`)
        .set('x-test-rate-limit', 'on')
        .send({ event: 'IMPRESSION' });
      limited = res.status === 429;
    }
    expect(limited).toBe(true);
  });
});

// -----------------------------------------------------------------------------
describe('access', () => {
  it('never shows ads in the rider or vendor apps', async () => {
    const rider = await riderAccount(app, {});
    expect((await serve({ placement: 'SPLASH' }, rider.token)).status).toBe(403);
    expect((await serve({ placement: 'SPLASH' }, shop.token)).status).toBe(403);
  });

  it('lets only admins with ads.manage manage ads', async () => {
    const customer = await verifiedCustomer(app);
    expect((await createAd({}, { token: customer.token })).status).toBe(403);
    expect((await request(app).get('/api/v1/admin/advertisements').set(bearer(shop.token))).status).toBe(403);
  });

  it('only offers the screen slots that cannot interrupt checkout or payment', async () => {
    expect((await serve({ placement: 'IN_APP', slot: 'CHECKOUT' })).status).toBe(422);
    expect((await createAd({ inAppSlot: 'PAYMENT' })).status).toBe(422);
  });
});
