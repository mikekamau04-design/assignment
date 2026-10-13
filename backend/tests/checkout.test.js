'use strict';

/**
 * Phase 8: multi-vendor checkout and the order lifecycle before delivery.
 */

const request = require('supertest');
const db = require('../src/config/database');
const settings = require('../src/services/settings.service');
const orders = require('../src/services/order.service');
const { planRoute, haversine } = require('../src/services/routing.service');
const { createApp } = require('../src/app');
const { PLACES, uniq, createProduct } = require('./helpers/fixtures');
const { bearer, registerCustomer, adminLogin, vendorAccount } = require('./helpers/api');
const { usePricing } = require('./helpers/pricing');
const pricingRules = require('../src/services/finance/pricingRules.service');

const app = createApp();
afterAll(() => db.close());

async function setSetting(key, value) {
  await db.query('UPDATE settings SET value = $2 WHERE key = $1', [key, JSON.stringify(value)]);
  settings.clearCache();
}

/** A customer with a verified email and a home address in Nairobi CBD. */
async function buyer() {
  const c = await registerCustomer(app);
  await db.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [c.user.id]);
  const addr = await request(app)
    .post('/api/v1/customers/me/addresses')
    .set(bearer(c.token))
    .send({ lat: PLACES.nairobiCbd.lat, lng: PLACES.nairobiCbd.lng, addressLine: 'Kenyatta Avenue, ICEA Building' });
  const api = (method, url, body, headers = {}) =>
    request(app)
      [method](`/api/v1${url}`)
      .set({ ...bearer(c.token), ...headers })
      .send(body);
  return {
    ...c,
    addressId: addr.body.data.id,
    api,
    add: (productId, quantity = 1) => api('post', '/cart/items', { productId, quantity }),
    checkout: (key = `key-${uniq()}-${uniq()}`, body = {}) =>
      api('post', '/orders/checkout', { addressId: addr.body.data.id, ...body }, { 'Idempotency-Key': key }),
  };
}

const pay = (orderId) => db.withTransaction((c) => orders.markPaid(c, orderId, { reference: 'TEST-PAYMENT' }));

let grocer;
let electronics;
let far;
beforeAll(async () => {
  grocer = await vendorAccount(app, { place: PLACES.westlands, name: `Checkout Grocer ${uniq()}` });
  electronics = await vendorAccount(app, { place: PLACES.nairobiCbd, name: `Checkout Electronics ${uniq()}` });
  far = await vendorAccount(app, { place: PLACES.nakuru, name: `Checkout Nakuru ${uniq()}` });
});

// -----------------------------------------------------------------------------
describe('route planning', () => {
  it('measures distances correctly (Nairobi CBD to Thika is about 40 km)', () => {
    expect(haversine(PLACES.nairobiCbd, PLACES.thika) / 1000).toBeGreaterThan(35);
    expect(haversine(PLACES.nairobiCbd, PLACES.thika) / 1000).toBeLessThan(45);
  });

  it('finds the shortest pickup order: farthest shop first, customer last', () => {
    const customer = { lat: -1.3, lng: 36.8 };
    const nearShop = { id: 'near', lat: -1.29, lng: 36.8 };
    const midShop = { id: 'mid', lat: -1.25, lng: 36.8 };
    const farShop = { id: 'far', lat: -1.2, lng: 36.8 };
    const route = planRoute([nearShop, farShop, midShop], customer, 1.3);
    expect(route.pickups.map((p) => p.id)).toEqual(['far', 'mid', 'near']);
    expect(route.distanceM).toBe(Math.round(route.straightLineM * 1.3));
  });
});

