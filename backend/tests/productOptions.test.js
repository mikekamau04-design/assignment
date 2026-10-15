'use strict';

/**
 * UPDATE-6: product options (size, weight, colour...) with their own price and stock,
 * and low-stock alerts for vendors.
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
const checkout = (customer) =>
  call(
    customer.token,
    'post',
    '/orders/checkout',
    { addressId: customer.addressId },
    { 'Idempotency-Key': `k-${uniq()}` },
  );
const productRow = async (id) => (await db.query('SELECT * FROM products WHERE id = $1', [id])).rows[0];
const optionRows = async (productId) =>
  (await db.query('SELECT * FROM product_options WHERE product_id = $1 ORDER BY sort_order', [productId])).rows;

let shop;
beforeAll(async () => {
  shop = await vendorAccount(app, { place: PLACES.westlands, name: `Options Shop ${uniq()}` });
});
afterAll(() => db.close());

/** A tomato product sold in two weights. */
async function weighedProduct(stock = [10, 4]) {
  const p = await createProduct(db, shop.shop.id, { name: `Tomatoes ${uniq()}`, priceCents: 12_000, stock: 1 });
  const res = await call(shop.token, 'put', `/vendors/me/products/${p.id}/options`, {
    optionName: 'Weight',
    options: [
      { label: '1 kg', priceCents: 12_000, stockQuantity: stock[0] },
      { label: '2 kg', priceCents: 22_000, stockQuantity: stock[1] },
    ],
  });
  if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  return res.body.data;
}

describe('product options', () => {
  it('a vendor sets options; the product shows "from" the lowest price and the total stock', async () => {
    const p = await weighedProduct();
    expect(p).toMatchObject({
      optionName: 'Weight',
      price: { amountCents: 12_000 },
      stockQuantity: 14,
      options: [
        { label: '1 kg', price: { amountCents: 12_000 }, stockQuantity: 10, availableQuantity: 10, inStock: true },
        { label: '2 kg', price: { amountCents: 22_000 }, stockQuantity: 4, availableQuantity: 4, inStock: true },
      ],
    });
    // Price and stock now belong to the options.
    const patch = await call(shop.token, 'patch', `/vendors/me/products/${p.id}`, { stockQuantity: 50 });
    expect(patch.status).toBe(409);
    expect(patch.body.errorCode).toBe('USE_OPTIONS');
    // Customers see the options too (without the vendor's stock details).
    const customer = await verifiedCustomer(app);
    const seen = await call(customer.token, 'get', `/products/${p.id}?addressId=${customer.addressId}`);
    expect(seen.body.data.options.map((o) => o.label)).toEqual(['1 kg', '2 kg']);
    expect(seen.body.data.options[0]).not.toHaveProperty('stockQuantity');
  });

  it('refuses one option on its own, or two with the same name', async () => {
    const p = await createProduct(db, shop.shop.id);
    const one = await call(shop.token, 'put', `/vendors/me/products/${p.id}/options`, {
      optionName: 'Size',
      options: [{ label: 'M', priceCents: 10_000, stockQuantity: 1 }],
    });
    expect(one.status).toBe(422);
    const same = await call(shop.token, 'put', `/vendors/me/products/${p.id}/options`, {
      optionName: 'Size',
      options: [
        { label: 'M', priceCents: 10_000, stockQuantity: 1 },
        { label: 'm', priceCents: 10_000, stockQuantity: 1 },
      ],
    });
    expect(same.status).toBe(422);
  });

  it('the customer must choose an option; each option is its own cart line with its own price', async () => {
    const p = await weighedProduct();
    const customer = await verifiedCustomer(app);
    const without = await call(customer.token, 'post', '/cart/items', { productId: p.id, quantity: 1 });
    expect(without.status).toBe(422);
    expect(without.body.errorCode).toBe('OPTION_REQUIRED');

    const [kg1, kg2] = p.options;
    await call(customer.token, 'post', '/cart/items', { productId: p.id, optionId: kg1.id, quantity: 2 });
    const cart = await call(customer.token, 'post', '/cart/items', { productId: p.id, optionId: kg2.id, quantity: 1 });
    const items = cart.body.data.shops[0].items;
    expect(items.map((i) => [i.name, i.optionLabel, i.unitPrice.amountCents, i.quantity]).sort()).toEqual(
      [
        [`${p.name} · 1 kg`, '1 kg', 12_000, 2],
        [`${p.name} · 2 kg`, '2 kg', 22_000, 1],
      ].sort(),
    );
    // Stock is checked per option: only 4 of the 2 kg.
    const tooMany = await call(customer.token, 'post', '/cart/items', {
      productId: p.id,
      optionId: kg2.id,
      quantity: 4,
    });
    expect(tooMany.body.errorCode).toBe('INSUFFICIENT_STOCK');
  });

  it('checkout reserves the option, payment sells it, and the order shows which option', async () => {
    const p = await weighedProduct([10, 4]);
    const [, kg2] = p.options;
    const customer = await verifiedCustomer(app);
    await call(customer.token, 'post', '/cart/items', { productId: p.id, optionId: kg2.id, quantity: 3 });
    const res = await checkout(customer);
    expect(res.status).toBe(201);
    expect(res.body.data.totals.itemsSubtotalCents).toBe(66_000);
    const item = res.body.data.shops[0].items[0];
    expect(item).toMatchObject({ name: `${p.name} · 2 kg`, optionLabel: '2 kg', unitPriceCents: 22_000, quantity: 3 });

    let [o1, o2] = await optionRows(p.id);
    expect([o1.reserved_qty, o2.reserved_qty]).toEqual([0, 3]);
    expect(await productRow(p.id)).toMatchObject({ stock_qty: 14, reserved_qty: 3 });

    await payOrder(app, customer.token, res.body.data.id);
    [o1, o2] = await optionRows(p.id);
    expect([o2.stock_qty, o2.reserved_qty]).toEqual([1, 0]);
    expect(await productRow(p.id)).toMatchObject({ stock_qty: 11, reserved_qty: 0, status: 'ACTIVE' });
  });

  it("a declined order puts the option's stock back on the shelf", async () => {
    const p = await weighedProduct([10, 4]);
    const customer = await verifiedCustomer(app);
    await call(customer.token, 'post', '/cart/items', { productId: p.id, optionId: p.options[1].id, quantity: 2 });
    const res = await checkout(customer);
    await payOrder(app, customer.token, res.body.data.id);
    expect((await optionRows(p.id))[1].stock_qty).toBe(2);
    const part = res.body.data.shops[0].orderVendorId;
    const rejected = await call(shop.token, 'post', `/vendors/me/orders/${part}/reject`, {
      reason: 'Truck did not come',
    });
    expect(rejected.status).toBe(200);
    expect((await optionRows(p.id))[1].stock_qty).toBe(4);
    expect(await productRow(p.id)).toMatchObject({ stock_qty: 14, reserved_qty: 0 });
  });

  it('a product is sold out only when every option is', async () => {
    const p = await weighedProduct([1, 1]);
    for (const opt of p.options) {
      const customer = await verifiedCustomer(app);
      await call(customer.token, 'post', '/cart/items', { productId: p.id, optionId: opt.id, quantity: 1 });
      const res = await checkout(customer);
      await payOrder(app, customer.token, res.body.data.id);
      expect((await productRow(p.id)).status).toBe(opt === p.options[0] ? 'ACTIVE' : 'OUT_OF_STOCK');
    }
  });

  it('options can be renamed and repriced keeping their id, removed, or turned off', async () => {
    const p = await weighedProduct();
    const [kg1, kg2] = p.options;
    const edit = await call(shop.token, 'put', `/vendors/me/products/${p.id}/options`, {
      optionName: 'Weight',
      options: [
        { id: kg1.id, label: '1 kg bag', priceCents: 13_000, stockQuantity: 8 },
        { label: '5 kg', priceCents: 50_000, stockQuantity: 2 },
      ],
    });
    expect(edit.body.data.options.map((o) => [o.id === kg1.id, o.label])).toEqual([
      [true, '1 kg bag'],
      [false, '5 kg'],
    ]);
    expect(
      (await db.query('SELECT deleted_at FROM product_options WHERE id = $1', [kg2.id])).rows[0].deleted_at,
    ).not.toBeNull();

    const off = await call(shop.token, 'put', `/vendors/me/products/${p.id}/options`, {
      optionName: null,
      options: [],
      priceCents: 15_000,
      stockQuantity: 20,
    });
    expect(off.body.data).toMatchObject({
      options: [],
      optionName: null,
      price: { amountCents: 15_000 },
      stockQuantity: 20,
    });
  });
});

