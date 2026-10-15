'use strict';

/**
 * Phase 9: rider dispatch, the multi-stop delivery, hand-over codes, customer
 * tracking and admin reassignment.
 */

const request = require('supertest');
const db = require('../src/config/database');
const dispatch = require('../src/services/dispatch.service');
const { createApp } = require('../src/app');
const { PLACES, uniq, createProduct } = require('./helpers/fixtures');
const { bearer, adminLogin, vendorAccount, riderAccount, verifiedCustomer } = require('./helpers/api');
const { payOrder } = require('./helpers/payments');

const app = createApp();
afterAll(() => db.close());

const NEAR_WESTLANDS = { lat: -1.2656, lng: 36.8085 };
const FARTHER = { lat: -1.3, lng: 36.85 };

let grocer;
let electronics;
let admin;
beforeAll(async () => {
  grocer = await vendorAccount(app, { place: PLACES.westlands, name: `Delivery Grocer ${uniq()}` });
  electronics = await vendorAccount(app, { place: PLACES.nairobiCbd, name: `Delivery Electronics ${uniq()}` });
  admin = await adminLogin(app, { role: 'SUPER_ADMIN', fullName: 'Dispatch Lead' });
});

// Every test starts with no online riders, so offers go only to the riders it creates.
beforeEach(async () => {
  await db.query(`UPDATE rider_assignments SET status = 'EXPIRED', ended_at = now() WHERE status = 'OFFERED'`);
  await db.query(`UPDATE riders SET availability = 'OFFLINE' WHERE availability = 'ONLINE'`);
});

const call = (token, method, url, body) => request(app)[method](`/api/v1${url}`).set(bearer(token)).send(body);

/** A paid order with items from the grocer (Westlands) and electronics shop (CBD). */
async function paidOrder() {
  const customer = await verifiedCustomer(app);
  await call(customer.token, 'post', '/cart/items', {
    productId: (await createProduct(db, grocer.shop.id)).id,
    quantity: 2,
  });
  await call(customer.token, 'post', '/cart/items', {
    productId: (await createProduct(db, electronics.shop.id)).id,
    quantity: 1,
  });
  const res = await request(app)
    .post('/api/v1/orders/checkout')
    .set({ ...bearer(customer.token), 'Idempotency-Key': `k-${uniq()}-${uniq()}` })
    .send({ addressId: customer.addressId });
  const order = res.body.data;
  await payOrder(app, customer.token, order.id);
  const partOf = (v) => order.shops.find((s) => s.shop.id === v.shop.id).orderVendorId;
  const { rows } = await db.query('SELECT id FROM deliveries WHERE order_id = $1', [order.id]);
  return { customer, order, deliveryId: rows[0].id, grocerPart: partOf(grocer), electronicsPart: partOf(electronics) };
}

async function acceptBothShops(o) {
  await call(grocer.token, 'post', `/vendors/me/orders/${o.grocerPart}/accept`, {});
  await call(electronics.token, 'post', `/vendors/me/orders/${o.electronicsPart}/accept`, {});
}

/** Waits for the offer (dispatch also runs in the background after a shop accepts). */
async function offerFor(rider, deliveryId) {
  for (let i = 0; i < 20; i += 1) {
    const res = await call(rider.token, 'get', '/deliveries/offer');
    if (res.body.data && res.body.data.deliveryId === deliveryId) return res.body.data;
    await dispatch.offerNext(deliveryId);
  }
  return null;
}

/** A paid order, both shops accepted, assigned to a fresh rider near Westlands. */
async function assignedOrder() {
  const o = await paidOrder();
  const rider = await riderAccount(app, { place: NEAR_WESTLANDS, fullName: 'Otieno Ouma' });
  await acceptBothShops(o);
  const offer = await offerFor(rider, o.deliveryId);
  await call(rider.token, 'post', `/deliveries/offers/${offer.offerId}/accept`, {});
  return { ...o, rider };
}

