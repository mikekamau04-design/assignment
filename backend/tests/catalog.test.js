'use strict';

/**
 * Phase 7 (part 1): vendor products, moderation, categories and customer search.
 */

const request = require('supertest');
const sharp = require('sharp');
const db = require('../src/config/database');
const settings = require('../src/services/settings.service');
const { createApp } = require('../src/app');
const { PLACES, uniq, categoryIds, createProduct } = require('./helpers/fixtures');
const { bearer, registerCustomer, adminLogin, vendorAccount } = require('./helpers/api');

const app = createApp();
afterAll(() => db.close());

let IMAGE;
let admin;
let customer;
let addressId;
beforeAll(async () => {
  IMAGE = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#AA3322' } })
    .png()
    .toBuffer();
  admin = await adminLogin(app, { fullName: 'Moderation Admin' });
  customer = await registerCustomer(app);
  addressId = (
    await request(app)
      .post('/api/v1/customers/me/addresses')
      .set(bearer(customer.token))
      .send({ lat: PLACES.nairobiCbd.lat, lng: PLACES.nairobiCbd.lng, addressLine: 'Kenyatta Avenue, Nairobi' })
  ).body.data.id;
});

async function setSetting(key, value) {
  await db.query('UPDATE settings SET value = $2 WHERE key = $1', [key, JSON.stringify(value)]);
  settings.clearCache();
}

const as = (token) => ({
  get: (url) => request(app).get(`/api/v1${url}`).set(bearer(token)),
  post: (url, body) => request(app).post(`/api/v1${url}`).set(bearer(token)).send(body),
  patch: (url, body) => request(app).patch(`/api/v1${url}`).set(bearer(token)).send(body),
  put: (url, body) => request(app).put(`/api/v1${url}`).set(bearer(token)).send(body),
  del: (url) => request(app).delete(`/api/v1${url}`).set(bearer(token)),
});

async function newProduct(vendorToken, overrides = {}) {
  const cat = await categoryIds(db, 'groceries');
  const res = await as(vendorToken).post('/vendors/me/products', {
    name: `Sukuma Wiki bunch ${uniq()}`,
    description: 'Fresh kale from Limuru',
    categoryId: cat.category_id,
    subcategoryId: cat.subcategory_id,
    priceCents: 5000,
    stockQuantity: 20,
    ...overrides,
  });
  return res;
}

const searchIds = async (q, extra = {}) =>
  (await as(customer.token).get(`/products/search?${new URLSearchParams({ addressId, q, ...extra })}`)).body.data.map(
    (p) => p.id,
  );

