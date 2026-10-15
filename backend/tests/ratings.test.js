'use strict';

/**
 * Phase 11: ratings and reviews of shops and riders, tied to delivered orders,
 * once per order, with moderation.
 */

const db = require('../src/config/database');
const settings = require('../src/services/settings.service');
const { createApp } = require('../src/app');
const { PLACES, uniq } = require('./helpers/fixtures');
const { adminLogin, vendorAccount, verifiedCustomer } = require('./helpers/api');
const { flow, resetRiders } = require('./helpers/flow');

const app = createApp();
afterAll(() => db.close());

const shops = {};
const { call, paidOrder, deliver } = flow(app, shops);

let grocer;
let electronics;
let admin;
beforeAll(async () => {
  grocer = await vendorAccount(app, { place: PLACES.westlands, name: `Rating Grocer ${uniq()}` });
  electronics = await vendorAccount(app, { place: PLACES.nairobiCbd, name: `Rating Electronics ${uniq()}` });
  Object.assign(shops, { grocer, electronics });
  admin = await adminLogin(app, { role: 'SUPER_ADMIN', fullName: 'Achieng Moderator' });
});
beforeEach(resetRiders);

const slugOf = async (v) => (await db.query('SELECT slug FROM shops WHERE id = $1', [v.shop.id])).rows[0].slug;
const shopRating = async (v) =>
  (await db.query('SELECT rating_avg, rating_count FROM shops WHERE id = $1', [v.shop.id])).rows[0];
const rate = (o, body) => call(o.customer.token, 'post', `/orders/${o.order.id}/ratings`, body);

/** A delivered order (both shops), with its rider. */
async function deliveredOrder() {
  const o = await paidOrder();
  o.rider = await deliver(o);
  return o;
}

