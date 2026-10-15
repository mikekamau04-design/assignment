'use strict';

/**
 * UPDATE-9: favourites (saved products and shops) and "order again".
 */

const request = require('supertest');
const db = require('../src/config/database');
const { createApp } = require('../src/app');
const { PLACES, uniq, createProduct } = require('./helpers/fixtures');
const { bearer, vendorAccount, verifiedCustomer } = require('./helpers/api');
const { payOrder } = require('./helpers/payments');

const app = createApp();
const call = (token, method, url, body, headers = {}) =>
  request(app)
    [method](`/api/v1${url}`)
    .set({ ...bearer(token), ...headers })
    .send(body);

let near;
let far;
beforeAll(async () => {
  near = await vendorAccount(app, { place: PLACES.westlands, name: `Fav Grocer ${uniq()}` });
  far = await vendorAccount(app, { place: PLACES.mombasa, name: `Fav Coast Shop ${uniq()}` });
});
afterAll(() => db.close());

describe('favourites', () => {
  it('saves and removes products and shops, and lists them with whether they deliver here', async () => {
    const c = await verifiedCustomer(app);
    const tomatoes = await createProduct(db, near.shop.id, { name: `Tomatoes ${uniq()}` });
    const coastal = await createProduct(db, far.shop.id, { name: `Coconut ${uniq()}` });

    expect((await call(c.token, 'put', `/customers/me/favourites/products/${tomatoes.id}`)).status).toBe(200);
    await call(c.token, 'put', `/customers/me/favourites/products/${tomatoes.id}`); // again: no duplicate
    await call(c.token, 'put', `/customers/me/favourites/products/${coastal.id}`);
    const saved = await call(c.token, 'put', `/customers/me/favourites/shops/${near.shop.id}`);
    expect(saved.body).toMatchObject({ message: 'Saved to your favourites.', data: { shops: [near.shop.id] } });
    expect(saved.body.data.products.sort()).toEqual([tomatoes.id, coastal.id].sort());

    const list = await call(c.token, 'get', `/customers/me/favourites?addressId=${c.addressId}`);
    expect(list.body.data.products.map((p) => p.name)).toEqual([coastal.name, tomatoes.name]); // newest first
    const [coconut, tomato] = list.body.data.products;
    expect(tomato).toMatchObject({ deliversHere: true, shop: { id: near.shop.id, name: near.shop.name } });
    expect(coconut.deliversHere).toBe(false); // Mombasa is too far from Nairobi
    expect(list.body.data.shops).toEqual([expect.objectContaining({ id: near.shop.id, deliversHere: true })]);

    await call(c.token, 'delete', `/customers/me/favourites/products/${coastal.id}`);
    const ids = await call(c.token, 'get', '/customers/me/favourites/ids');
    expect(ids.body.data).toEqual({ products: [tomatoes.id], shops: [near.shop.id] });

    const unsaved = await call(c.token, 'delete', `/customers/me/favourites/shops/${near.shop.id}`);
    expect(unsaved.body).toMatchObject({ message: 'Removed from your favourites.', data: { shops: [] } });

    // Each customer's favourites are their own.
    const other = await verifiedCustomer(app);
    expect((await call(other.token, 'get', '/customers/me/favourites/ids')).body.data).toEqual({
      products: [],
      shops: [],
    });
  });

  it('a product that is deleted drops out of the list; unknown ids are refused', async () => {
    const c = await verifiedCustomer(app);
    const gone = await createProduct(db, near.shop.id);
    await call(c.token, 'put', `/customers/me/favourites/products/${gone.id}`);
    await db.query('UPDATE products SET deleted_at = now() WHERE id = $1', [gone.id]);
    expect((await call(c.token, 'get', '/customers/me/favourites')).body.data.products).toEqual([]);
    const unknown = await call(
      c.token,
      'put',
      '/customers/me/favourites/products/01a13ec0-0000-7000-8000-000000000000',
    );
    expect(unknown.status).toBe(404);
  });
});

describe('order again', () => {
  it("puts a past order's items back in the cart, and says what could not be added", async () => {
    const c = await verifiedCustomer(app);
    const milk = await createProduct(db, near.shop.id, { name: `Milk ${uniq()}`, stock: 10 });
    const eggs = await createProduct(db, near.shop.id, { name: `Eggs ${uniq()}`, stock: 10 });
    const bread = await createProduct(db, near.shop.id, { name: `Bread ${uniq()}`, stock: 10 });
    for (const [p, quantity] of [
      [milk, 2],
      [eggs, 3],
      [bread, 1],
    ]) {
      await call(c.token, 'post', '/cart/items', { productId: p.id, quantity });
    }
    const placed = await call(
      c.token,
      'post',
      '/orders/checkout',
      { addressId: c.addressId },
      { 'Idempotency-Key': `k-${uniq()}` },
    );
    await payOrder(app, c.token, placed.body.data.id);

    // Since then: eggs are down to 1 and bread is no longer sold.
    await db.query('UPDATE products SET stock_qty = 1 WHERE id = $1', [eggs.id]);
    await db.query(`UPDATE products SET deleted_at = now(), status = 'INACTIVE' WHERE id = $1`, [bread.id]);

    const again = await call(c.token, 'post', `/orders/${placed.body.data.id}/reorder`, { addressId: c.addressId });
    expect(again.status).toBe(200);
    expect(again.body.message).toBe('Added to your cart. Some items could not be added.');
    expect(again.body.data.added).toEqual([
      { name: milk.name, quantity: 2 },
      { name: eggs.name, quantity: 1 },
    ]);
    expect(again.body.data.skipped).toEqual([
      { name: eggs.name, reason: 'Only 1 of 3 left' },
      { name: bread.name, reason: 'No longer for sale' },
    ]);
    const lines = again.body.data.cart.shops.flatMap((s) => s.items).map((i) => [i.name, i.quantity]);
    expect(lines.sort()).toEqual(
      [
        [milk.name, 2],
        [eggs.name, 1],
      ].sort(),
    );

    const stranger = await verifiedCustomer(app);
    expect((await call(stranger.token, 'post', `/orders/${placed.body.data.id}/reorder`, {})).status).toBe(404);
  });

  it('keeps the size or weight that was ordered', async () => {
    const c = await verifiedCustomer(app);
    const p = await createProduct(db, near.shop.id, { name: `Rice ${uniq()}` });
    const set = await call(near.token, 'put', `/vendors/me/products/${p.id}/options`, {
      optionName: 'Weight',
      options: [
        { label: '1 kg', priceCents: 15_000, stockQuantity: 10 },
        { label: '5 kg', priceCents: 70_000, stockQuantity: 10 },
      ],
    });
    const fiveKg = set.body.data.options[1];
    await call(c.token, 'post', '/cart/items', { productId: p.id, optionId: fiveKg.id, quantity: 1 });
    const placed = await call(
      c.token,
      'post',
      '/orders/checkout',
      { addressId: c.addressId },
      { 'Idempotency-Key': `k-${uniq()}` },
    );
    const again = await call(c.token, 'post', `/orders/${placed.body.data.id}/reorder`, {});
    expect(again.body.data.cart.shops[0].items.find((i) => i.productId === p.id)).toMatchObject({
      optionId: fiveKg.id,
      optionLabel: '5 kg',
      unitPrice: { amountCents: 70_000 },
    });
  });
});