// -----------------------------------------------------------------------------
describe('vendor products and moderation', () => {
  let vendor;
  beforeAll(async () => {
    vendor = await vendorAccount(app, { place: PLACES.westlands });
  });

  it('holds new products for approval, then shows them once an admin approves', async () => {
    const res = await newProduct(vendor.token, { name: `Mangoes ${uniq()}` });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      status: 'PENDING_APPROVAL',
      approved: false,
      price: { amountCents: 5000, currency: 'KES' },
    });
    const id = res.body.data.id;
    expect(await searchIds(res.body.data.name)).not.toContain(id);

    const queue = await as(admin.token).get('/admin/products?status=PENDING_APPROVAL');
    expect(queue.body.data.map((p) => p.id)).toContain(id);
    expect((await as(admin.token).post(`/admin/products/${id}/approve`, {})).status).toBe(200);

    expect(await searchIds(res.body.data.name)).toContain(id);
    const { rows } = await db.query(
      `SELECT actor_name FROM audit_logs WHERE action = 'PRODUCT_APPROVED' AND target_id = $1`,
      [id],
    );
    expect(rows[0].actor_name).toBe('Moderation Admin');
    const note = await db.query(`SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'PRODUCT_APPROVED'`, [
      vendor.userId,
    ]);
    expect(note.rows).toHaveLength(1);
  });

  it('validates prices, categories and unknown fields', async () => {
    expect((await newProduct(vendor.token, { priceCents: 99 })).status).toBe(422);
    expect((await newProduct(vendor.token, { priceCents: 50.5 })).status).toBe(422);
    const electronics = await categoryIds(db, 'electronics');
    const mismatch = await newProduct(vendor.token, { subcategoryId: electronics.subcategory_id });
    expect(mismatch.body.errorCode).toBe('INVALID_CATEGORY');
    expect((await newProduct(vendor.token, { status: 'ACTIVE' })).status).toBe(422);
  });

  it('switches to OUT_OF_STOCK at zero stock and back when restocked; vendor can hide and show', async () => {
    const id = (await newProduct(vendor.token)).body.data.id;
    await as(admin.token).post(`/admin/products/${id}/approve`, {});

    expect((await as(vendor.token).patch(`/vendors/me/products/${id}`, { stockQuantity: 0 })).body.data.status).toBe(
      'OUT_OF_STOCK',
    );
    expect((await as(vendor.token).patch(`/vendors/me/products/${id}`, { stockQuantity: 5 })).body.data.status).toBe(
      'ACTIVE',
    );
    expect((await as(vendor.token).patch(`/vendors/me/products/${id}`, { status: 'INACTIVE' })).body.data.status).toBe(
      'INACTIVE',
    );
    expect((await as(vendor.token).patch(`/vendors/me/products/${id}`, { status: 'ACTIVE' })).body.data.status).toBe(
      'ACTIVE',
    );
  });

  it('re-checks products whose name changes, but not price changes', async () => {
    const id = (await newProduct(vendor.token)).body.data.id;
    await as(admin.token).post(`/admin/products/${id}/approve`, {});

    const price = await as(vendor.token).patch(`/vendors/me/products/${id}`, { priceCents: 5500 });
    expect(price.body.data).toMatchObject({ status: 'ACTIVE', approved: true });

    const renamed = await as(vendor.token).patch(`/vendors/me/products/${id}`, { name: 'Totally different product' });
    expect(renamed.body.data).toMatchObject({ status: 'PENDING_APPROVAL', approved: false });
  });

  it('rejects with a reason; the vendor cannot simply re-activate, but can fix and resubmit', async () => {
    const id = (await newProduct(vendor.token)).body.data.id;
    expect((await as(admin.token).post(`/admin/products/${id}/reject`, {})).status).toBe(422); // reason required
    await as(admin.token).post(`/admin/products/${id}/reject`, { reason: 'Photo shows a different product' });

    const p = (await as(vendor.token).get(`/vendors/me/products/${id}`)).body.data;
    expect(p).toMatchObject({ status: 'INACTIVE', moderationReason: 'Photo shows a different product' });
    expect((await as(vendor.token).patch(`/vendors/me/products/${id}`, { status: 'ACTIVE' })).body.errorCode).toBe(
      'INVALID_STATE',
    );
    expect(
      (await as(vendor.token).patch(`/vendors/me/products/${id}`, { description: 'Corrected' })).body.data.status,
    ).toBe('PENDING_APPROVAL');
  });

  it('suspends a product (hidden, taken out of carts, vendor cannot lift it) and reinstates it', async () => {
    const id = (await newProduct(vendor.token)).body.data.id;
    await as(admin.token).post(`/admin/products/${id}/approve`, {});
    await as(customer.token).post('/cart/items', { productId: id, quantity: 1 });

    await as(admin.token).post(`/admin/products/${id}/suspend`, { reason: 'Counterfeit brand reported' });
    expect(
      (await as(customer.token).get('/cart')).body.data.shops.flatMap((s) => s.items).map((i) => i.productId),
    ).not.toContain(id);
    expect((await as(vendor.token).patch(`/vendors/me/products/${id}`, { status: 'ACTIVE' })).body.errorCode).toBe(
      'PRODUCT_UNAVAILABLE',
    );

    await as(admin.token).post(`/admin/products/${id}/reinstate`, { reason: 'Seller proved authenticity' });
    expect((await as(vendor.token).get(`/vendors/me/products/${id}`)).body.data.status).toBe('ACTIVE');
  });

  it('lets an admin correct a product, with an audited before/after', async () => {
    const id = (await newProduct(vendor.token, { name: 'Dawa ya kutibu kila kitu' })).body.data.id;
    await as(admin.token).patch(`/admin/products/${id}`, { name: 'Herbal tea', reason: 'Misleading medical claim' });
    const { rows } = await db.query(
      `SELECT previous_value, new_value, reason FROM audit_logs WHERE action = 'PRODUCT_EDITED_BY_ADMIN' AND target_id = $1`,
      [id],
    );
    expect(rows[0]).toMatchObject({
      previous_value: { name: 'Dawa ya kutibu kila kitu' },
      new_value: { name: 'Herbal tea' },
      reason: 'Misleading medical claim',
    });
  });

  it('adds, orders and removes photos (as WebP), and re-checks the product', async () => {
    const id = (await newProduct(vendor.token)).body.data.id;
    await as(admin.token).post(`/admin/products/${id}/approve`, {});

    const up = await request(app)
      .post(`/api/v1/vendors/me/products/${id}/images`)
      .set(bearer(vendor.token))
      .attach('images', IMAGE, 'a.png')
      .attach('images', IMAGE, 'b.png');
    expect(up.status).toBe(200);
    expect(up.body.data.images).toHaveLength(2);
    expect(up.body.data.images[0].url).toMatch(/\/media\/product-images\/.+\.webp$/);
    expect(up.body.data.status).toBe('PENDING_APPROVAL');

    const [a, b] = up.body.data.images.map((i) => i.id);
    const reordered = await as(vendor.token).put(`/vendors/me/products/${id}/images/order`, { imageIds: [b, a] });
    expect(reordered.body.data.images.map((i) => i.id)).toEqual([b, a]);
    const removed = await as(vendor.token).del(`/vendors/me/products/${id}/images/${a}`);
    expect(removed.body.data.images.map((i) => i.id)).toEqual([b]);
  });

  it('limits photos per product', async () => {
    const id = (await newProduct(vendor.token)).body.data.id;
    const upload = (n) => {
      const r = request(app).post(`/api/v1/vendors/me/products/${id}/images`).set(bearer(vendor.token));
      for (let i = 0; i < n; i += 1) r.attach('images', IMAGE, `p${i}.png`);
      return r;
    };
    expect((await upload(5)).status).toBe(200);
    const over = await upload(4);
    expect(over.body.errorCode).toBe('IMAGE_LIMIT_REACHED');
  });

  it("never lets one vendor touch another vendor's product", async () => {
    const other = await vendorAccount(app);
    const id = (await newProduct(vendor.token)).body.data.id;
    expect((await as(other.token).get(`/vendors/me/products/${id}`)).status).toBe(404);
    expect((await as(other.token).patch(`/vendors/me/products/${id}`, { priceCents: 100 })).status).toBe(404);
    expect((await as(other.token).del(`/vendors/me/products/${id}`)).status).toBe(404);
  });

  it('cannot reduce stock below what unpaid orders hold', async () => {
    const id = (await newProduct(vendor.token)).body.data.id;
    await db.query('UPDATE products SET reserved_qty = 3 WHERE id = $1', [id]);
    const res = await as(vendor.token).patch(`/vendors/me/products/${id}`, { stockQuantity: 2 });
    expect(res.body.errorCode).toBe('STOCK_BELOW_RESERVED');
    await db.query('UPDATE products SET reserved_qty = 0 WHERE id = $1', [id]);
  });

  it('publishes directly when the Super Admin turns approval off', async () => {
    try {
      await setSetting('products.require_approval', false);
      expect((await newProduct(vendor.token)).body.data.status).toBe('ACTIVE');
      expect((await newProduct(vendor.token, { stockQuantity: 0 })).body.data.status).toBe('OUT_OF_STOCK');
    } finally {
      await setSetting('products.require_approval', true);
    }
  });

  it('soft-deletes products (past orders keep referring to them)', async () => {
    const id = (await newProduct(vendor.token)).body.data.id;
    expect((await as(vendor.token).del(`/vendors/me/products/${id}`)).status).toBe(200);
    expect((await as(vendor.token).get(`/vendors/me/products/${id}`)).status).toBe(404);
    const { rows } = await db.query('SELECT deleted_at FROM products WHERE id = $1', [id]);
    expect(rows[0].deleted_at).not.toBeNull();
  });
});

