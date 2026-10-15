'use strict';

/**
 * UPDATE-7: promo codes. AfriCart codes (AfriCart pays) and shop codes (the shop pays).
 */

const db = require('../src/config/database');
const settlement = require('../src/services/settlement.service');
const { createApp } = require('../src/app');
const { PLACES, uniq, createProduct } = require('./helpers/fixtures');
const { adminLogin, vendorAccount, verifiedCustomer } = require('./helpers/api');
const { flow, resetRiders } = require('./helpers/flow');
const { payOrder, ledgerTotal, orderNet } = require('./helpers/payments');

const app = createApp();
const shops = {};
const { call, deliver } = flow(app, shops);

let admin;
beforeAll(async () => {
  shops.grocer = await vendorAccount(app, { place: PLACES.westlands, name: `Promo Grocer ${uniq()}` });
  shops.electronics = await vendorAccount(app, { place: PLACES.nairobiCbd, name: `Promo Electronics ${uniq()}` });
  admin = await adminLogin(app, { role: 'ADMIN', fullName: 'Njeri Marketing' });
});
afterAll(() => db.close());
beforeEach(resetRiders);

const code = (prefix) =>
  `${prefix}${uniq()
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(-8)}`
    .toUpperCase()
    .slice(0, 20);
const africartCode = async (body) => {
  const res = await call(admin.token, 'post', '/admin/promotions', { code: code('AC'), ...body });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.data;
};
const shopCode = async (vendor, body) => {
  const res = await call(vendor.token, 'post', '/vendors/me/promo-codes', { code: code('SC'), ...body });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.data;
};

/** A customer with KES 400 from the grocer (2 x 200) and KES 100 from the electronics shop. */
async function cartFor(customer = null) {
  const c = customer || (await verifiedCustomer(app));
  await call(c.token, 'post', '/cart/items', {
    productId: (await createProduct(db, shops.grocer.shop.id, { priceCents: 20_000 })).id,
    quantity: 2,
  });
  await call(c.token, 'post', '/cart/items', {
    productId: (await createProduct(db, shops.electronics.shop.id, { priceCents: 10_000 })).id,
    quantity: 1,
  });
  return c;
}
const quote = (c, promoCode) =>
  call(c.token, 'post', '/orders/quote', { addressId: c.addressId, ...(promoCode ? { promoCode } : {}) });
async function placeOrder(c, promoCode) {
  const res = await call(
    c.token,
    'post',
    '/orders/checkout',
    { addressId: c.addressId, ...(promoCode ? { promoCode } : {}) },
    { 'Idempotency-Key': `k-${uniq()}` },
  );
  if (res.status !== 201) return { res };
  const order = res.body.data;
  const partOf = (v) => order.shops.find((s) => s.shop.id === v.shop.id).orderVendorId;
  return { res, customer: c, order, grocerPart: partOf(shops.grocer), electronicsPart: partOf(shops.electronics) };
}
const parts = async (orderId) =>
  Object.fromEntries(
    (await db.query('SELECT * FROM order_vendors WHERE order_id = $1', [orderId])).rows.map((p) => [p.shop_id, p]),
  );