// -----------------------------------------------------------------------------
describe('checkout', () => {
  it('requires an Idempotency-Key and a verified email', async () => {
    const b = await buyer();
    const noKey = await b.api('post', '/orders/checkout', { addressId: b.addressId });
    expect(noKey.body.errorCode).toBe('IDEMPOTENCY_KEY_REQUIRED');

    await db.query('UPDATE users SET email_verified_at = NULL WHERE id = $1', [b.user.id]);
    expect((await b.checkout()).body.errorCode).toBe('EMAIL_NOT_VERIFIED');
  });

  it('refuses an empty cart', async () => {
    const b = await buyer();
    expect((await b.checkout()).body.errorCode).toBe('CART_EMPTY');
  });

  it('creates one order with a part per shop, planned pickups, reserved stock and frozen rates', async () => {
    const b = await buyer();
    const sukuma = await createProduct(db, grocer.shop.id, { priceCents: 3000, stock: 10 });
    const charger = await createProduct(db, electronics.shop.id, {
      priceCents: 150_000,
      stock: 5,
      categorySlug: 'electronics',
    });
    await b.add(sukuma.id, 4);
    await b.add(charger.id, 1);

    const quote = await b.api('post', '/orders/quote', { addressId: b.addressId });
    const res = await b.checkout();
    expect(res.status).toBe(201);
    const order = res.body.data;

    expect(order.orderNumber).toMatch(/^AFC-\d{4}-[0-9A-Z]{6}$/);
    expect(order).toMatchObject({ status: 'PENDING_PAYMENT', paymentStatus: 'PENDING', customerMayCancel: true });
    expect(order.totals).toMatchObject({ itemsSubtotalCents: 4 * 3000 + 150_000, serviceFeeCents: 0 });
    expect(order.totals.totalCents).toBe(order.totals.itemsSubtotalCents + order.totals.deliveryFeeCents);
    expect(order.totals.deliveryFeeCents % 100).toBe(0); // whole shillings for M-Pesa
    // The quote shown before checkout is exactly what was charged.
    expect(quote.body.data).toMatchObject({
      totalCents: order.totals.totalCents,
      deliveryFeeCents: order.totals.deliveryFeeCents,
    });

    // Delivery fee follows the pricing rules in force: base for the first km, per km after,
    // per extra shop, limits, rounded to the nearest KSh 10.
    const { config: cfg, version } = await pricingRules.inForce();
    const km = order.delivery.distanceKm;
    const expected = pricingRules.deliveryFee(cfg, km, 2);
    expect(Math.abs(order.totals.deliveryFeeCents - expected)).toBeLessThanOrEqual(cfg.delivery.roundToCents); // km shown rounded to 0.1
    expect(order.totals.deliveryFeeCents % cfg.delivery.roundToCents).toBe(0);

    expect(order.shops.map((p) => p.status)).toEqual(['PENDING', 'PENDING']);
    expect(order.delivery.stops.map((st) => st.type)).toEqual(['PICKUP', 'PICKUP', 'DROPOFF']);

    const { rows: stock } = await db.query('SELECT id, stock_qty, reserved_qty FROM products WHERE id = ANY($1)', [
      [sukuma.id, charger.id],
    ]);
    expect(Object.fromEntries(stock.map((r) => [r.id, [r.stock_qty, r.reserved_qty]]))).toEqual({
      [sukuma.id]: [10, 4],
      [charger.id]: [5, 1],
    });

    const { rows: parts } = await db.query(
      'SELECT commission_bps, commission_cents, vendor_payout_cents, subtotal_cents FROM order_vendors WHERE order_id = $1',
      [order.id],
    );
    // Per shop part: 10% up to KSh 999, 8.7% above (KSh 120 of sukuma; a KSh 1,500 charger).
    for (const p of parts) {
      const bps = p.subtotal_cents <= 99_900 ? 1000 : 870;
      expect(p.commission_bps).toBe(bps);
      expect(p.commission_cents).toBe(Math.round((p.subtotal_cents * bps) / 10_000));
      expect(p.vendor_payout_cents).toBe(p.subtotal_cents - p.commission_cents);
    }
    const { rows: snap } = await db.query('SELECT settings_snapshot, pricing_version FROM orders WHERE id = $1', [
      order.id,
    ]);
    expect(snap[0].pricing_version).toBe(version);
    expect(snap[0].settings_snapshot).toMatchObject({ pricingVersion: version, pricingRules: cfg });

    expect((await b.api('get', '/cart')).body.data.shops).toEqual([]);
    expect(order.timeline).toEqual([expect.objectContaining({ status: 'PENDING_PAYMENT', by: 'CUSTOMER' })]);
  });

  it('never creates two orders from one tap, even when the request is retried', async () => {
    const b = await buyer();
    await b.add((await createProduct(db, grocer.shop.id)).id, 1);
    const key = `double-tap-${uniq()}`;

    const first = await b.checkout(key);
    const retry = await b.checkout(key);
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.body.data.id).toBe(first.body.data.id);
    const { rows } = await db.query('SELECT count(*) AS n FROM orders WHERE customer_id = $1', [b.user.id]);
    expect(rows[0].n).toBe(1);

    const otherBody = await b.checkout(key, { deliveryInstructions: 'Call me at the gate' });
    expect(otherBody.body.errorCode).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('refuses a cart with a shop outside the radius, listing the problem', async () => {
    const b = await buyer();
    await b.add((await createProduct(db, grocer.shop.id)).id, 1);
    await b.add((await createProduct(db, far.shop.id)).id, 1);
    const res = await b.checkout();
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe('CART_NOT_READY');
    expect(res.body.details.problems).toEqual([
      expect.objectContaining({ shopId: far.shop.id, problem: 'OUTSIDE_RADIUS' }),
    ]);
  });

  it('refuses when stock ran out after adding to the cart (someone else bought it)', async () => {
    const b = await buyer();
    const p = await createProduct(db, grocer.shop.id, { stock: 5 });
    await b.add(p.id, 5);
    await db.query('UPDATE products SET reserved_qty = 3 WHERE id = $1', [p.id]); // another customer's unpaid order
    const res = await b.checkout();
    expect(res.body.details.problems).toEqual([
      expect.objectContaining({ productId: p.id, problem: 'INSUFFICIENT_STOCK', availableQuantity: 2 }),
    ]);
    await db.query('UPDATE products SET reserved_qty = 0 WHERE id = $1', [p.id]);
  });

  it('keeps the commission rate of existing orders when the Super Admin changes it (rule 13)', async () => {
    const b = await buyer();
    await b.add((await createProduct(db, grocer.shop.id, { priceCents: 100_000 })).id, 1);
    const before = (await b.checkout()).body.data;
    const restore = await usePricing((cfg) => {
      cfg.vendorCommission.brackets = [{ upToCents: null, bps: 1500 }];
    });
    try {
      const { rows } = await db.query(
        'SELECT commission_bps, commission_cents FROM order_vendors WHERE order_id = $1',
        [before.id],
      );
      expect(rows[0]).toEqual({ commission_bps: 870, commission_cents: 8_700 }); // KSh 1,000 is above KSh 999: 8.7%

      await b.add((await createProduct(db, grocer.shop.id, { priceCents: 100_000 })).id, 1);
      const after = (await b.checkout()).body.data;
      const { rows: newRows } = await db.query('SELECT commission_bps FROM order_vendors WHERE order_id = $1', [
        after.id,
      ]);
      expect(newRows[0].commission_bps).toBe(1500);
    } finally {
      await restore();
    }
  });

  it('applies category commission overrides item by item', async () => {
    const { rows } = await db.query(`SELECT id FROM categories WHERE slug = 'electronics'`);
    await db.query('UPDATE categories SET commission_bps = 500 WHERE id = $1', [rows[0].id]);
    try {
      const b = await buyer();
      await b.add(
        (await createProduct(db, electronics.shop.id, { priceCents: 100_000, categorySlug: 'electronics' })).id,
        1,
      );
      await b.add(
        (await createProduct(db, electronics.shop.id, { priceCents: 100_000, categorySlug: 'groceries' })).id,
        1,
      );
      const order = (await b.checkout()).body.data;
      const { rows: part } = await db.query(
        'SELECT commission_cents, commission_bps FROM order_vendors WHERE order_id = $1',
        [order.id],
      );
      expect(part[0]).toEqual({ commission_cents: 5_000 + 8_700, commission_bps: 685 }); // 5% + 8.7% (KSh 2,000 part) blended
    } finally {
      await db.query('UPDATE categories SET commission_bps = NULL WHERE id = $1', [rows[0].id]);
    }
  });

  it('refuses routes longer than the configured maximum', async () => {
    const b = await buyer();
    await b.add((await createProduct(db, grocer.shop.id)).id, 1);
    try {
      await setSetting('delivery.max_route_km', 5);
      await b.add((await createProduct(db, electronics.shop.id)).id, 1);
      await db.query(
        `UPDATE shops SET location = ST_SetSRID(ST_MakePoint(36.95, -1.2), 4326)::geography WHERE id = $1`,
        [electronics.shop.id],
      );
      const res = await b.checkout();
      expect(res.body.errorCode).toBe('ROUTE_TOO_LONG');
    } finally {
      await db.query(`UPDATE shops SET location = ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography WHERE id = $1`, [
        electronics.shop.id,
        PLACES.nairobiCbd.lng,
        PLACES.nairobiCbd.lat,
      ]);
      await setSetting('delivery.max_route_km', 60);
    }
  });
});

// -----------------------------------------------------------------------------
describe('order lifecycle before delivery', () => {
  async function paidTwoShopOrder() {
    const b = await buyer();
    const g = await createProduct(db, grocer.shop.id, { stock: 3, priceCents: 5000 });
    const e = await createProduct(db, electronics.shop.id, { stock: 10, priceCents: 20_000 });
    await b.add(g.id, 3);
    await b.add(e.id, 1);
    const order = (await b.checkout()).body.data;
    const part = (vendor) => order.shops.find((s) => s.shop.id === vendor.shop.id).orderVendorId;
    return { b, order, g, e, grocerPart: part(grocer), electronicsPart: part(electronics) };
  }
  const vendorApi = (vendor, method, url, body = {}) =>
    request(app)[method](`/api/v1/vendors/me${url}`).set(bearer(vendor.token)).send(body);

  it('keeps unpaid orders away from vendors', async () => {
    const { grocerPart } = await paidTwoShopOrder();
    expect((await vendorApi(grocer, 'get', `/orders/${grocerPart}`)).status).toBe(404);
    const list = await vendorApi(grocer, 'get', '/orders');
    expect(list.body.data.map((o) => o.orderVendorId)).not.toContain(grocerPart);
  });

  it('on payment: stock is sold, shops are notified with a deadline, sold-out products go out of stock', async () => {
    const { order, g, grocerPart } = await paidTwoShopOrder();
    expect(await pay(order.id)).toBe(true);
    expect(await pay(order.id)).toBe(false); // a duplicate confirmation changes nothing

    const { rows } = await db.query('SELECT stock_qty, reserved_qty, status FROM products WHERE id = $1', [g.id]);
    expect(rows[0]).toEqual({ stock_qty: 0, reserved_qty: 0, status: 'OUT_OF_STOCK' });

    const view = await vendorApi(grocer, 'get', `/orders/${grocerPart}`);
    expect(view.body.data).toMatchObject({
      status: 'PENDING',
      subtotalCents: 15_000,
      commissionCents: 1_500,
      payoutCents: 13_500,
    });
    expect(new Date(view.body.data.acceptDeadlineAt) > new Date()).toBe(true);
    // Privacy: the vendor sees a first name and an area, never the address or phone.
    expect(view.body.data.customer).toEqual({ firstName: 'Test', area: 'Nairobi' });

    const { rows: notes } = await db.query(`SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'NEW_ORDER'`, [
      grocer.userId,
    ]);
    expect(notes.length).toBeGreaterThan(0);
  });

  it('moves through accepted, preparing and ready, and the customer sees each step', async () => {
    const { b, order, grocerPart, electronicsPart } = await paidTwoShopOrder();
    await pay(order.id);

    await vendorApi(grocer, 'post', `/orders/${grocerPart}/accept`);
    expect((await b.api('get', `/orders/${order.id}`)).body.data.status).toBe('ORDER_CONFIRMED');
    await vendorApi(grocer, 'post', `/orders/${grocerPart}/preparing`);
    expect((await b.api('get', `/orders/${order.id}`)).body.data.status).toBe('VENDOR_PREPARING');
    await vendorApi(grocer, 'post', `/orders/${grocerPart}/ready`);
    expect((await b.api('get', `/orders/${order.id}`)).body.data.status).toBe('VENDOR_PREPARING'); // other shop not ready yet

    await vendorApi(electronics, 'post', `/orders/${electronicsPart}/accept`);
    await vendorApi(electronics, 'post', `/orders/${electronicsPart}/ready`);
    const done = (await b.api('get', `/orders/${order.id}`)).body.data;
    expect(done.status).toBe('READY_FOR_PICKUP');
    expect(done.timeline.map((t) => t.status)).toEqual([
      'PENDING_PAYMENT',
      'PAYMENT_CONFIRMED',
      'ORDER_CONFIRMED',
      'VENDOR_PREPARING',
      'READY_FOR_PICKUP',
    ]);
    expect(done.customerMayCancel).toBe(false);
  });

  it('enforces the workflow and keeps vendors to their own orders', async () => {
    const { order, grocerPart } = await paidTwoShopOrder();
    await pay(order.id);
    const skip = await vendorApi(grocer, 'post', `/orders/${grocerPart}/ready`);
    expect(skip.body.errorCode).toBe('INVALID_TRANSITION'); // must accept first
    expect((await vendorApi(electronics, 'post', `/orders/${grocerPart}/accept`)).status).toBe(404);
  });

  it('a shop declining returns its stock and skips its pickup; the rest of the order continues', async () => {
    const { b, order, g, grocerPart, electronicsPart } = await paidTwoShopOrder();
    await pay(order.id);
    const noReason = await vendorApi(grocer, 'post', `/orders/${grocerPart}/reject`);
    expect(noReason.status).toBe(422);
    await vendorApi(grocer, 'post', `/orders/${grocerPart}/reject`, { reason: 'Sukuma sold out this morning' });

    const { rows } = await db.query('SELECT stock_qty, status FROM products WHERE id = $1', [g.id]);
    expect(rows[0]).toEqual({ stock_qty: 3, status: 'ACTIVE' });
    const view = (await b.api('get', `/orders/${order.id}`)).body.data;
    expect(view.delivery.stops.find((st) => st.orderVendorId === grocerPart).status).toBe('SKIPPED');
    expect(view.shops.find((s) => s.orderVendorId === grocerPart)).toMatchObject({
      status: 'REJECTED',
      rejectionReason: 'Sukuma sold out this morning',
    });

    await vendorApi(electronics, 'post', `/orders/${electronicsPart}/accept`);
    await vendorApi(electronics, 'post', `/orders/${electronicsPart}/ready`);
    expect((await b.api('get', `/orders/${order.id}`)).body.data.status).toBe('READY_FOR_PICKUP');
  });

  it('is cancelled automatically when every shop declines', async () => {
    const { b, order, grocerPart, electronicsPart } = await paidTwoShopOrder();
    await pay(order.id);
    await vendorApi(grocer, 'post', `/orders/${grocerPart}/reject`, { reason: 'Closed for stock-taking' });
    await vendorApi(electronics, 'post', `/orders/${electronicsPart}/reject`, { reason: 'Item damaged' });
    const view = (await b.api('get', `/orders/${order.id}`)).body.data;
    expect(view.status).toBe('CANCELLED');
    expect(view.cancelledAt).not.toBeNull();
    expect(view.delivery.status).toBe('CANCELLED');
  });

  it('lets the customer cancel before any shop accepts, but not after', async () => {
    const unpaid = await paidTwoShopOrder();
    const c1 = await unpaid.b.api('post', `/orders/${unpaid.order.id}/cancel`, { reason: 'Changed my mind' });
    expect(c1.body.data.status).toBe('CANCELLED');
    const { rows } = await db.query('SELECT reserved_qty FROM products WHERE id = $1', [unpaid.g.id]);
    expect(rows[0].reserved_qty).toBe(0);

    const paid = await paidTwoShopOrder();
    await pay(paid.order.id);
    expect((await paid.b.api('post', `/orders/${paid.order.id}/cancel`, {})).body.data.status).toBe('CANCELLED');
    const { rows: stock } = await db.query('SELECT stock_qty FROM products WHERE id = $1', [paid.g.id]);
    expect(stock[0].stock_qty).toBe(3);

    const accepted = await paidTwoShopOrder();
    await pay(accepted.order.id);
    await vendorApi(grocer, 'post', `/orders/${accepted.grocerPart}/accept`);
    expect((await accepted.b.api('post', `/orders/${accepted.order.id}/cancel`, {})).body.errorCode).toBe(
      'ORDER_NOT_CANCELLABLE',
    );
  });

  it('fails unpaid orders after the payment window and releases their stock', async () => {
    const { order, g } = await paidTwoShopOrder();
    await db.query(`UPDATE orders SET payment_due_at = now() - interval '1 minute' WHERE id = $1`, [order.id]);
    expect(await orders.expireUnpaidOrders()).toBeGreaterThanOrEqual(1);
    const { rows } = await db.query(
      `SELECT o.status, o.payment_status, (SELECT reserved_qty FROM products WHERE id = $2) AS reserved FROM orders o WHERE o.id = $1`,
      [order.id, g.id],
    );
    expect(rows[0]).toEqual({ status: 'FAILED', payment_status: 'FAILED', reserved: 0 });
  });

  it('treats a shop that does not answer in time as declining', async () => {
    const { b, order, grocerPart } = await paidTwoShopOrder();
    await pay(order.id);
    await db.query(`UPDATE order_vendors SET accept_deadline_at = now() - interval '1 minute' WHERE id = $1`, [
      grocerPart,
    ]);
    expect(await orders.expireVendorAcceptance()).toBeGreaterThanOrEqual(1);
    const part = (await b.api('get', `/orders/${order.id}`)).body.data.shops.find(
      (s) => s.orderVendorId === grocerPart,
    );
    expect(part).toMatchObject({ status: 'REJECTED', rejectionReason: 'The shop did not respond in time' });
  });

  it("keeps each customer's orders private", async () => {
    const { order } = await paidTwoShopOrder();
    const other = await buyer();
    expect((await other.api('get', `/orders/${order.id}`)).status).toBe(404);
    expect((await other.api('post', `/orders/${order.id}/cancel`, {})).status).toBe(404);
  });

  it('lets an admin find and cancel an order, with an audit record', async () => {
    const admin = await adminLogin(app, { fullName: 'Ops Lead' });
    const { order, g } = await paidTwoShopOrder();
    await pay(order.id);

    const list = await request(app).get(`/api/v1/admin/orders?q=${order.orderNumber}`).set(bearer(admin.token));
    expect(list.body.data.map((o) => o.id)).toEqual([order.id]);
    const res = await request(app)
      .post(`/api/v1/admin/orders/${order.id}/cancel`)
      .set(bearer(admin.token))
      .send({ reason: 'Customer reported fraud on the account' });
    expect(res.body.data.status).toBe('CANCELLED');
    const { rows } = await db.query(
      `SELECT actor_name, reason, previous_value FROM audit_logs WHERE action = 'ORDER_CANCELLED' AND target_id = $1`,
      [order.id],
    );
    expect(rows[0]).toMatchObject({
      actor_name: 'Ops Lead',
      reason: 'Customer reported fraud on the account',
      previous_value: { status: 'PAYMENT_CONFIRMED' },
    });
    const { rows: stock } = await db.query('SELECT stock_qty FROM products WHERE id = $1', [g.id]);
    expect(stock[0].stock_qty).toBe(3);
  });

  it('never exposes the development payment simulator outside development', async () => {
    const { order } = await paidTwoShopOrder();
    const res = await request(app).post(`/api/v1/dev/orders/${order.id}/simulate-payment`);
    expect(res.status).toBe(404);
  });
});