// -----------------------------------------------------------------------------
describe('customer product search (50 km radius)', () => {
  const tag = uniq();
  let near;
  let far;
  let products;

  beforeAll(async () => {
    near = await vendorAccount(app, { place: PLACES.westlands, name: `Westlands Electronics ${tag}` });
    far = await vendorAccount(app, { place: PLACES.nakuru, name: `Nakuru Electronics ${tag}` });
    products = {
      charger: await createProduct(db, near.shop.id, {
        name: `Samsung phone charger ${tag}`,
        priceCents: 150_000,
        categorySlug: 'electronics',
      }),
      cable: await createProduct(db, near.shop.id, {
        name: `USB charger cable ${tag}`,
        priceCents: 50_000,
        categorySlug: 'electronics',
      }),
      soldOut: await createProduct(db, near.shop.id, {
        name: `Fast charger ${tag}`,
        priceCents: 90_000,
        stock: 0,
        categorySlug: 'electronics',
      }),
      farCharger: await createProduct(db, far.shop.id, { name: `Nakuru charger ${tag}`, categorySlug: 'electronics' }),
    };
  });

  it('finds products only from shops within the radius, in stock first', async () => {
    const res = await as(customer.token).get(
      `/products/search?${new URLSearchParams({ addressId, q: `charger ${tag}` })}`,
    );
    const ids = res.body.data.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining([products.charger.id, products.cable.id, products.soldOut.id]));
    expect(ids).not.toContain(products.farCharger.id);
    expect(ids[ids.length - 1]).toBe(products.soldOut.id);
    expect(res.body.data.find((p) => p.id === products.soldOut.id).inStock).toBe(false);
    expect(res.body.data[0].shop).toMatchObject({ name: `Westlands Electronics ${tag}`, openNow: true });
  });

  it('tolerates typos and sorts by price', async () => {
    expect(await searchIds(`samsng chargr ${tag}`)).toContain(products.charger.id);
    const byPrice = await searchIds(tag, { sort: 'price_asc' });
    expect(byPrice.indexOf(products.cable.id)).toBeLessThan(byPrice.indexOf(products.charger.id));
  });

  it("lists a shop's products and refuses a far shop", async () => {
    const list = await as(customer.token).get(`/vendors/${near.shop.slug}/products?addressId=${addressId}`);
    expect(list.body.data.map((p) => p.id)).toEqual(expect.arrayContaining([products.charger.id, products.cable.id]));
    const farList = await as(customer.token).get(`/vendors/${far.shop.slug}/products?addressId=${addressId}`);
    expect(farList.body.errorCode).toBe('VENDOR_OUTSIDE_RADIUS');
  });

  it('shows a product page, counts an anonymous view, and refuses far products', async () => {
    const page = await as(customer.token).get(`/products/${products.charger.id}?addressId=${addressId}`);
    expect(page.body.data).toMatchObject({ id: products.charger.id, inStock: true, availableQuantity: 10 });
    const { rows } = await db.query('SELECT county_id FROM product_views WHERE product_id = $1', [products.charger.id]);
    expect(rows).toEqual([{ county_id: 47 }]);

    const farPage = await as(customer.token).get(`/products/${products.farCharger.id}?addressId=${addressId}`);
    expect(farPage.body.errorCode).toBe('VENDOR_OUTSIDE_RADIUS');
  });

  it('finds a shop by something it sells, not just by its name', async () => {
    const shop = await vendorAccount(app, { place: PLACES.westlands, name: `Mama Wanjiru Kiosk ${tag}` });
    const token = `Kitenge${tag}`;
    await createProduct(db, shop.shop.id, { name: `${token} fabric 6 yards` });
    const res = await as(customer.token).get(`/vendors/nearby?addressId=${addressId}&q=${token}`);
    expect(res.body.data.map((s) => s.id)).toContain(shop.shop.id);
  });
});