describe('AfriCart promo codes (AfriCart pays)', () => {
  it('takes 10% off the items, and vendors are paid exactly as without it', async () => {
    const promo = await africartCode({ percent: 10, maxDiscountCents: 100_000, description: 'Launch week' });
    expect(promo).toMatchObject({ fundedBy: 'AFRICART', summary: '10% off (up to KES 1,000)', isActive: true });

    const c = await cartFor();
    const q = await quote(c, promo.code.toLowerCase()); // case does not matter
    expect(q.status).toBe(200);
    expect(q.body.data).toMatchObject({
      itemsSubtotalCents: 50_000,
      discountCents: 5_000,
      promo: { code: promo.code },
    });
    expect(q.body.data.totalCents).toBe(50_000 + q.body.data.deliveryFeeCents + q.body.data.serviceFeeCents - 5_000);

    const before = await ledgerTotal();
    const o = await placeOrder(c, promo.code);
    expect(o.order.totals).toMatchObject({ discountCents: 5_000, totalCents: q.body.data.totalCents });
    const p = await parts(o.order.id);
    // Spread over the parts by their size: 400 -> 40, 100 -> 10.
    expect(p[shops.grocer.shop.id]).toMatchObject({ platform_discount_cents: 4_000, shop_discount_cents: 0 });
    expect(p[shops.electronics.shop.id]).toMatchObject({ platform_discount_cents: 1_000, shop_discount_cents: 0 });
    const payoutOf = (byShop) =>
      Object.fromEntries(Object.entries(byShop).map(([id, x]) => [id, x.vendor_payout_cents]));
    const payoutsWithout = payoutOf(p);

    await payOrder(app, c.token, o.order.id);
    const { rows } = await db.query('SELECT id FROM deliveries WHERE order_id = $1', [o.order.id]);
    o.deliveryId = rows[0].id;
    await deliver(o);

    // Vendors got their full payout; AfriCart's revenue paid the discount; escrow is empty.
    expect(payoutOf(await parts(o.order.id))).toEqual(payoutsWithout);
    expect(await orderNet(o.order.id, 'ORDER_ESCROW')).toBe(0);
    const { rows: promoLines } = await db.query(
      `SELECT t.direction, t.amount_cents FROM transactions t JOIN wallets w ON w.id = t.wallet_id
        WHERE t.order_id = $1 AND t.type = 'PROMO_DISCOUNT' AND w.owner_type = 'PLATFORM_REVENUE'`,
      [o.order.id],
    );
    expect(promoLines).toEqual([{ direction: 'DEBIT', amount_cents: 5_000 }]);
    expect(await ledgerTotal()).toBe(before);

    const detail = await call(c.token, 'get', `/orders/${o.order.id}`);
    expect(detail.body.data.promo).toEqual({ code: promo.code, fundedBy: 'AFRICART', discountCents: 5_000 });
  });

  it('a refunded part returns only what the customer paid for it', async () => {
    const promo = await africartCode({ amountCents: 10_000 });
    const c = await cartFor();
    const o = await placeOrder(c, promo.code);
    await payOrder(app, c.token, o.order.id);
    await call(shops.electronics.token, 'post', `/vendors/me/orders/${o.electronicsPart}/reject`, {
      reason: 'Out of stock',
    });
    await settlement.createDueRefunds();
    const { rows } = await db.query('SELECT amount_cents FROM refunds WHERE order_vendor_id = $1', [o.electronicsPart]);
    // KES 100 item with KES 20 of the KES 100 code on it (100/500 of it).
    expect(rows[0].amount_cents).toBe(8_000);
  });
});

describe('shop promo codes (the shop pays)', () => {
  it("discounts only that shop's items; its payout and AfriCart's commission are on the lower price", async () => {
    const promo = await shopCode(shops.grocer, { amountCents: 5_000, minOrderCents: 30_000 });
    expect(promo).toMatchObject({
      fundedBy: 'SHOP',
      shop: { id: shops.grocer.shop.id },
      summary: 'KES 50 off, on KES 300 or more',
    });

    const c = await cartFor();
    const plain = await placeOrder(await cartFor(), null); // the same order without the code, to compare
    const o = await placeOrder(c, promo.code);
    if (!o.order) throw new Error(JSON.stringify(o.res.body));
    expect(o.order.totals.discountCents).toBe(5_000);
    const [p, ref] = [await parts(o.order.id), await parts(plain.order.id)];
    const g = p[shops.grocer.shop.id];
    expect(g).toMatchObject({ shop_discount_cents: 5_000, platform_discount_cents: 0 });
    // Same commission rate, on KES 350 instead of 400.
    const before = ref[shops.grocer.shop.id];
    expect(g.commission_cents).toBe(Math.round((before.commission_cents * 35_000) / 40_000));
    expect(g.vendor_payout_cents).toBe(35_000 - g.commission_cents);
    // The other shop is untouched.
    expect(p[shops.electronics.shop.id].vendor_payout_cents).toBe(ref[shops.electronics.shop.id].vendor_payout_cents);

    // The vendor sees its discount on the order (once it is paid).
    await payOrder(app, c.token, o.order.id);
    const seen = await call(shops.grocer.token, 'get', `/vendors/me/orders/${o.grocerPart}`);
    expect(seen.body.data).toMatchObject({ shopDiscountCents: 5_000, payoutCents: g.vendor_payout_cents });
  });

  it('explains why a code does not apply', async () => {
    const only = await shopCode(shops.grocer, { percent: 20, minOrderCents: 100_000 });
    const c = await cartFor();
    const tooSmall = await quote(c, only.code);
    expect(tooSmall.status).toBe(422);
    expect(tooSmall.body).toMatchObject({
      errorCode: 'PROMO_INVALID',
      message: expect.stringContaining('Spend at least KES 1,000'),
    });

    const elsewhere = await shopCode(shops.grocer, { amountCents: 1_000 });
    const onlyElectronics = await verifiedCustomer(app);
    await call(onlyElectronics.token, 'post', '/cart/items', {
      productId: (await createProduct(db, shops.electronics.shop.id)).id,
      quantity: 1,
    });
    const wrongShop = await quote(onlyElectronics, elsewhere.code);
    expect(wrongShop.body.message).toContain('is only for');

    expect((await quote(c, 'NOSUCHCODE')).body.message).toBe('That code does not exist or has been stopped.');
  });

  it('vendors manage only their own codes', async () => {
    const mine = await shopCode(shops.grocer, { amountCents: 1_000 });
    const list = await call(shops.grocer.token, 'get', '/vendors/me/promo-codes');
    expect(list.body.data.map((p) => p.id)).toContain(mine.id);
    const other = await call(shops.electronics.token, 'patch', `/vendors/me/promo-codes/${mine.id}`, {
      isActive: false,
    });
    expect(other.status).toBe(404);
    const stop = await call(shops.grocer.token, 'patch', `/vendors/me/promo-codes/${mine.id}`, { isActive: false });
    expect(stop.body.data.isActive).toBe(false);
  });
});

