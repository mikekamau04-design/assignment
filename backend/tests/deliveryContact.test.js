'use strict';

/**
 * UPDATE-11: rider <-> customer chat and masked calls. Neither sees the other's number.
 */

const request = require('supertest');
const db = require('../src/config/database');
const voice = require('../src/providers/voice');
const { createApp } = require('../src/app');
const { PLACES, uniq } = require('./helpers/fixtures');
const { vendorAccount, verifiedCustomer } = require('./helpers/api');
const { flow, resetRiders } = require('./helpers/flow');

const app = createApp();
const shops = {};
const { call, paidOrder, deliver } = flow(app, shops);

beforeAll(async () => {
  shops.grocer = await vendorAccount(app, { place: PLACES.westlands, name: `Chat Grocer ${uniq()}` });
  shops.electronics = await vendorAccount(app, { place: PLACES.nairobiCbd, name: `Chat Electronics ${uniq()}` });
});
afterAll(() => db.close());
beforeEach(resetRiders);

/** A paid order with a rider on the way to the customer. */
async function onTheWay() {
  const o = await paidOrder();
  o.rider = await deliver(o, { stopOnTheWay: true, riderName: 'Juma Otieno' });
  return o;
}
const phoneOf = async (userId) =>
  (await db.query('SELECT phone_e164 FROM users WHERE id = $1', [userId])).rows[0].phone_e164;
const callback = (body, token = voice.SIMULATED_TOKEN) =>
  request(app).post(`/api/v1/voice/callback/${token}`).type('form').send(body);

describe('chat', () => {
  it('the customer and the rider message each other in the apps', async () => {
    const o = await onTheWay();
    const start = await call(o.customer.token, 'get', `/orders/${o.order.id}/messages`);
    expect(start.body.data).toMatchObject({
      open: true,
      canCall: true,
      with: { name: 'Juma', role: 'RIDER' },
      messages: [],
    });
    expect(JSON.stringify(start.body.data)).not.toMatch(/\+254/); // no phone numbers

    const sent = await call(o.customer.token, 'post', `/orders/${o.order.id}/messages`, {
      body: 'Gate is blue, I am at the back.',
    });
    expect(sent.status).toBe(201);
    expect(sent.body.data).toMatchObject({ from: 'ME', body: 'Gate is blue, I am at the back.' });

    const riderSide = await call(o.rider.token, 'get', `/deliveries/${o.deliveryId}/messages`);
    expect(riderSide.body.data).toMatchObject({ open: true, with: { role: 'CUSTOMER' } });
    expect(riderSide.body.data.messages).toEqual([
      expect.objectContaining({ from: 'THEM', body: 'Gate is blue, I am at the back.' }),
    ]);
    const { rows: told } = await db.query(
      `SELECT title, body FROM notifications WHERE user_id = $1 AND type = 'DELIVERY_MESSAGE'`,
      [o.rider.userId],
    );
    expect(told[0]).toMatchObject({ body: 'Gate is blue, I am at the back.' });

    await call(o.rider.token, 'post', `/deliveries/${o.deliveryId}/messages`, { body: 'Two minutes away.' });
    const again = await call(o.customer.token, 'get', `/orders/${o.order.id}/messages`);
    expect(again.body.data.messages.map((m) => [m.from, m.body])).toEqual([
      ['ME', 'Gate is blue, I am at the back.'],
      ['THEM', 'Two minutes away.'],
    ]);
    // Reading marked the customer's message read on the rider's side.
    expect(again.body.data.messages[0].readAt).not.toBeNull();
  });

  it('no phone numbers in the tracking or the rider’s delivery view any more', async () => {
    const o = await onTheWay();
    const track = await call(o.customer.token, 'get', `/orders/${o.order.id}/tracking`);
    expect(track.body.data.rider).toMatchObject({ name: 'Juma Otieno' });
    expect(track.body.data.rider).not.toHaveProperty('phone');
    const cur = await call(o.rider.token, 'get', '/deliveries/current');
    expect(cur.body.data.stops.find((s) => s.type === 'DROPOFF').customer).not.toHaveProperty('phone');
  });

  it('only the order’s customer and its rider; closed an hour after delivery', async () => {
    const o = await onTheWay();
    const stranger = await verifiedCustomer(app);
    expect((await call(stranger.token, 'get', `/orders/${o.order.id}/messages`)).status).toBe(404);

    const waiting = await paidOrder(); // no rider yet
    expect((await call(waiting.customer.token, 'get', `/orders/${waiting.order.id}/messages`)).body.data.open).toBe(
      false,
    );
    expect(
      (await call(waiting.customer.token, 'post', `/orders/${waiting.order.id}/messages`, { body: 'Hello?' })).body
        .errorCode,
    ).toBe('CONTACT_CLOSED');

    await db.query(`UPDATE deliveries SET status = 'DELIVERED' WHERE id = $1`, [o.deliveryId]);
    await db.query(`UPDATE orders SET delivered_at = now() - interval '30 minutes' WHERE id = $1`, [o.order.id]);
    expect((await call(o.customer.token, 'post', `/orders/${o.order.id}/messages`, { body: 'Thanks!' })).status).toBe(
      201,
    );
    await db.query(`UPDATE orders SET delivered_at = now() - interval '61 minutes' WHERE id = $1`, [o.order.id]);
    expect(
      (await call(o.customer.token, 'post', `/orders/${o.order.id}/messages`, { body: 'One more thing' })).body
        .errorCode,
    ).toBe('CONTACT_CLOSED');
  });
});

describe('masked calls', () => {
  it('rings the caller from the virtual number, then connects them to the other person', async () => {
    const o = await onTheWay();
    const res = await call(o.customer.token, 'post', `/orders/${o.order.id}/call`);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      status: 'CALLING_YOU',
      message: expect.stringContaining('connect you to Juma'),
    });
    const placed = voice.simulatedCalls.at(-1);
    expect(placed.to).toBe(await phoneOf(o.customer.user.id)); // the caller's phone rings first

    // The customer answers: the provider asks what to do, and is told to dial the rider.
    const answered = await callback({ sessionId: placed.providerSessionId, isActive: '1', direction: 'Outbound' });
    expect(answered.status).toBe(200);
    expect(answered.type).toBe('application/xml');
    expect(answered.text).toContain(`<Dial phoneNumbers="${await phoneOf(o.rider.userId)}"`);
    // The call ends.
    await callback({ sessionId: placed.providerSessionId, isActive: '0', durationInSeconds: '42' });
    const { rows } = await db.query(
      'SELECT status, duration_seconds FROM call_sessions WHERE provider_session_id = $1',
      [placed.providerSessionId],
    );
    expect(rows[0]).toEqual({ status: 'COMPLETED', duration_seconds: 42 });

    // The rider can call the customer the same way.
    const back = await call(o.rider.token, 'post', `/deliveries/${o.deliveryId}/call`);
    expect(back.status).toBe(201);
    expect(voice.simulatedCalls.at(-1).to).toBe(await phoneOf(o.rider.userId));
  });

  it('refuses a forged callback, and too many calls in a short time', async () => {
    const o = await onTheWay();
    expect(
      (await callback({ sessionId: 'x', isActive: '1' }, 'not-the-secret-token-not-the-secret-token')).status,
    ).toBe(404);
    for (let i = 0; i < 5; i += 1)
      expect((await call(o.customer.token, 'post', `/orders/${o.order.id}/call`)).status).toBe(201);
    expect((await call(o.customer.token, 'post', `/orders/${o.order.id}/call`)).body.errorCode).toBe('TOO_MANY_CALLS');
  });
});
