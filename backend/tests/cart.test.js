'use strict';

/**
 * Phase 7 (part 2): the multi-vendor cart, re-validated live on every read.
 */

const request = require('supertest');
const db = require('../src/config/database');
const settings = require('../src/services/settings.service');
const { createApp } = require('../src/app');
const { PLACES, createVendorWithShop, createProduct } = require('./helpers/fixtures');
const { bearer, registerCustomer, vendorAccount } = require('./helpers/api');

const app = createApp();
afterAll(() => db.close());

let shops;
beforeAll(async () => {
  shops = {
    grocer: (await createVendorWithShop(db, { name: `Cart Grocer ${Date.now()}`, place: PLACES.westlands })).shop,
    electronics: (await createVendorWithShop(db, { name: `Cart Electronics ${Date.now()}`, place: PLACES.nairobiCbd }))
      .shop,
    butcher: (await createVendorWithShop(db, { name: `Cart Butcher ${Date.now()}`, place: PLACES.westlands })).shop,
    nakuru: (await createVendorWithShop(db, { name: `Cart Nakuru ${Date.now()}`, place: PLACES.nakuru })).shop,
  };
});

async function shopper() {
  const c = await registerCustomer(app);
  const addr = await request(app)
    .post('/api/v1/customers/me/addresses')
    .set(bearer(c.token))
    .send({ lat: PLACES.nairobiCbd.lat, lng: PLACES.nairobiCbd.lng, addressLine: 'Moi Avenue, Nairobi' });
  const api = {
    add: (productId, quantity = 1, extra = {}) =>
      request(app)
        .post('/api/v1/cart/items')
        .set(bearer(c.token))
        .send({ productId, quantity, ...extra }),
    view: (addressId) =>
      request(app)
        .get(`/api/v1/cart${addressId ? `?addressId=${addressId}` : ''}`)
        .set(bearer(c.token)),
    update: (id, quantity) => request(app).patch(`/api/v1/cart/items/${id}`).set(bearer(c.token)).send({ quantity }),
    remove: (id) => request(app).delete(`/api/v1/cart/items/${id}`).set(bearer(c.token)),
    validate: (addressId) => request(app).post('/api/v1/cart/validate').set(bearer(c.token)).send({ addressId }),
  };
  return { ...c, addressId: addr.body.data.id, ...api };
}