describe('low-stock alerts', () => {
  const alerts = async (productId) =>
    (
      await db.query(
        `SELECT * FROM notifications WHERE user_id = $1 AND type = 'LOW_STOCK' AND data->>'productId' = $2`,
        [shop.userId, productId],
      )
    ).rows;

  it('tells the vendor once when stock falls to the level, and again after restocking', async () => {
    const p = await createProduct(db, shop.shop.id, { name: `Milk ${uniq()}`, stock: 7 });
    await call(shop.token, 'patch', `/vendors/me/products/${p.id}`, { lowStockThreshold: 5 });
    const buy = async (n) => {
      const customer = await verifiedCustomer(app);
      await call(customer.token, 'post', '/cart/items', { productId: p.id, quantity: n });
      const res = await checkout(customer);
      await payOrder(app, customer.token, res.body.data.id);
    };
    await buy(1); // 6 left: above the level
    expect(await alerts(p.id)).toHaveLength(0);
    await buy(2); // 4 left
    const first = await alerts(p.id);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ title: 'Running low', body: expect.stringContaining('only 4 left') });
    await buy(1); // 3 left: already told
    expect(await alerts(p.id)).toHaveLength(1);

    // The vendor's "running low" list.
    const low = await call(shop.token, 'get', '/vendors/me/products?lowStock=true&limit=50');
    expect(low.body.data.find((x) => x.id === p.id)).toMatchObject({ lowStock: true, lowStockThreshold: 5 });

    // Restocked above the level, then it drops again: a new alert.
    await call(shop.token, 'patch', `/vendors/me/products/${p.id}`, { stockQuantity: 9 });
    await buy(5); // 4 left
    expect(await alerts(p.id)).toHaveLength(2);
  });

  it('alerts per option, and says when it is sold out', async () => {
    const p = await weighedProduct([10, 1]);
    const customer = await verifiedCustomer(app);
    await call(customer.token, 'post', '/cart/items', { productId: p.id, optionId: p.options[1].id, quantity: 1 });
    const res = await checkout(customer);
    await payOrder(app, customer.token, res.body.data.id);
    const [a] = await alerts(p.id);
    expect(a).toMatchObject({ title: 'Sold out', body: expect.stringContaining('(2 kg)') });
  });

  it('a level of 0 turns alerts off', async () => {
    const p = await createProduct(db, shop.shop.id, { stock: 1 });
    await call(shop.token, 'patch', `/vendors/me/products/${p.id}`, { lowStockThreshold: 0 });
    const customer = await verifiedCustomer(app);
    await call(customer.token, 'post', '/cart/items', { productId: p.id, quantity: 1 });
    await payOrder(app, customer.token, (await checkout(customer)).body.data.id);
    expect(await alerts(p.id)).toHaveLength(0);
  });
});
