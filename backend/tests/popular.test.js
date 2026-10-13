'use strict';

/**
 * "Hot right now": product search with sort=popular ranks by units sold in the last
 * 30 days on paid orders, within the customer's radius. Unpaid orders do not count.
 */

const request = require('supertest');
const db = require('../src/config/database');
const { createApp } = require('../src/app');
const { PLACES, uniq, createProduct } = require('./helpers/fixtures');
const { bearer, vendorAccount, verifiedCustomer } = require('./helpers/api');
const { payOrder } = require('./helpers/payments');

const app = createApp();
afterAll(() => db.close());

const call = (token, method, url, body, headers = {}) =>
  request(app)
    [method](`/api/v1${url}`)
    .set({ ...bearer(token), ...headers })
    .send(body);

async function buy(productId, quantity, { pay }) {
  const c = await verifiedCustomer(app);
  await call(c.token, 'post', '/cart/items', { productId, quantity });
  const res = await call(
    c.token,
    'post',
    '/orders/checkout',
    { addressId: c.addressId },
    { 'Idempotency-Key': `hot-${uniq()}` },
  );
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  if (pay) await payOrder(app, c.token, res.body.data.id);
}

it('ranks products by what actually sold (paid) in the last 30 days', async () => {
  const tag = `hot${uniq()}`.replace(/[^a-z0-9]/gi, '');
  const shop = await vendorAccount(app, { place: PLACES.westlands, name: `Hot Grocer ${uniq()}` });
  const quiet = await createProduct(db, shop.shop.id, { name: `${tag} quiet`, stock: 50 });
  const star = await createProduct(db, shop.shop.id, { name: `${tag} star`, stock: 50 });
  const steady = await createProduct(db, shop.shop.id, { name: `${tag} steady`, stock: 50 });
  const unpaid = await createProduct(db, shop.shop.id, { name: `${tag} unpaid`, stock: 50 });

  await buy(star.id, 3, { pay: true });
  await buy(steady.id, 1, { pay: true });
  await buy(unpaid.id, 5, { pay: false }); // never paid: not "hot"

  const shopper = await verifiedCustomer(app);
  const res = await call(shopper.token, 'get', `/products/search?q=${tag}&sort=popular&addressId=${shopper.addressId}`);
  expect(res.status).toBe(200);
  const items = res.body.data.map((p) => ({ name: p.name.replace(`${tag} `, ''), sold: p.soldLast30Days }));
  expect(items.slice(0, 2)).toEqual([
    { name: 'star', sold: 3 },
    { name: 'steady', sold: 1 },
  ]);
  expect(items.find((i) => i.name === 'unpaid').sold).toBe(0);
  expect(items.find((i) => i.name === 'quiet').sold).toBe(0);
  expect(quiet).toBeDefined();
});

it('refuses an unknown sort', async () => {
  const c = await verifiedCustomer(app);
  const res = await call(c.token, 'get', `/products/search?sort=trending&addressId=${c.addressId}`);
  expect(res.status).toBe(422);
});
