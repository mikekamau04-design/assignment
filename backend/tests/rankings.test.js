'use strict';

/**
 * Super Admin rankings: best shops (each branch on its own), riders and
 * customers in a period, by sales, earnings, units, deliveries, spend and
 * ratings; exported as PDF or CSV (audited).
 */

const request = require('supertest');
const db = require('../src/config/database');
const { createApp } = require('../src/app');
const { PLACES, uniq } = require('./helpers/fixtures');
const { bearer, adminLogin, vendorAccount } = require('./helpers/api');
const { flow, resetRiders } = require('./helpers/flow');

const app = createApp();
const shops = {};
const { paidOrder, deliver } = flow(app, shops);
let sa;
let order;
let rider;
const call = (token, url) => request(app).get(`/api/v1/super-admin${url}`).set(bearer(token));

beforeAll(async () => {
  shops.grocer = await vendorAccount(app, { place: PLACES.westlands, name: `Rank Grocer ${uniq()}` });
  shops.electronics = await vendorAccount(app, { place: PLACES.nairobiCbd, name: `Rank Electronics ${uniq()}` });
  sa = await adminLogin(app, { role: 'SUPER_ADMIN', fullName: 'Ranking Reader' });
  await resetRiders();
  order = await paidOrder();
  rider = await deliver(order, { riderName: `Rank Rider ${uniq()}` });
  const rated = await request(app)
    .post(`/api/v1/orders/${order.order.id}/ratings`)
    .set(bearer(order.customer.token))
    .send({ shops: [{ shopId: shops.grocer.shop.id, stars: 5 }], rider: { stars: 5 } });
  if (rated.status >= 300) throw new Error(JSON.stringify(rated.body));
});
afterAll(() => db.close());

it('ranks each shop by units sold, with its town, and by money made', async () => {
  const res = await call(sa.token, '/rankings?type=shops&metric=units&limit=100');
  expect(res.status).toBe(200);
  const ids = res.body.data.items.map((s) => s.id);
  expect(ids.indexOf(shops.grocer.shop.id)).toBeLessThan(ids.indexOf(shops.electronics.shop.id)); // 2 units vs 1
  const grocer = res.body.data.items.find((s) => s.id === shops.grocer.shop.id);
  expect(grocer).toMatchObject({ units: 2, orders: 1, branch: { county: 'Nairobi' } });
  expect(grocer.earningsCents + grocer.commissionCents).toBe(grocer.salesCents);

  const earning = (await call(sa.token, '/rankings?type=shops&metric=earnings&limit=100')).body.data.items;
  for (let i = 1; i < earning.length; i += 1)
    expect(earning[i - 1].earningsCents).toBeGreaterThanOrEqual(earning[i].earningsCents);
});

it('ranks best rated shops and riders (5 stars), with a minimum number of ratings', async () => {
  const one = (await call(sa.token, '/rankings?type=shops&metric=rating&minRatings=1&limit=100')).body.data.items;
  expect(one.find((s) => s.id === shops.grocer.shop.id).rating).toEqual({ average: 5, count: 1, fiveStar: 1 });
  const three = (await call(sa.token, '/rankings?type=shops&metric=rating&minRatings=3&limit=100')).body.data.items;
  expect(three.map((s) => s.id)).not.toContain(shops.grocer.shop.id); // one rating is not enough here

  const riders = (await call(sa.token, '/rankings?type=riders&metric=rating&minRatings=1&limit=100')).body.data.items;
  expect(riders.find((r) => r.id === rider.userId).rating.fiveStar).toBe(1);
  const busy = (await call(sa.token, '/rankings?type=riders&metric=deliveries&limit=100')).body.data.items;
  expect(busy.find((r) => r.id === rider.userId)).toMatchObject({ deliveries: 1 });
});

it('ranks customers by spend without their phone or email', async () => {
  const res = (await call(sa.token, '/rankings?type=customers&metric=spend&limit=100')).body.data.items;
  const me = res.find((c) => c.id === order.customer.user.id);
  expect(me).toMatchObject({ orders: 1, ratingsGiven: 2 });
  expect(me.spendCents).toBe(order.order.totals.totalCents);
  expect(JSON.stringify(res)).not.toMatch(/@|\+254/);
});

it('filters by county, validates the measure and exports PDF and CSV (audited)', async () => {
  const nakuru = (await call(sa.token, '/rankings?type=shops&metric=sales&countyId=32&limit=100')).body.data.items;
  expect(nakuru.every((s) => s.branch.county === 'Nakuru')).toBe(true);
  expect((await call(sa.token, '/rankings?type=riders&metric=spend')).status).toBe(422);

  const pdf = await call(sa.token, '/rankings/export?type=shops&metric=units&format=pdf')
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  expect(pdf.headers['content-type']).toBe('application/pdf');
  expect(pdf.headers['content-disposition']).toMatch(/africart-top-shops-units\.pdf/);
  expect(pdf.body.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  const csv = await call(sa.token, '/rankings/export?type=customers&metric=spend&format=csv');
  expect(csv.text.split('\r\n')[0]).toBe('#,Customer,County,Orders,Spent,Average order,Ratings given');
  const logged = (
    await db.query(
      `SELECT count(*)::int AS n FROM audit_logs WHERE action = 'RANKINGS_EXPORTED' AND actor_user_id = $1`,
      [sa.id],
    )
  ).rows[0];
  expect(logged.n).toBe(2);

  const admin = await adminLogin(app, { role: 'ADMIN', fullName: 'No Analytics' });
  expect((await call(admin.token, '/rankings?type=shops&metric=sales')).status).toBe(403);
});
