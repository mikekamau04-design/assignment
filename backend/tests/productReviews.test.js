'use strict';

/**
 * UPDATE-10: product reviews, by customers who received the product, within the rating window.
 */

const db = require('../src/config/database');
const { createApp } = require('../src/app');
const { PLACES, uniq } = require('./helpers/fixtures');
const { adminLogin, vendorAccount, verifiedCustomer } = require('./helpers/api');
const { flow, resetRiders } = require('./helpers/flow');

const app = createApp();
const shops = {};
const { call, paidOrder, deliver } = flow(app, shops);

let admin;
beforeAll(async () => {
  shops.grocer = await vendorAccount(app, { place: PLACES.westlands, name: `Review Grocer ${uniq()}` });
  shops.electronics = await vendorAccount(app, { place: PLACES.nairobiCbd, name: `Review Electronics ${uniq()}` });
  admin = await adminLogin(app, { role: 'ADMIN', fullName: 'Moderator Wambui' });
});
afterAll(() => db.close());
beforeEach(resetRiders);

/** A delivered order, with the ids of its two products (one per shop). */
async function deliveredOrder() {
  const o = await paidOrder();
  await deliver(o);
  const { rows } = await db.query(
    `SELECT DISTINCT oi.product_id, s.id AS shop_id FROM order_items oi JOIN order_vendors ov ON ov.id = oi.order_vendor_id
       JOIN shops s ON s.id = ov.shop_id WHERE ov.order_id = $1`,
    [o.order.id],
  );
  o.grocerProduct = rows.find((r) => r.shop_id === shops.grocer.shop.id).product_id;
  o.electronicsProduct = rows.find((r) => r.shop_id === shops.electronics.shop.id).product_id;
  return o;
}
const rate = (o, body) => call(o.customer.token, 'post', `/orders/${o.order.id}/ratings`, body);

describe('product reviews', () => {
  it('a customer reviews the products they received; the product shows its stars and reviews', async () => {
    const o = await deliveredOrder();
    const form = await call(o.customer.token, 'get', `/orders/${o.order.id}/ratings`);
    expect(form.body.data.products.map((p) => p.productId).sort()).toEqual(
      [o.grocerProduct, o.electronicsProduct].sort(),
    );
    expect(form.body.data.canRate).toBe(true);

    const res = await rate(o, {
      products: [
        { productId: o.grocerProduct, stars: 5, review: 'Fresh and well packed.' },
        { productId: o.electronicsProduct, stars: 3 },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.products.find((p) => p.productId === o.grocerProduct).rating).toMatchObject({
      stars: 5,
      review: 'Fresh and well packed.',
    });

    const product = await call(
      o.customer.token,
      'get',
      `/products/${o.grocerProduct}?addressId=${o.customer.addressId}`,
    );
    expect(product.body.data.rating).toEqual({ average: 5, count: 1 });
    const reviews = await call(o.customer.token, 'get', `/products/${o.grocerProduct}/reviews`);
    expect(reviews.body.data.summary).toMatchObject({ average: 5, count: 1 });
    expect(reviews.body.data.items).toEqual([
      expect.objectContaining({
        stars: 5,
        review: 'Fresh and well packed.',
        verifiedOrder: true,
        reviewer: expect.stringMatching(/\.$/),
      }),
    ]);

    // Once per order and product.
    const again = await rate(o, { products: [{ productId: o.grocerProduct, stars: 1 }] });
    expect(again.body.errorCode).toBe('ALREADY_RATED');

    // The shop sees reviews of its products, and can report one.
    const seen = await call(shops.grocer.token, 'get', '/vendors/me/reviews');
    const mine = seen.body.data.items.find((r) => r.product && r.product.id === o.grocerProduct);
    expect(mine).toMatchObject({ stars: 5, review: 'Fresh and well packed.', product: { id: o.grocerProduct } });
    const report = await call(shops.grocer.token, 'post', `/vendors/me/reviews/${mine.reviewId}/flag`, {
      reason: 'This is about another shop',
    });
    expect(report.body.data.status).toBe('FLAGGED');
    // ...but not reviews of another shop's products.
    const other = (await call(shops.grocer.token, 'get', '/vendors/me/reviews')).body.data.items;
    expect(other.some((r) => r.product && r.product.id === o.electronicsProduct)).toBe(false);
  });

  it('only products from this order, only after delivery, only within the rating window', async () => {
    const o = await deliveredOrder();
    const stranger = await deliveredOrder();
    const notMine = await rate(o, { products: [{ productId: stranger.grocerProduct, stars: 4 }] });
    // (Every test order uses fresh products, so the other order's product was not in this one.)
    expect(notMine.body.errorCode).toBe('RATING_NOT_ALLOWED');

    const undelivered = await paidOrder();
    const { rows } = await db.query(
      `SELECT oi.product_id FROM order_items oi JOIN order_vendors ov ON ov.id = oi.order_vendor_id WHERE ov.order_id = $1 LIMIT 1`,
      [undelivered.order.id],
    );
    const early = await call(undelivered.customer.token, 'post', `/orders/${undelivered.order.id}/ratings`, {
      products: [{ productId: rows[0].product_id, stars: 4 }],
    });
    expect(early.body.errorCode).toBe('RATING_NOT_ALLOWED');

    await db.query(`UPDATE orders SET delivered_at = now() - interval '31 days' WHERE id = $1`, [o.order.id]);
    const late = await rate(o, { products: [{ productId: o.grocerProduct, stars: 4 }] });
    expect(late.body.message).toContain('up to 30 days after delivery');
  });

  it('admins find product reviews and can hide one; the stars still count', async () => {
    const o = await deliveredOrder();
    await rate(o, {
      products: [{ productId: o.grocerProduct, stars: 2, review: 'Call me on 0712 345 678 for a better deal' }],
    });
    // Contact details: held for moderation automatically.
    const list = await call(admin.token, 'get', `/admin/ratings?target=PRODUCT&status=FLAGGED`);
    const held = list.body.data.find((r) => r.target.id === o.grocerProduct);
    expect(held).toMatchObject({ target: { type: 'PRODUCT' }, reviewStatus: 'FLAGGED' });
    const hidden = await call(admin.token, 'post', `/admin/reviews/${held.reviewId}/hide`, {
      reason: 'Contact details',
    });
    expect(hidden.body.data.reviewStatus).toBe('HIDDEN');
    const visible = await call(o.customer.token, 'get', `/products/${o.grocerProduct}/reviews`);
    expect(visible.body.data.items).toEqual([]);
    expect(visible.body.data.summary).toMatchObject({ average: 2, count: 1 });
  });
});