// -----------------------------------------------------------------------------
describe('rating a delivered order', () => {
  it('is not possible before delivery', async () => {
    const o = await paidOrder();
    const view = (await call(o.customer.token, 'get', `/orders/${o.order.id}/ratings`)).body.data;
    expect(view).toMatchObject({ canRate: false, shops: [], rider: null });
    const res = await rate(o, { shops: [{ shopId: grocer.shop.id, stars: 5 }] });
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe('RATING_NOT_ALLOWED');
  });

  it('rates every shop and the rider in one call, once, and updates their averages', async () => {
    const o = await deliveredOrder();
    const before = await shopRating(grocer);

    const view = (await call(o.customer.token, 'get', `/orders/${o.order.id}/ratings`)).body.data;
    expect(view.canRate).toBe(true);
    expect(view.shops.map((s) => s.shopId).sort()).toEqual([grocer.shop.id, electronics.shop.id].sort());
    expect(view.rider).toMatchObject({ name: 'Kamau N.', rating: null });

    const res = await rate(o, {
      shops: [
        { shopId: grocer.shop.id, stars: 5, review: '  Fresh sukuma wiki and quick service.  ' },
        { shopId: electronics.shop.id, stars: 3 },
      ],
      rider: { stars: 4, review: 'Polite and on time.' },
    });
    expect(res.status).toBe(201);
    // Shops and rider are rated; the products received can still be reviewed (UPDATE-10).
    expect(res.body.data.canRate).toBe(true);
    expect(res.body.data.products.every((p) => p.rating === null)).toBe(true);
    const g = res.body.data.shops.find((s) => s.shopId === grocer.shop.id);
    expect(g.rating).toMatchObject({
      stars: 5,
      review: 'Fresh sukuma wiki and quick service.',
      reviewStatus: 'VISIBLE',
    });
    expect(res.body.data.shops.find((s) => s.shopId === electronics.shop.id).rating).toMatchObject({
      stars: 3,
      review: null,
    });

    const after = await shopRating(grocer);
    expect(after.rating_count).toBe(before.rating_count + 1);
    const { rows: rider } = await db.query('SELECT rating_avg, rating_count FROM riders WHERE user_id = $1', [
      o.rider.userId,
    ]);
    expect(rider[0]).toMatchObject({ rating_avg: 4, rating_count: 1 });
    const { rows: notes } = await db.query(
      `SELECT user_id FROM notifications WHERE type = 'NEW_RATING' AND user_id = ANY($1::uuid[])`,
      [[grocer.userId, electronics.userId, o.rider.userId]],
    );
    expect(new Set(notes.map((n) => n.user_id)).size).toBe(3);

    // Once per order: a second attempt is refused.
    const again = await rate(o, { shops: [{ shopId: grocer.shop.id, stars: 1 }] });
    expect(again.status).toBe(409);
    expect(again.body.errorCode).toBe('ALREADY_RATED');
  });

  it('can be done in parts, but a request that repeats any rating saves nothing', async () => {
    const o = await deliveredOrder();
    expect((await rate(o, { shops: [{ shopId: grocer.shop.id, stars: 4 }] })).status).toBe(201);
    const mixed = await rate(o, {
      shops: [
        { shopId: grocer.shop.id, stars: 1 },
        { shopId: electronics.shop.id, stars: 5 },
      ],
    });
    expect(mixed.body.errorCode).toBe('ALREADY_RATED');
    expect(mixed.body.details.alreadyRated).toEqual([grocer.shop.name]);
    const { rows } = await db.query('SELECT count(*)::int AS n FROM ratings WHERE order_id = $1', [o.order.id]);
    expect(rows[0].n).toBe(1);

    // The rest can still be rated.
    expect((await rate(o, { shops: [{ shopId: electronics.shop.id, stars: 5 }], rider: { stars: 5 } })).status).toBe(
      201,
    );
  });

  it('cannot be submitted twice at the same moment', async () => {
    const o = await deliveredOrder();
    const body = { rider: { stars: 5 } };
    const results = await Promise.all([rate(o, body), rate(o, body)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('validates stars, shops and ownership', async () => {
    const o = await deliveredOrder();
    for (const stars of [0, 6, 2.5]) {
      expect((await rate(o, { rider: { stars } })).status).toBe(422);
    }
    expect((await rate(o, {})).status).toBe(422);
    const dup = await rate(o, {
      shops: [
        { shopId: grocer.shop.id, stars: 5 },
        { shopId: grocer.shop.id, stars: 4 },
      ],
    });
    expect(dup.status).toBe(422);
    const other = await vendorAccount(app, { place: PLACES.westlands, name: `Not In Order ${uniq()}` });
    expect((await rate(o, { shops: [{ shopId: other.shop.id, stars: 5 }] })).body.errorCode).toBe('RATING_NOT_ALLOWED');
    const stranger = await verifiedCustomer(app);
    const res = await call(stranger.token, 'post', `/orders/${o.order.id}/ratings`, { rider: { stars: 1 } });
    expect(res.status).toBe(404);
  });

  it('only covers shops that delivered', async () => {
    const o = await paidOrder();
    await call(electronics.token, 'post', `/vendors/me/orders/${o.electronicsPart}/reject`, {
      reason: 'Out of stock today',
    });
    await deliver(o, { only: [grocer] });
    const view = (await call(o.customer.token, 'get', `/orders/${o.order.id}/ratings`)).body.data;
    expect(view.shops.map((s) => s.shopId)).toEqual([grocer.shop.id]);
    expect((await rate(o, { shops: [{ shopId: electronics.shop.id, stars: 1 }] })).body.errorCode).toBe(
      'RATING_NOT_ALLOWED',
    );
  });

  it('closes after the configurable rating window', async () => {
    const o = await deliveredOrder();
    const days = await settings.get('ratings.window_days');
    await db.query(`UPDATE orders SET delivered_at = now() - make_interval(days => $2) WHERE id = $1`, [
      o.order.id,
      days + 1,
    ]);
    const res = await rate(o, { rider: { stars: 5 } });
    expect(res.body.errorCode).toBe('RATING_NOT_ALLOWED');
    expect(res.body.message).toContain(`${days} days`);
  });

  it('keeps ratings permanent: they cannot be changed or deleted, even directly in the database', async () => {
    const o = await deliveredOrder();
    await rate(o, { rider: { stars: 2 } });
    await expect(db.query('UPDATE ratings SET stars = 5 WHERE order_id = $1', [o.order.id])).rejects.toThrow();
    await expect(db.query('DELETE FROM ratings WHERE order_id = $1', [o.order.id])).rejects.toThrow();
  });
});

// -----------------------------------------------------------------------------
describe('what people see', () => {
  let flagged;
  let plain;
  beforeAll(async () => {
    plain = await deliveredOrder();
    await rate(plain, {
      shops: [{ shopId: grocer.shop.id, stars: 2, review: 'The tomatoes were bruised.' }],
      rider: { stars: 5, review: 'Excellent rider.' },
    });
    flagged = await deliveredOrder();
    const res = await rate(flagged, {
      shops: [{ shopId: grocer.shop.id, stars: 4, review: 'Good, but call me on 0712 345 678 for a deal' }],
    });
    expect(res.body.data.heldForModeration).toBe(true);
  });

  it("shows customers a shop's real average, star breakdown and visible reviews only", async () => {
    const customer = await verifiedCustomer(app);
    const res = await call(customer.token, 'get', `/vendors/${await slugOf(grocer)}/reviews`);
    expect(res.status).toBe(200);
    const { summary, items } = res.body.data;
    const { rows } = await db.query(
      'SELECT count(*)::int AS n, round(avg(stars), 2)::float8 AS avg FROM ratings WHERE shop_id = $1',
      [grocer.shop.id],
    );
    expect(summary.count).toBe(rows[0].n);
    expect(summary.average).toBe(rows[0].avg);
    expect(Object.values(summary.distribution).reduce((a, b) => a + b, 0)).toBe(rows[0].n);
    expect((await shopRating(grocer)).rating_avg).toBe(rows[0].avg);

    expect(items.map((i) => i.review)).toContain('The tomatoes were bruised.');
    expect(JSON.stringify(items)).not.toContain('0712'); // held for moderation
    expect(items[0]).toMatchObject({ reviewer: 'Test C.', verifiedOrder: true });
    expect(JSON.stringify(items)).not.toContain('Test Customer'); // never the full name

    const twos = (await call(customer.token, 'get', `/vendors/${await slugOf(grocer)}/reviews?stars=2`)).body.data;
    expect(twos.items.every((i) => i.stars === 2)).toBe(true);
  });

  it('lets moderators release an automatically held review (audited)', async () => {
    const list = (await call(admin.token, 'get', `/admin/ratings?status=FLAGGED&shopId=${grocer.shop.id}`)).body.data;
    const held = list.find((r) => r.orderId === flagged.order.id);
    expect(held.flag).toMatchObject({ automatic: true });

    const res = await call(admin.token, 'post', `/admin/reviews/${held.reviewId}/restore`, {
      reason: 'Number belongs to the shop; allowed',
    });
    expect(res.body.data.reviewStatus).toBe('VISIBLE');
    const { rows } = await db.query(
      `SELECT actor_user_id, reason FROM audit_logs WHERE action = 'REVIEW_RESTORED' AND target_id = $1`,
      [held.reviewId],
    );
    expect(rows[0]).toMatchObject({ actor_user_id: admin.id, reason: 'Number belongs to the shop; allowed' });
  });

  it('lets a vendor see their ratings and report a review; a hidden review keeps its stars', async () => {
    const mine = (await call(grocer.token, 'get', '/vendors/me/reviews')).body.data;
    const bad = mine.items.find((i) => i.orderNumber === plain.order.orderNumber);
    expect(bad).toMatchObject({ stars: 2, review: 'The tomatoes were bruised.', reviewer: 'Test C.' });

    // Another shop cannot report it.
    expect(
      (await call(electronics.token, 'post', `/vendors/me/reviews/${bad.reviewId}/flag`, { reason: 'Unfair review' }))
        .status,
    ).toBe(404);
    const flag = await call(grocer.token, 'post', `/vendors/me/reviews/${bad.reviewId}/flag`, {
      reason: 'The customer bought from another shop',
    });
    expect(flag.body.data.status).toBe('FLAGGED');
    expect(
      (await call(grocer.token, 'post', `/vendors/me/reviews/${bad.reviewId}/flag`, { reason: 'Again please' })).body
        .errorCode,
    ).toBe('INVALID_STATE');

    const before = await shopRating(grocer);
    const hide = await call(admin.token, 'post', `/admin/reviews/${bad.reviewId}/hide`, {
      reason: 'Not about this shop',
    });
    expect(hide.body.data).toMatchObject({ reviewStatus: 'HIDDEN', moderation: { reason: 'Not about this shop' } });
    expect(await shopRating(grocer)).toEqual(before); // stars still count

    const vendorView = (await call(grocer.token, 'get', '/vendors/me/reviews')).body.data.items.find(
      (i) => i.reviewId === bad.reviewId,
    );
    expect(vendorView).toMatchObject({ review: null, reviewStatus: 'HIDDEN', stars: 2 });
    const { rows } = await db.query(`SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'REVIEW_HIDDEN'`, [
      plain.customer.user.id,
    ]);
    expect(rows).toHaveLength(1);
    const { rows: audit } = await db.query(
      `SELECT 1 FROM audit_logs WHERE action = 'REVIEW_HIDDEN' AND target_id = $1`,
      [bad.reviewId],
    );
    expect(audit).toHaveLength(1);

    // Restoring brings the text back.
    await call(admin.token, 'post', `/admin/reviews/${bad.reviewId}/restore`, { reason: 'On reflection, fair' });
    const customer = await verifiedCustomer(app);
    const pub = (await call(customer.token, 'get', `/vendors/${await slugOf(grocer)}/reviews`)).body.data.items;
    expect(pub.map((i) => i.review)).toContain('The tomatoes were bruised.');
  });

  it('shows riders their ratings and lets them report a review', async () => {
    const rider = plain.rider;
    const mine = (await call(rider.token, 'get', '/riders/me/ratings')).body.data;
    expect(mine.summary).toMatchObject({ average: 5, count: 1 });
    expect(mine.items[0]).toMatchObject({ stars: 5, review: 'Excellent rider.' });
    const res = await call(rider.token, 'post', `/riders/me/reviews/${mine.items[0].reviewId}/flag`, {
      reason: 'Testing the report button',
    });
    expect(res.body.data.status).toBe('FLAGGED');
  });

  it('keeps moderation to admins with reviews.moderate', async () => {
    const list = await call(grocer.token, 'get', '/admin/ratings');
    expect(list.status).toBe(403);
  });
});