const orderStatus = async (o) => (await call(o.customer.token, 'get', `/orders/${o.order.id}`)).body.data;
const vendorView = async (vendor, part) => (await call(vendor.token, 'get', `/vendors/me/orders/${part}`)).body.data;

// -----------------------------------------------------------------------------
describe('dispatch', () => {
  it('offers the delivery to the nearest available rider once a shop accepts, without revealing the address', async () => {
    const o = await paidOrder();
    const near = await riderAccount(app, { place: NEAR_WESTLANDS });
    const far = await riderAccount(app, { place: FARTHER });
    await call(grocer.token, 'post', `/vendors/me/orders/${o.grocerPart}/accept`, {});

    const offer = await offerFor(near, o.deliveryId);
    expect(offer).toMatchObject({ orderNumber: o.order.orderNumber, dropoffArea: 'Nairobi' });
    expect(offer.pickups).toHaveLength(2);
    expect(offer.earningCents).toBeGreaterThan(0);
    expect(JSON.stringify(offer)).not.toContain('Kenyatta Avenue');
    expect((await call(far.token, 'get', '/deliveries/offer')).body.data).toBeNull();
  });

  it('passes a declined or expired offer on, never back to a rider who said no', async () => {
    const o = await paidOrder();
    const first = await riderAccount(app, { place: NEAR_WESTLANDS });
    const second = await riderAccount(app, { place: FARTHER });
    await acceptBothShops(o);

    const offer1 = await offerFor(first, o.deliveryId);
    await call(first.token, 'post', `/deliveries/offers/${offer1.offerId}/decline`, { reason: 'Tyre puncture' });
    const offer2 = await offerFor(second, o.deliveryId);
    expect(offer2).not.toBeNull();

    await db.query(`UPDATE rider_assignments SET offer_expires_at = now() - interval '1 second' WHERE id = $1`, [
      offer2.offerId,
    ]);
    await dispatch.expireOffers();
    expect((await call(first.token, 'get', '/deliveries/offer')).body.data).toBeNull();
    const late = await call(second.token, 'post', `/deliveries/offers/${offer2.offerId}/accept`, {});
    expect(late.body.errorCode).toBe('OFFER_EXPIRED');
  });

  it('alerts admins when no rider is found', async () => {
    const o = await paidOrder();
    await acceptBothShops(o);
    await dispatch.dispatchPending({ alertAfterMinutes: 0 });
    const { rows } = await db.query(
      `SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'NO_RIDER_AVAILABLE' AND data->>'deliveryId' = $2`,
      [admin.id, o.deliveryId],
    );
    expect(rows).toHaveLength(1);
  });
});