// -----------------------------------------------------------------------------
describe('categories (admin-controlled)', () => {
  let superAdmin;
  beforeAll(async () => {
    superAdmin = await adminLogin(app, { role: 'SUPER_ADMIN', fullName: 'Super Admin' });
  });

  it('publishes active categories with their subcategories', async () => {
    const res = await request(app).get('/api/v1/categories');
    const groceries = res.body.data.find((c) => c.slug === 'groceries');
    expect(groceries.subcategories.length).toBeGreaterThan(0);
    expect(res.headers['cache-control']).toContain('max-age');
  });

  it('creates, renames, disables and deletes (only when unused), all audited', async () => {
    const name = `Books ${uniq()}`;
    const created = await as(admin.token).post('/admin/categories', { name, description: 'Books and magazines' });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    const sub = await as(admin.token).post(`/admin/categories/${id}/subcategories`, { name: 'Textbooks' });
    expect(sub.status).toBe(201);

    expect((await request(app).get('/api/v1/categories')).body.data.map((c) => c.id)).toContain(id);
    await as(admin.token).patch(`/admin/categories/${id}`, { isActive: false });
    expect((await request(app).get('/api/v1/categories')).body.data.map((c) => c.id)).not.toContain(id);

    expect((await as(admin.token).del(`/admin/categories/${id}`)).status).toBe(200);
    const { rows } = await db.query(
      `SELECT action FROM audit_logs WHERE target_type IN ('CATEGORY', 'SUBCATEGORY')
         AND (target_id = $1 OR target_id = $2) ORDER BY id`,
      [String(id), String(sub.body.data.id)],
    );
    expect(rows.map((r) => r.action)).toEqual([
      'CATEGORY_CREATED',
      'SUBCATEGORY_CREATED',
      'CATEGORY_UPDATED',
      'CATEGORY_DELETED',
    ]);
  });

  it('refuses to delete a category in use, and rejects duplicate names', async () => {
    const groceries = await categoryIds(db, 'groceries');
    const del = await as(admin.token).del(`/admin/categories/${groceries.category_id}`);
    expect(del.status).toBe(409);
    expect(del.body.errorCode).toBe('CATEGORY_IN_USE');
    expect((await as(admin.token).post('/admin/categories', { name: 'GROCERIES' })).body.errorCode).toBe('CONFLICT');
  });

  it('only lets holders of commissions.edit (Super Admin) change a category commission', async () => {
    const { category_id: id } = await categoryIds(db, 'fashion');
    const denied = await as(admin.token).patch(`/admin/categories/${id}`, { commissionBps: 1500 });
    expect(denied.status).toBe(403);

    const ok = await as(superAdmin.token).patch(`/admin/categories/${id}`, {
      commissionBps: 1500,
      reason: 'Fashion promo rate',
    });
    expect(ok.status).toBe(200);
    const { rows } = await db.query(
      `SELECT actor_role, previous_value, new_value FROM audit_logs WHERE action = 'CATEGORY_COMMISSION_CHANGED' AND target_id = $1`,
      [String(id)],
    );
    expect(rows[0]).toMatchObject({
      actor_role: 'SUPER_ADMIN',
      previous_value: { commissionBps: null },
      new_value: { commissionBps: 1500 },
    });
    await db.query('UPDATE categories SET commission_bps = NULL WHERE id = $1', [id]);
  });
});