describe('limits', () => {
  it('once per customer; a cancelled unpaid order gives the use back', async () => {
    const promo = await africartCode({ amountCents: 5_000 });
    const c = await cartFor();
    const first = await placeOrder(c, promo.code);
    await call(c.token, 'post', `/orders/${first.order.id}/cancel`, { reason: 'Changed my mind' });

    await cartFor(c);
    const again = await placeOrder(c, promo.code);
    expect(again.order.totals.discountCents).toBe(5_000);
    await cartFor(c);
    const third = await placeOrder(c, promo.code);
    expect(third.res.status).toBe(422);
    expect(third.res.body.message).toBe('You have already used that code.');
  });

  it('a limited number of uses, first orders only, start and end dates, and stopping a code', async () => {
    const limited = await africartCode({ amountCents: 1_000, maxUses: 1 });
    await placeOrder(await cartFor(), limited.code);
    expect((await quote(await cartFor(), limited.code)).body.message).toBe('That code has been used up.');

    const welcome = await africartCode({ amountCents: 1_000, firstOrderOnly: true });
    const regular = await cartFor();
    const paid = await placeOrder(regular, null);
    await payOrder(app, regular.token, paid.order.id);
    await cartFor(regular);
    expect((await quote(regular, welcome.code)).body.message).toBe('That code is for your first order only.');
    expect((await quote(await cartFor(), welcome.code)).status).toBe(200);

    const later = await africartCode({ amountCents: 1_000, startsAt: new Date(Date.now() + 86_400_000).toISOString() });
    expect((await quote(await cartFor(), later.code)).body.message).toBe('That code is not active yet.');

    const stopped = await africartCode({ amountCents: 1_000 });
    await call(admin.token, 'patch', `/admin/promotions/${stopped.id}`, { isActive: false });
    expect((await quote(await cartFor(), stopped.code)).body.message).toBe(
      'That code does not exist or has been stopped.',
    );
  });

  it('codes are unique, and only admins with the permission manage AfriCart codes', async () => {
    const taken = await africartCode({ amountCents: 1_000 });
    const dup = await call(shops.grocer.token, 'post', '/vendors/me/promo-codes', {
      code: taken.code.toLowerCase(),
      amountCents: 1_000,
    });
    expect(dup.status).toBe(409);

    const c = await verifiedCustomer(app);
    expect((await call(c.token, 'get', '/admin/promotions')).status).toBe(403);
    const list = await call(admin.token, 'get', '/admin/promotions?fundedBy=AFRICART');
    expect(list.body.data.find((p) => p.id === taken.id)).toMatchObject({ uses: 0, discountGivenCents: 0 });
    const both = await call(admin.token, 'get', `/admin/promotions?shopId=${shops.grocer.shop.id}`);
    expect(both.body.data.every((p) => p.fundedBy === 'SHOP')).toBe(true);
  });
});