describe('multi-vendor cart', () => {
  it('holds products from several shops, grouped by shop with subtotals', async () => {
    const s = await shopper();
    const sukuma = await createProduct(db, shops.grocer.id, { name: 'Sukuma', priceCents: 3000 });
    const unga = await createProduct(db, shops.grocer.id, { name: 'Unga 2kg', priceCents: 22000 });
    const charger = await createProduct(db, shops.electronics.id, { name: 'Charger', priceCents: 150000 });

    await s.add(sukuma.id, 2);
    await s.add(unga.id, 1);
    const res = await s.add(charger.id, 1);
    expect(res.status).toBe(200);

    const { shops: groups, summary } = res.body.data;
    expect(groups).toHaveLength(2);
    const grocer = groups.find((g) => g.shop.id === shops.grocer.id);
    expect(grocer.subtotalCents).toBe(2 * 3000 + 22000);
    expect(summary).toMatchObject({
      itemCount: 4,
      vendorCount: 2,
      itemsSubtotalCents: 28000 + 150000,
      currency: 'KES',
    });
  });

  it('adds up repeated additions and refuses more than is in stock', async () => {
    const s = await shopper();
    const p = await createProduct(db, shops.grocer.id, { stock: 5 });
    await s.add(p.id, 3);
    const tooMany = await s.add(p.id, 3);
    expect(tooMany.status).toBe(409);
    expect(tooMany.body).toMatchObject({ errorCode: 'INSUFFICIENT_STOCK', details: { availableQuantity: 5 } });

    const ok = await s.add(p.id, 2);
    expect(ok.body.data.shops[0].items[0].quantity).toBe(5);
  });

  it('limits the number of different shops per order (a setting)', async () => {
    const original = await settings.get('delivery.max_vendors_per_order');
    try {
      await db.query(`UPDATE settings SET value = '2' WHERE key = 'delivery.max_vendors_per_order'`);
      settings.clearCache();
      const s = await shopper();
      await s.add((await createProduct(db, shops.grocer.id)).id);
      await s.add((await createProduct(db, shops.electronics.id)).id);
      const third = await s.add((await createProduct(db, shops.butcher.id)).id);
      expect(third.body.errorCode).toBe('TOO_MANY_VENDORS');
      // More items from a shop already in the cart are fine.
      expect((await s.add((await createProduct(db, shops.grocer.id)).id)).status).toBe(200);
    } finally {
      await db.query('UPDATE settings SET value = $1 WHERE key = $2', [
        JSON.stringify(original),
        'delivery.max_vendors_per_order',
      ]);
      settings.clearCache();
    }
  });

  it('refuses unavailable products', async () => {
    const s = await shopper();
    const hidden = await createProduct(db, shops.grocer.id);
    await db.query(`UPDATE products SET status = 'INACTIVE' WHERE id = $1`, [hidden.id]);
    expect((await s.add(hidden.id)).body.errorCode).toBe('PRODUCT_UNAVAILABLE');
    const sold = await createProduct(db, shops.grocer.id, { stock: 0 });
    expect((await s.add(sold.id)).body.errorCode).toBe('PRODUCT_UNAVAILABLE');
  });

  it('refuses a shop outside the radius when the delivery address is given', async () => {
    const s = await shopper();
    const far = await createProduct(db, shops.nakuru.id);
    const res = await s.add(far.id, 1, { addressId: s.addressId });
    expect(res.body.errorCode).toBe('VENDOR_OUTSIDE_RADIUS');
  });

  it('re-checks everything live: new prices, lower stock, closed shops, out-of-range shops', async () => {
    const s = await shopper();
    const tomatoes = await createProduct(db, shops.grocer.id, { priceCents: 8000, stock: 10 });
    const radio = await createProduct(db, shops.electronics.id, { stock: 10 });
    const far = await createProduct(db, shops.nakuru.id);
    await s.add(tomatoes.id, 4);
    await s.add(radio.id, 1);
    await s.add(far.id, 1); // allowed without an address; checkout will refuse it

    await db.query('UPDATE products SET unit_price_cents = 9000, stock_qty = 3 WHERE id = $1', [tomatoes.id]);
    await db.query('UPDATE shops SET is_open = false WHERE id = $1', [shops.electronics.id]);
    try {
      const res = await s.validate(s.addressId);
      const byShop = Object.fromEntries(res.body.data.shops.map((g) => [g.shop.id, g]));

      const tomatoItem = byShop[shops.grocer.id].items[0];
      expect(tomatoItem).toMatchObject({
        unitPrice: { amountCents: 9000 },
        availableQuantity: 3,
        issues: ['INSUFFICIENT_STOCK'],
      });
      expect(byShop[shops.electronics.id].issues).toEqual(['SHOP_CLOSED']);
      expect(byShop[shops.nakuru.id].issues).toEqual(['OUTSIDE_RADIUS']);
      expect(res.body.data.summary.canCheckout).toBe(false);
      expect(res.body.message).toMatch(/need attention/);
    } finally {
      await db.query('UPDATE shops SET is_open = true WHERE id = $1', [shops.electronics.id]);
    }
  });

  it('is ready for checkout when every item is fine for the chosen address', async () => {
    const s = await shopper();
    await s.add((await createProduct(db, shops.grocer.id)).id, 2);
    await s.add((await createProduct(db, shops.electronics.id)).id, 1);

    expect((await s.view()).body.data.summary).toMatchObject({ canCheckout: false, radiusChecked: false });
    const res = await s.validate(s.addressId);
    expect(res.body.data.summary).toMatchObject({ canCheckout: true, radiusChecked: true, vendorCount: 2 });
    expect(res.body.data.shops.every((g) => g.shop.withinRadius === true)).toBe(true);
  });

  it("updates quantities and removes items, but never another customer's", async () => {
    const alice = await shopper();
    const bob = await shopper();
    const p = await createProduct(db, shops.grocer.id, { stock: 20 });
    const itemId = (await alice.add(p.id, 1)).body.data.shops[0].items[0].id;

    expect((await bob.update(itemId, 5)).status).toBe(404);
    expect((await bob.remove(itemId)).status).toBe(404);

    expect((await alice.update(itemId, 7)).body.data.shops[0].items[0].quantity).toBe(7);
    expect((await alice.update(itemId, 21)).body.errorCode).toBe('INSUFFICIENT_STOCK');
    expect((await alice.remove(itemId)).body.data.shops).toEqual([]);
  });

  it('is only available to customer-app tokens', async () => {
    expect((await request(app).get('/api/v1/cart')).status).toBe(401);
    const vendor = await vendorAccount(app);
    const res = await request(app).get('/api/v1/cart').set(bearer(vendor.token));
    expect(res.status).toBe(403);
  });
});
