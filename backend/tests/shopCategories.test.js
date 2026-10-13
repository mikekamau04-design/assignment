'use strict';

/**
 * Shops that sell across categories (a supermarket): the shop page lists only the
 * categories it actually sells (for its filter), its products filter by category,
 * and "shops near you" in a category includes shops that sell in it.
 */

const request = require('supertest');
const db = require('../src/config/database');
const { createApp } = require('../src/app');
const { PLACES, uniq, createProduct } = require('./helpers/fixtures');
const { bearer, vendorAccount, verifiedCustomer } = require('./helpers/api');

const app = createApp();
afterAll(() => db.close());

it('lists the categories a shop sells, filters its products, and finds it under each', async () => {
  const shop = await vendorAccount(app, { place: PLACES.westlands, name: `Naivas Mini ${uniq()}` }); // main category: groceries
  await createProduct(db, shop.shop.id, { name: `Tomatoes ${uniq()}`, categorySlug: 'groceries' });
  await createProduct(db, shop.shop.id, { name: `Rice ${uniq()}`, categorySlug: 'groceries' });
  const charger = await createProduct(db, shop.shop.id, { name: `Charger ${uniq()}`, categorySlug: 'electronics' });
  const hidden = await createProduct(db, shop.shop.id, { name: `Sofa ${uniq()}`, categorySlug: 'furniture' });
  await db.query(`UPDATE products SET status = 'PENDING_APPROVAL' WHERE id = $1`, [hidden.id]); // not on sale: not listed

  const c = await verifiedCustomer(app);
  const get = (url) => request(app).get(`/api/v1${url}`).set(bearer(c.token));

  const detail = (await get(`/vendors/${shop.shop.slug}?addressId=${c.addressId}`)).body.data;
  expect(detail.categories.map((x) => [x.slug, x.productCount])).toEqual([
    ['groceries', 2],
    ['electronics', 1],
  ]);

  const electronicsId = detail.categories.find((x) => x.slug === 'electronics').id;
  const filtered = (
    await get(`/vendors/${shop.shop.slug}/products?categoryId=${electronicsId}&addressId=${c.addressId}`)
  ).body.data;
  expect(filtered.map((p) => p.id)).toEqual([charger.id]);

  // A grocer that also sells electronics appears when browsing Electronics nearby.
  const nearby = (await get(`/vendors/nearby?categoryId=${electronicsId}&addressId=${c.addressId}&limit=50`)).body.data;
  expect(nearby.some((s) => s.id === shop.shop.id)).toBe(true);
});
