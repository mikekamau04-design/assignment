'use strict';

/**
 * Advertisements targeted at sub-counties (e.g. only Westlands): who sees them,
 * which ad wins (the most local), validation, statistics and the admin list.
 */

const request = require('supertest');
const sharp = require('sharp');
const db = require('../src/config/database');
const { createApp } = require('../src/app');
const { uniq } = require('./helpers/fixtures');
const { bearer, adminLogin, verifiedCustomer } = require('./helpers/api');

const app = createApp();
afterAll(() => db.close());

const NAIROBI = 47;
const NAKURU = 32;
const HOUR = 3_600_000;
const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();

let IMAGE;
let admin;
let westlands;
let langata;
let njoro;
beforeAll(async () => {
  IMAGE = await sharp({ create: { width: 1200, height: 600, channels: 3, background: '#0D47A1' } })
    .png()
    .toBuffer();
  admin = await adminLogin(app, { role: 'ADMIN', fullName: 'Wanjiru Ads' });
  const sc = async (county, name) =>
    (await db.query('SELECT id FROM sub_counties WHERE county_id = $1 AND name = $2', [county, name])).rows[0].id;
  westlands = await sc(NAIROBI, 'Westlands');
  langata = await sc(NAIROBI, "Lang'ata");
  njoro = await sc(NAKURU, 'Njoro');
});

beforeEach(async () => {
  await db.query(`UPDATE advertisements SET status = 'ARCHIVED', archived_at = now() WHERE status <> 'ARCHIVED'`);
});

function createAd(fields = {}) {
  const body = {
    title: `Ad ${uniq()}`,
    placement: 'IN_APP',
    inAppSlot: 'HOME',
    targeting: 'NATIONWIDE',
    startsAt: iso(-HOUR),
    endsAt: iso(24 * HOUR),
    ...fields,
  };
  const req = request(app).post('/api/v1/admin/advertisements').set(bearer(admin.token));
  for (const [k, v] of Object.entries(body)) if (v !== undefined) req.field(k, String(v));
  return req.attach('image', IMAGE, 'ad.png');
}

async function liveAd(fields) {
  const res = await createAd(fields);
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  await request(app)
    .post(`/api/v1/admin/advertisements/${res.body.data.id}/activate`)
    .set(bearer(admin.token))
    .send({});
  return res.body.data;
}

const servedIds = async (query, token) => {
  const req = request(app)
    .get('/api/v1/advertisements')
    .query({ placement: 'IN_APP', slot: 'HOME', ...query });
  return (await (token ? req.set(bearer(token)) : req)).body.data.items.map((a) => a.id);
};

it('shows a sub-county ad only there, most local first', async () => {
  const local = await liveAd({ targeting: 'SUB_COUNTY', subCountyIds: `${westlands}`, title: 'Westlands only' });
  const county = await liveAd({ targeting: 'COUNTY', countyIds: `${NAIROBI}`, title: 'All of Nairobi' });
  const national = await liveAd({ title: 'Everyone' });

  expect(local.targeting).toBe('SUB_COUNTY');
  expect(local.subCounties).toEqual([{ id: westlands, name: 'Westlands', county: { id: NAIROBI, name: 'Nairobi' } }]);

  expect(await servedIds({ subCountyId: westlands })).toEqual([local.id, county.id, national.id]);
  expect(await servedIds({ subCountyId: langata })).toEqual([county.id, national.id]); // same county, other sub-county
  expect(await servedIds({ countyId: NAIROBI })).toEqual([county.id, national.id]); // sub-county unknown
  expect(await servedIds({ subCountyId: njoro })).toEqual([national.id]);
});

it("uses the customer's saved address sub-county", async () => {
  const local = await liveAd({ targeting: 'SUB_COUNTY', subCountyIds: `${westlands},${njoro}` });
  const c = await verifiedCustomer(app);
  await db.query('UPDATE addresses SET sub_county_id = $1, county_id = $2 WHERE id = $3', [njoro, NAKURU, c.addressId]);
  expect(await servedIds({ addressId: c.addressId }, c.token)).toEqual([local.id]);
});

it('validates the chosen area', async () => {
  const bad = [
    [{ targeting: 'SUB_COUNTY' }, 'VALIDATION_ERROR'],
    [{ targeting: 'SUB_COUNTY', subCountyIds: '999999' }, 'INVALID_LOCATION'],
    [{ targeting: 'SUB_COUNTY', subCountyIds: `${westlands}`, countyIds: `${NAIROBI}` }, 'VALIDATION_ERROR'],
    [{ targeting: 'COUNTY', countyIds: `${NAIROBI}`, subCountyIds: `${westlands}` }, 'VALIDATION_ERROR'],
    [{ subCountyIds: `${westlands}` }, 'VALIDATION_ERROR'], // nationwide
  ];
  for (const [fields, code] of bad) {
    const res = await createAd(fields);
    expect([res.status, res.body.errorCode]).toEqual([expect.any(Number), code]);
    expect(res.status).toBeGreaterThanOrEqual(400);
  }
});

it('switches between county and sub-county targeting, audits it, and lists it under its county', async () => {
  const ad = await liveAd({ targeting: 'COUNTY', countyIds: `${NAKURU}` });
  const res = await request(app)
    .patch(`/api/v1/admin/advertisements/${ad.id}`)
    .set(bearer(admin.token))
    .send({ targeting: 'SUB_COUNTY', subCountyIds: [langata], reason: "Only near the Lang'ata branch" });
  expect(res.status).toBe(200);
  expect(res.body.data.counties).toEqual([]);
  expect(res.body.data.subCounties.map((s) => s.id)).toEqual([langata]);

  const log = (
    await db.query(`SELECT * FROM audit_logs WHERE target_id = $1 AND action = 'ADVERTISEMENT_UPDATED'`, [ad.id])
  ).rows[0];
  expect(log.previous_value).toMatchObject({ targeting: 'COUNTY', countyIds: [NAKURU], subCountyIds: [] });
  expect(log.new_value).toMatchObject({ targeting: 'SUB_COUNTY', countyIds: [], subCountyIds: [langata] });

  const list = await request(app).get(`/api/v1/admin/advertisements?countyId=${NAIROBI}`).set(bearer(admin.token));
  expect(list.body.data.map((a) => a.id)).toContain(ad.id);
});

it('counts events per sub-county', async () => {
  const ad = await liveAd({ targeting: 'SUB_COUNTY', subCountyIds: `${westlands}` });
  const res = await request(app)
    .post(`/api/v1/advertisements/${ad.id}/events`)
    .send({ event: 'IMPRESSION', countyId: NAIROBI, subCountyId: westlands });
  expect(res.status).toBeLessThan(300);
  const { rows } = await db.query(
    'SELECT county_id, sub_county_id FROM advertisement_events WHERE advertisement_id = $1',
    [ad.id],
  );
  expect(rows).toEqual([{ county_id: NAIROBI, sub_county_id: westlands }]);
});