// -----------------------------------------------------------------------------
describe('the delivery: one rider, every shop, then the customer', () => {
  it('runs end to end with pickup codes, a delivery PIN and live tracking', async () => {
    const o = await assignedOrder();
    const { rider } = o;

    // Assigned: the customer sees the rider, their live position, an ETA estimate and the PIN.
    expect((await orderStatus(o)).status).toBe('RIDER_ASSIGNED');
    const track = (await call(o.customer.token, 'get', `/orders/${o.order.id}/tracking`)).body.data;
    expect(track.rider).toMatchObject({ name: 'Otieno Ouma' });
    expect(track.riderLocation).toMatchObject({ lat: expect.any(Number), lng: expect.any(Number) });
    expect(track.eta).toMatchObject({ isEstimate: true });
    expect(track.deliveryPin).toMatch(/^\d{4}$/);
    // Map pins: each shop to collect from, and the customer's own address.
    expect(track.stops.every((st) => typeof st.location.lat === 'number' && typeof st.location.lng === 'number')).toBe(
      true,
    );
    expect(track.dropoff).toMatchObject({ lat: expect.any(Number), lng: expect.any(Number) });

    // Vendors see who is coming and the code the rider must type in.
    const gv = await vendorView(grocer, o.grocerPart);
    expect(gv.rider).toMatchObject({ name: 'Otieno Ouma' });
    expect(gv.pickupCode).toMatch(/^\d{4}$/);
    const ev = await vendorView(electronics, o.electronicsPart);

    // The rider does not yet see the customer's address.
    let cur = (await call(rider.token, 'get', '/deliveries/current')).body.data;
    expect(cur.orderId).toBe(o.order.id); // so the app can follow the order's live updates
    const drop = cur.stops.find((s) => s.type === 'DROPOFF');
    expect(drop).toMatchObject({ area: 'Nairobi', address: null, customer: null, location: null });
    const [first, second] = cur.stops.filter((s) => s.type === 'PICKUP');
    const codeFor = (stop) => (stop.shop.name === grocer.shop.name ? gv.pickupCode : ev.pickupCode);
    const partFor = (stop) =>
      stop.shop.name === grocer.shop.name ? [grocer, o.grocerPart] : [electronics, o.electronicsPart];

    await call(rider.token, 'post', `/deliveries/${o.deliveryId}/start`, {});
    expect((await orderStatus(o)).status).toBe('RIDER_GOING_TO_VENDOR');

    const early = await call(rider.token, 'post', `/deliveries/${o.deliveryId}/stops/${first.stopId}/picked-up`, {
      pickupCode: codeFor(first),
    });
    expect(early.body.errorCode).toBe('INVALID_STATE'); // must arrive first
    await call(rider.token, 'post', `/deliveries/${o.deliveryId}/stops/${first.stopId}/arrived`, {});
    expect((await orderStatus(o)).status).toBe('PICKING_UP');

    const notReady = await call(rider.token, 'post', `/deliveries/${o.deliveryId}/stops/${first.stopId}/picked-up`, {
      pickupCode: codeFor(first),
    });
    expect(notReady.body.errorCode).toBe('VENDOR_NOT_READY');
    const [v1, p1] = partFor(first);
    await call(v1.token, 'post', `/vendors/me/orders/${p1}/ready`, {});

    const wrong = await call(rider.token, 'post', `/deliveries/${o.deliveryId}/stops/${first.stopId}/picked-up`, {
      pickupCode: codeFor(first) === '0000' ? '1111' : '0000',
    });
    expect(wrong.body.errorCode).toBe('WRONG_CODE');
    await call(rider.token, 'post', `/deliveries/${o.deliveryId}/stops/${first.stopId}/picked-up`, {
      pickupCode: codeFor(first),
    });
    expect((await orderStatus(o)).status).toBe('RIDER_GOING_TO_VENDOR'); // on to the next shop

    const [v2, p2] = partFor(second);
    await call(v2.token, 'post', `/vendors/me/orders/${p2}/ready`, {});
    await call(rider.token, 'post', `/deliveries/${o.deliveryId}/stops/${second.stopId}/arrived`, {});
    await call(rider.token, 'post', `/deliveries/${o.deliveryId}/stops/${second.stopId}/picked-up`, {
      pickupCode: codeFor(second),
    });
    expect((await orderStatus(o)).status).toBe('ALL_ITEMS_COLLECTED');

    // Everything collected: now the rider gets the address, but never the phone (calls are masked, UPDATE-11).
    cur = (await call(rider.token, 'get', '/deliveries/current')).body.data;
    const dropoff = cur.stops.find((s) => s.type === 'DROPOFF');
    expect(dropoff).toMatchObject({
      address: expect.stringContaining('Kenyatta Avenue'),
      customer: { firstName: 'Test' },
    });
    expect(dropoff.customer).not.toHaveProperty('phone');

    await call(rider.token, 'post', `/deliveries/${o.deliveryId}/depart`, {});
    const badPin = await call(rider.token, 'post', `/deliveries/${o.deliveryId}/complete`, {
      pin: track.deliveryPin === '0000' ? '1111' : '0000',
    });
    expect(badPin.body.errorCode).toBe('WRONG_CODE');
    const done = await call(rider.token, 'post', `/deliveries/${o.deliveryId}/complete`, { pin: track.deliveryPin });
    expect(done.body.data.status).toBe('DELIVERED');

    const final = await orderStatus(o);
    expect(final.status).toBe('DELIVERED');
    expect(final.timeline.map((t) => t.status)).toEqual([
      'PENDING_PAYMENT',
      'PAYMENT_CONFIRMED',
      'ORDER_CONFIRMED',
      'RIDER_ASSIGNED',
      'RIDER_GOING_TO_VENDOR',
      'PICKING_UP',
      'RIDER_GOING_TO_VENDOR',
      'PICKING_UP',
      'ALL_ITEMS_COLLECTED',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
    ]);

    // The rider is free again, and the customer no longer sees their location.
    expect((await call(rider.token, 'get', '/riders/me')).body.data.availability).toBe('ONLINE');
    const after = (await call(o.customer.token, 'get', `/orders/${o.order.id}/tracking`)).body.data;
    expect(after).toMatchObject({ riderLocation: null, deliveryPin: null });
    const hist = (await call(rider.token, 'get', '/deliveries/history')).body.data;
    expect(hist[0]).toMatchObject({ orderNumber: o.order.orderNumber, status: 'DELIVERED' });
    expect(hist[0].earningCents).toBeGreaterThan(0);
  });

  it('locks a pickup after too many wrong codes and alerts the Security Center', async () => {
    const o = await assignedOrder();
    await call(grocer.token, 'post', `/vendors/me/orders/${o.grocerPart}/ready`, {});
    const cur = (await call(o.rider.token, 'get', '/deliveries/current')).body.data;
    const stop = cur.stops.find((s) => s.type === 'PICKUP' && s.shop.name === grocer.shop.name);
    await call(o.rider.token, 'post', `/deliveries/${o.deliveryId}/stops/${stop.stopId}/arrived`, {});
    const real = (await vendorView(grocer, o.grocerPart)).pickupCode;
    const wrong = real === '9999' ? '8888' : '9999';

    const codes = [];
    for (let i = 0; i < 5; i += 1) {
      codes.push(
        (
          await call(o.rider.token, 'post', `/deliveries/${o.deliveryId}/stops/${stop.stopId}/picked-up`, {
            pickupCode: wrong,
          })
        ).body.errorCode,
      );
    }
    expect(codes).toEqual(['WRONG_CODE', 'WRONG_CODE', 'WRONG_CODE', 'WRONG_CODE', 'CODE_LOCKED']);
    const right = await call(o.rider.token, 'post', `/deliveries/${o.deliveryId}/stops/${stop.stopId}/picked-up`, {
      pickupCode: real,
    });
    expect(right.body.errorCode).toBe('CODE_LOCKED');
    const { rows } = await db.query(
      `SELECT 1 FROM security_events WHERE type = 'DELIVERY_CODE_LOCKED' AND user_id = $1`,
      [o.rider.userId],
    );
    expect(rows.length).toBeGreaterThan(0);
  });

  it('lets a rider hand the delivery back before the first shop; it goes to someone else', async () => {
    const o = await assignedOrder();
    const backup = await riderAccount(app, { place: FARTHER });
    const res = await call(o.rider.token, 'post', `/deliveries/${o.deliveryId}/withdraw`, {
      reason: 'Motorbike broke down',
    });
    expect(res.body.data.status).toBe('PENDING_ASSIGNMENT');
    expect((await orderStatus(o)).status).toBe('ORDER_CONFIRMED');
    expect((await call(o.rider.token, 'get', '/riders/me')).body.data.availability).toBe('ONLINE');
    expect(await offerFor(backup, o.deliveryId)).not.toBeNull();
    expect((await call(o.rider.token, 'get', '/deliveries/offer')).body.data).toBeNull();
  });

  it('keeps riders to their own deliveries', async () => {
    const o = await assignedOrder();
    const stranger = await riderAccount(app, { place: FARTHER });
    expect((await call(stranger.token, 'post', `/deliveries/${o.deliveryId}/start`, {})).status).toBe(404);
  });

  it('cancels the delivery and frees the rider when every shop declines after assignment', async () => {
    const o = await assignedOrder();
    await call(grocer.token, 'post', `/vendors/me/orders/${o.grocerPart}/reject`, {
      reason: 'Power cut, closing early',
    });
    await call(electronics.token, 'post', `/vendors/me/orders/${o.electronicsPart}/reject`, {
      reason: 'Item turned out faulty',
    });
    expect((await orderStatus(o)).status).toBe('CANCELLED');
    expect((await call(o.rider.token, 'get', '/riders/me')).body.data.availability).toBe('ONLINE');
    expect((await call(o.rider.token, 'get', '/deliveries/current')).body.data).toBeNull();
  });
});

