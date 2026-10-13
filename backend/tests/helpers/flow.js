'use strict';

/**
 * Whole-order journeys through the API, shared by tests that need a paid or a
 * delivered order: checkout -> M-Pesa (simulated) -> shops accept -> one rider
 * collects from every shop -> hand-over with the customer's PIN.
 */

const request = require('supertest');
const db = require('../../src/config/database');
const dispatch = require('../../src/services/dispatch.service');
const { uniq, createProduct } = require('./fixtures');
const { bearer, riderAccount, verifiedCustomer } = require('./api');
const { payOrder } = require('./payments');

const NEAR_WESTLANDS = { lat: -1.2656, lng: 36.8085 };

/** `shops` is filled in by the test's beforeAll: { grocer, electronics } (vendorAccount results). */
function flow(app, shops) {
  const call = (token, method, url, body, headers = {}) =>
    request(app)
      [method](`/api/v1${url}`)
      .set({ ...bearer(token), ...headers })
      .send(body);

  /** An unpaid order: 2 x KES 100 from the grocer, 1 x KES 100 from the electronics shop. */
  async function unpaidOrder() {
    const { grocer, electronics } = shops;
    const customer = await verifiedCustomer(app);
    await call(customer.token, 'post', '/cart/items', {
      productId: (await createProduct(db, grocer.shop.id)).id,
      quantity: 2,
    });
    await call(customer.token, 'post', '/cart/items', {
      productId: (await createProduct(db, electronics.shop.id)).id,
      quantity: 1,
    });
    const res = await call(
      customer.token,
      'post',
      '/orders/checkout',
      { addressId: customer.addressId },
      { 'Idempotency-Key': `k-${uniq()}-${uniq()}` },
    );
    if (res.status !== 201) throw new Error(JSON.stringify(res.body));
    const order = res.body.data;
    const partOf = (v) => order.shops.find((s) => s.shop.id === v.shop.id).orderVendorId;
    return { customer, order, grocerPart: partOf(grocer), electronicsPart: partOf(electronics) };
  }

  async function paidOrder() {
    const o = await unpaidOrder();
    o.payment = await payOrder(app, o.customer.token, o.order.id);
    const { rows } = await db.query('SELECT id FROM deliveries WHERE order_id = $1', [o.order.id]);
    o.deliveryId = rows[0].id;
    return o;
  }

  /**
   * Runs the whole delivery for a paid order. `only` = the vendors that take part
   * (default both); any other shop must already have declined. `stopOnTheWay` leaves
   * the rider heading to the customer.
   */
  async function deliver(o, { only, riderName = 'Kamau Njoroge', stopOnTheWay = false } = {}) {
    const { grocer, electronics } = shops;
    const taking = only || [grocer, electronics];
    // Riders left online by earlier deliveries must not take this one.
    await resetRiders();
    const partOf = (v) => (v === grocer ? o.grocerPart : o.electronicsPart);
    const rider = await riderAccount(app, { place: NEAR_WESTLANDS, fullName: riderName });
    for (const v of taking) await call(v.token, 'post', `/vendors/me/orders/${partOf(v)}/accept`, {});
    let offer = null;
    for (let i = 0; i < 20 && !offer; i += 1) {
      const res = await call(rider.token, 'get', '/deliveries/offer');
      if (res.body.data && res.body.data.deliveryId === o.deliveryId) offer = res.body.data;
      else await dispatch.offerNext(o.deliveryId);
    }
    if (!offer) throw new Error('No delivery offer reached the test rider');
    await call(rider.token, 'post', `/deliveries/offers/${offer.offerId}/accept`, {});
    const pin = (await call(o.customer.token, 'get', `/orders/${o.order.id}/tracking`)).body.data.deliveryPin;
    const code = {};
    for (const v of taking) {
      code[v.shop.name] = (await call(v.token, 'get', `/vendors/me/orders/${partOf(v)}`)).body.data.pickupCode;
      await call(v.token, 'post', `/vendors/me/orders/${partOf(v)}/ready`, {});
    }
    await call(rider.token, 'post', `/deliveries/${o.deliveryId}/start`, {});
    const cur = (await call(rider.token, 'get', '/deliveries/current')).body.data;
    for (const stop of cur.stops.filter((s) => s.type === 'PICKUP' && s.status !== 'SKIPPED')) {
      await call(rider.token, 'post', `/deliveries/${o.deliveryId}/stops/${stop.stopId}/arrived`, {});
      await call(rider.token, 'post', `/deliveries/${o.deliveryId}/stops/${stop.stopId}/picked-up`, {
        pickupCode: code[stop.shop.name],
      });
    }
    await call(rider.token, 'post', `/deliveries/${o.deliveryId}/depart`, {});
    if (stopOnTheWay) return rider; // OUT_FOR_DELIVERY, not handed over yet
    const done = await call(rider.token, 'post', `/deliveries/${o.deliveryId}/complete`, { pin });
    if (done.status !== 200) throw new Error(JSON.stringify(done.body));
    return rider;
  }

  return { call, unpaidOrder, paidOrder, deliver };
}

/** Every test file starts dispatch from a clean slate: no open offers, nobody online. */
async function resetRiders() {
  await db.query(`UPDATE rider_assignments SET status = 'EXPIRED', ended_at = now() WHERE status = 'OFFERED'`);
  await db.query(`UPDATE riders SET availability = 'OFFLINE' WHERE availability = 'ONLINE'`);
}

module.exports = { flow, resetRiders, NEAR_WESTLANDS };
