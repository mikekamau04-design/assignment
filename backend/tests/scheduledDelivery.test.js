'use strict';

/**
 * UPDATE-8: scheduled delivery ("deliver tomorrow 10:00–11:00").
 */

const db = require('../src/config/database');
const dispatch = require('../src/services/dispatch.service');
const { createApp } = require('../src/app');
const { PLACES, uniq, createProduct } = require('./helpers/fixtures');
const { vendorAccount, verifiedCustomer, riderAccount } = require('./helpers/api');
const { flow, resetRiders, NEAR_WESTLANDS } = require('./helpers/flow');
const { payOrder } = require('./helpers/payments');

const app = createApp();
const shops = {};
const { call } = flow(app, shops);
const HOUR = 60 * 60 * 1000;

/** Opening hours 08:00–20:00 every day (Nairobi time). */
async function openDaily(shopId, opens = '08:00', closes = '20:00') {
  await db.query('DELETE FROM shop_operating_hours WHERE shop_id = $1', [shopId]);
  for (let d = 0; d < 7; d += 1) {
    await db.query(
      'INSERT INTO shop_operating_hours (shop_id, day_of_week, opens_at, closes_at) VALUES ($1, $2, $3, $4)',
      [shopId, d, opens, closes],
    );
  }
}
const nairobiHour = (iso) => new Date(new Date(iso).getTime() + 3 * HOUR).getUTCHours();

let shop;
let noHours;
beforeAll(async () => {
  shop = await vendorAccount(app, { place: PLACES.westlands, name: `Slot Grocer ${uniq()}` });
  noHours = await vendorAccount(app, { place: PLACES.westlands, name: `No Hours Kiosk ${uniq()}` });
  await openDaily(shop.shop.id);
  await db.query('DELETE FROM shop_operating_hours WHERE shop_id = $1', [noHours.shop.id]);
});
afterAll(() => db.close());
beforeEach(resetRiders);

async function customerWith(...vendors) {
  const c = await verifiedCustomer(app);
  for (const v of vendors) {
    await call(c.token, 'post', '/cart/items', { productId: (await createProduct(db, v.shop.id)).id, quantity: 1 });
  }
  return c;
}
const slotsFor = (c) => call(c.token, 'get', `/orders/delivery-slots?addressId=${c.addressId}`);
const checkout = (c, body = {}) =>
  call(c.token, 'post', '/orders/checkout', { addressId: c.addressId, ...body }, { 'Idempotency-Key': `k-${uniq()}` });

describe('delivery slots', () => {
  it('offers one-hour slots inside every shop’s hours, from 90 minutes to 7 days ahead', async () => {
    const c = await customerWith(shop);
    const res = await slotsFor(c);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ maxDays: 7, minLeadMinutes: 90, shopsWithoutHours: [] });
    const slots = res.body.data.days.flatMap((d) => d.slots);
    expect(slots.length).toBeGreaterThan(50); // about 12 a day for a week
    for (const s of slots) {
      expect(new Date(s.end) - new Date(s.start)).toBe(HOUR);
      expect(nairobiHour(s.start)).toBeGreaterThanOrEqual(8);
      expect(nairobiHour(s.start)).toBeLessThanOrEqual(19); // open for the whole hour: 19:00–20:00 is the last
    }
    expect(new Date(slots[0].start).getTime()).toBeGreaterThanOrEqual(Date.now() + 90 * 60 * 1000);
    expect(new Date(slots.at(-1).start).getTime()).toBeLessThanOrEqual(Date.now() + 7 * 24 * HOUR);
  });

  it('a shop without opening hours only takes orders for now', async () => {
    const c = await customerWith(shop, noHours);
    const res = await slotsFor(c);
    expect(res.body.data.days).toEqual([]);
    expect(res.body.data.shopsWithoutHours).toEqual([{ shopId: noHours.shop.id, name: noHours.shop.name }]);
  });
});