// -----------------------------------------------------------------------------
describe('admin assignment and reassignment (rules 6 and 7)', () => {
  it('reassigns mid-route with a reason, audited with both riders', async () => {
    const o = await assignedOrder();
    await call(o.rider.token, 'post', `/deliveries/${o.deliveryId}/start`, {});
    const replacement = await riderAccount(app, { place: FARTHER, fullName: 'Wanjiru Njoroge' });

    const candidates = await call(admin.token, 'get', `/admin/deliveries/${o.deliveryId}/candidate-riders`);
    expect(candidates.body.data.map((r) => r.id)).toContain(replacement.userId);

    const noReason = await call(admin.token, 'post', `/admin/deliveries/${o.deliveryId}/assign`, {
      riderId: replacement.userId,
    });
    expect(noReason.status).toBe(422);
    const res = await call(admin.token, 'post', `/admin/deliveries/${o.deliveryId}/assign`, {
      riderId: replacement.userId,
      reason: 'First rider reported an accident',
    });
    expect(res.body.data).toMatchObject({ status: 'EN_ROUTE_TO_PICKUP', rider: { name: 'Wanjiru Njoroge' } });
    expect(res.body.data.assignments.map((a) => a.status)).toEqual(['REASSIGNED', 'ACCEPTED']);

    const { rows } = await db.query(
      `SELECT actor_name, reason, previous_value, new_value FROM audit_logs WHERE action = 'RIDER_REASSIGNED' AND target_id = $1`,
      [o.deliveryId],
    );
    expect(rows[0]).toMatchObject({
      actor_name: 'Dispatch Lead',
      reason: 'First rider reported an accident',
      previous_value: { riderId: o.rider.userId, riderName: 'Otieno Ouma' },
      new_value: { riderId: replacement.userId, riderName: 'Wanjiru Njoroge' },
    });
    expect((await call(o.rider.token, 'get', '/riders/me')).body.data.availability).toBe('ONLINE');
    expect((await call(replacement.token, 'get', '/deliveries/current')).body.data.deliveryId).toBe(o.deliveryId);
  });

  it('assigns manually when nobody accepted, but only to an available rider', async () => {
    const o = await paidOrder();
    await acceptBothShops(o);
    const offline = await riderAccount(app, {});
    const refused = await call(admin.token, 'post', `/admin/deliveries/${o.deliveryId}/assign`, {
      riderId: offline.userId,
      reason: 'Assigning manually',
    });
    expect(refused.body.errorCode).toBe('RIDER_NOT_AVAILABLE');

    const online = await riderAccount(app, { place: NEAR_WESTLANDS });
    const ok = await call(admin.token, 'post', `/admin/deliveries/${o.deliveryId}/assign`, {
      riderId: online.userId,
      reason: 'No rider accepted in time',
    });
    expect(ok.body.data.status).toBe('ASSIGNED');
    expect((await orderStatus(o)).status).toBe('RIDER_ASSIGNED');
    const { rows } = await db.query(
      `SELECT 1 FROM audit_logs WHERE action = 'RIDER_ASSIGNED_MANUALLY' AND target_id = $1`,
      [o.deliveryId],
    );
    expect(rows).toHaveLength(1);
  });
});