describe('ordering for later', () => {
  it('schedules the order; the shop can accept until just before the slot; no rider is sent early', async () => {
    const c = await customerWith(shop);
    const slots = (await slotsFor(c)).body.data.days.flatMap((d) => d.slots);
    const slot = slots.find((s) => new Date(s.start).getTime() > Date.now() + 24 * HOUR) || slots.at(-1);

    const quote = await call(c.token, 'post', '/orders/quote', { addressId: c.addressId, deliverAt: slot.start });
    expect(quote.body.data.scheduledFor).toBe(slot.start);
    const res = await checkout(c, { deliverAt: slot.start });
    expect(res.status).toBe(201);
    expect(res.body.data.scheduledFor).toBe(slot.start);

    await payOrder(app, c.token, res.body.data.id);
    const part = res.body.data.shops[0].orderVendorId;
    const { rows } = await db.query('SELECT accept_deadline_at FROM order_vendors WHERE id = $1', [part]);
    expect(new Date(rows[0].accept_deadline_at).getTime()).toBe(new Date(slot.start).getTime() - 15 * 60 * 1000);
    const { rows: told } = await db.query(
      `SELECT body FROM notifications WHERE user_id = $1 AND type = 'NEW_ORDER' ORDER BY created_at DESC LIMIT 1`,
      [shop.userId],
    );
    expect(told[0].body).toMatch(/to deliver \w{3} \d+ \w{3}, \d\d:00–\d\d:00\. Accept by \d\d:\d\d/);
    const seen = await call(shop.token, 'get', `/vendors/me/orders/${part}`);
    expect(seen.body.data.scheduledFor).toBe(slot.start);

    // The shop accepts now. The dispatch job does not send for it, and no "no rider" alarm is raised.
    // (The job runs before our rider is online: it also offers deliveries other tests left waiting.)
    await call(shop.token, 'post', `/vendors/me/orders/${part}/accept`, {});
    const { rows: d } = await db.query('SELECT id FROM deliveries WHERE order_id = $1', [res.body.data.id]);
    await dispatch.dispatchPending({ alertAfterMinutes: 0 });
    expect(
      (
        await db.query(
          `SELECT count(*)::int AS n FROM notifications WHERE type = 'NO_RIDER_AVAILABLE' AND data->>'deliveryId' = $1`,
          [d[0].id],
        )
      ).rows[0].n,
    ).toBe(0);

    // A rider nearby is online, but is not asked until 45 minutes before the slot.
    const rider = await riderAccount(app, { place: NEAR_WESTLANDS, fullName: 'Early Rider' });
    expect(await dispatch.offerNext(d[0].id)).toBeNull();
    expect(
      (await db.query('SELECT count(*)::int AS n FROM rider_assignments WHERE delivery_id = $1', [d[0].id])).rows[0].n,
    ).toBe(0);

    // The slot comes near: now a rider is asked.
    await db.query(`UPDATE orders SET scheduled_for = now() + interval '30 minutes' WHERE id = $1`, [res.body.data.id]);
    // (Riders whose last position is older than a few minutes are not asked: keep this one fresh on a slow machine.)
    await db.query('UPDATE rider_locations SET recorded_at = now() WHERE rider_id = $1', [rider.userId]);
    expect(await dispatch.offerNext(d[0].id)).toBe(rider.userId);
  });

  it('a shop closed right now can still take an order scheduled for when it is open', async () => {
    await db.query('UPDATE shops SET is_open = false WHERE id = $1', [shop.shop.id]);
    try {
      const c = await customerWith(shop);
      const cart = await call(c.token, 'get', `/cart?addressId=${c.addressId}`);
      expect(cart.body.data.summary).toMatchObject({ canCheckout: false, canSchedule: true });
      expect((await checkout(c)).body.errorCode).toBe('CART_NOT_READY'); // not for now
      const slot = (await slotsFor(c)).body.data.days[0].slots[0];
      const res = await checkout(c, { deliverAt: slot.start });
      expect(res.status).toBe(201);
    } finally {
      await db.query('UPDATE shops SET is_open = true WHERE id = $1', [shop.shop.id]);
    }
  });

  it('refuses a time that is not a free slot', async () => {
    const c = await customerWith(shop);
    const slot = (await slotsFor(c)).body.data.days[0].slots[0];
    const offHour = new Date(new Date(slot.start).getTime() + 30 * 60 * 1000).toISOString();
    expect((await checkout(c, { deliverAt: offHour })).body).toMatchObject({
      errorCode: 'SLOT_UNAVAILABLE',
      message: 'Delivery slots start on the hour.',
    });

    // 03:00 Nairobi time tomorrow: the shop is closed.
    const tomorrow = new Date(Date.now() + 24 * HOUR);
    const night = new Date(
      Date.UTC(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth(), tomorrow.getUTCDate(), 0),
    ).toISOString();
    expect((await checkout(c, { deliverAt: night })).body.errorCode).toBe('SLOT_UNAVAILABLE');

    const mixed = await customerWith(shop, noHours);
    expect((await checkout(mixed, { deliverAt: slot.start })).body.message).toContain('only takes orders for now');
  });
});
