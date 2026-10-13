'use strict';

/**
 * Phase 15: live events (Socket.IO), the notification inbox, push delivery
 * (Firebase outbox, memory provider in tests) and delivery alerts.
 */

const http = require('node:http');
const request = require('supertest');
const { io: connect } = require('socket.io-client');
const db = require('../src/config/database');
const realtime = require('../src/realtime');
const notifications = require('../src/services/notification.service');
const deliveries = require('../src/services/delivery.service');
const dispatch = require('../src/services/dispatch.service');
const push = require('../src/providers/push');

const pushOutbox = push.outbox;
const { createApp } = require('../src/app');
const { PLACES, uniq } = require('./helpers/fixtures');
const { adminLogin, vendorAccount, riderAccount, verifiedCustomer, PASSWORD } = require('./helpers/api');
const { flow, resetRiders, NEAR_WESTLANDS } = require('./helpers/flow');

const app = createApp();
const shops = {};
const { call, paidOrder } = flow(app, shops);

let server;
let url;
const sockets = [];
let grocer;
let electronics;

beforeAll(async () => {
  server = http.createServer(app);
  await realtime.attach(server, { sweepMs: 3_600_000 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
  grocer = await vendorAccount(app, { place: PLACES.westlands, name: `Live Grocer ${uniq()}` });
  electronics = await vendorAccount(app, { place: PLACES.nairobiCbd, name: `Live Electronics ${uniq()}` });
  Object.assign(shops, { grocer, electronics });
});
afterAll(async () => {
  for (const s of sockets) s.disconnect();
  await realtime.close();
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});
beforeEach(resetRiders);

/** A connected socket (resolves once connected), or rejects with the server's reason. */
function live(token) {
  return new Promise((resolve, reject) => {
    const s = connect(url, {
      path: '/socket.io',
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    sockets.push(s);
    s.on('connect', () => resolve(s));
    s.on('connect_error', (err) => reject(err));
  });
}

/** Collects events of one name. `next()` waits for the next one (or times out). */
function listen(socket, event) {
  const got = [];
  const waiters = [];
  socket.on(event, (payload) => {
    got.push(payload);
    const w = waiters.shift();
    if (w) w(payload);
  });
  return {
    got,
    next: (match = () => true, ms = 4000) =>
      new Promise((resolve, reject) => {
        const found = got.find(match);
        if (found) return resolve(found);
        const timer = setTimeout(() => reject(new Error(`No "${event}" event arrived`)), ms);
        const check = (p) => {
          if (match(p)) {
            clearTimeout(timer);
            resolve(p);
          } else waiters.push(check);
        };
        waiters.push(check);
      }),
  };
}

const subscribe = (socket, orderId) => new Promise((resolve) => socket.emit('subscribe', { orderId }, resolve));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** A paid order with both shops accepted and a rider who took it. */
async function assigned() {
  const o = await paidOrder();
  const rider = await riderAccount(app, { place: NEAR_WESTLANDS, fullName: 'Wafula Simiyu' });
  await call(grocer.token, 'post', `/vendors/me/orders/${o.grocerPart}/accept`, {});
  await call(electronics.token, 'post', `/vendors/me/orders/${o.electronicsPart}/accept`, {});
  let offer = null;
  for (let i = 0; i < 20 && !offer; i += 1) {
    const res = await call(rider.token, 'get', '/deliveries/offer');
    if (res.body.data && res.body.data.deliveryId === o.deliveryId) offer = res.body.data;
    else await dispatch.offerNext(o.deliveryId);
  }
  await call(rider.token, 'post', `/deliveries/offers/${offer.offerId}/accept`, {});
  return { ...o, rider };
}

const sendLocation = (rider, place) =>
  call(rider.token, 'post', '/riders/me/location', {
    points: [{ lat: place.lat, lng: place.lng, recordedAt: new Date().toISOString() }],
  });

// -----------------------------------------------------------------------------
describe('connecting', () => {
  it('requires a valid access token', async () => {
    await expect(live(undefined)).rejects.toThrow('UNAUTHENTICATED');
    await expect(live('not-a-token')).rejects.toThrow('TOKEN_INVALID');
    const c = await verifiedCustomer(app);
    const s = await live(c.token);
    expect(s.connected).toBe(true);
  });

  it('ends the live connection when the person signs out', async () => {
    const c = await verifiedCustomer(app);
    const s = await live(c.token);
    const ended = listen(s, 'session:ended');
    await call(c.token, 'post', '/auth/logout', {});
    await realtime.sweepSessions();
    await ended.next();
    await pause(50);
    expect(s.connected).toBe(false);
  });
});

// -----------------------------------------------------------------------------
describe('order rooms', () => {
  it('lets only the people involved watch an order', async () => {
    const o = await paidOrder();
    expect(await subscribe(await live(o.customer.token), o.order.id)).toMatchObject({ ok: true });
    const stranger = await verifiedCustomer(app);
    expect(await subscribe(await live(stranger.token), o.order.id)).toEqual({ ok: false, error: 'FORBIDDEN' });
    expect(await subscribe(await live(grocer.token), o.order.id)).toMatchObject({ ok: true, rooms: 2 }); // shops + own part
    const other = await vendorAccount(app, { place: PLACES.westlands, name: `Not Involved ${uniq()}` });
    expect(await subscribe(await live(other.token), o.order.id)).toMatchObject({ ok: false });
    expect(await subscribe(await live(o.customer.token), 'nonsense')).toEqual({ ok: false, error: 'VALIDATION_ERROR' });
  });

  it('streams status changes; a shop never sees another shop’s part', async () => {
    const o = await paidOrder();
    const customer = await live(o.customer.token);
    await subscribe(customer, o.order.id);
    const electronicsSocket = await live(electronics.token);
    await subscribe(electronicsSocket, o.order.id);
    const customerEvents = listen(customer, 'order:status');
    const electronicsEvents = listen(electronicsSocket, 'order:status');
    const admin = await adminLogin(app, { role: 'ADMIN' });
    const ops = listen(await live(admin.token), 'ops:order');

    await call(grocer.token, 'post', `/vendors/me/orders/${o.grocerPart}/accept`, {});
    const ev = await customerEvents.next((e) => e.scope === 'ORDER_VENDOR' && e.id === o.grocerPart);
    expect(ev).toMatchObject({ orderId: o.order.id, from: 'PENDING', to: 'ACCEPTED' });
    await ops.next((e) => e.id === o.grocerPart && e.actorType === 'VENDOR');
    await pause(150);
    expect(electronicsEvents.got.some((e) => e.id === o.grocerPart)).toBe(false);
  });

  it('never announces a change that was rolled back', async () => {
    const c = await verifiedCustomer(app);
    const s = await live(c.token);
    const inbox = listen(s, 'notification:new');
    await db
      .withTransaction(async (q) => {
        await notifications.notifyUser(q, c.user.id, { type: 'TEST', title: 'Ghost', body: 'Should never arrive' });
        throw new Error('rollback');
      })
      .catch(() => {});
    await db.withTransaction((q) =>
      notifications.notifyUser(q, c.user.id, { type: 'TEST', title: 'Real', body: 'Committed' }),
    );
    expect((await inbox.next()).title).toBe('Real');
    expect(inbox.got.map((n) => n.title)).toEqual(['Real']);
  });
});

// -----------------------------------------------------------------------------
describe('delivery progress', () => {
  it('shares the rider’s position and warns the shop and the customer as the rider gets close', async () => {
    const o = await assigned();
    const customer = await live(o.customer.token);
    await subscribe(customer, o.order.id);
    const positions = listen(customer, 'rider:location');
    const customerInbox = listen(customer, 'notification:new');
    const grocerInbox = listen(await live(grocer.token), 'notification:new');

    await sendLocation(o.rider, PLACES.westlands); // at the grocer
    expect(await positions.next()).toMatchObject({ orderId: o.order.id, lat: PLACES.westlands.lat });
    expect(await grocerInbox.next((n) => n.type === 'RIDER_APPROACHING')).toMatchObject({ app: 'VENDOR' });
    await sendLocation(o.rider, PLACES.westlands); // only once
    await pause(150);
    expect(grocerInbox.got.filter((n) => n.type === 'RIDER_APPROACHING')).toHaveLength(1);

    await db.query(`UPDATE deliveries SET status = 'OUT_FOR_DELIVERY' WHERE id = $1`, [o.deliveryId]);
    await sendLocation(o.rider, PLACES.nairobiCbd); // at the customer's address
    expect(await customerInbox.next((n) => n.type === 'RIDER_NEARBY')).toMatchObject({ title: 'Your rider is nearby' });
  });

  it('reminds the rider when a shop has been ready for a while', async () => {
    const o = await assigned();
    await call(grocer.token, 'post', `/vendors/me/orders/${o.grocerPart}/ready`, {});
    await db.query(`UPDATE order_vendors SET ready_at = now() - interval '30 minutes' WHERE id = $1`, [o.grocerPart]);
    expect(await deliveries.remindPickups()).toBeGreaterThanOrEqual(1);
    expect(await deliveries.remindPickups()).toBe(0); // once
    const { rows } = await db.query(`SELECT app FROM notifications WHERE user_id = $1 AND type = 'PICKUP_REMINDER'`, [
      o.rider.userId,
    ]);
    expect(rows).toEqual([{ app: 'RIDER' }]);
  });
});

// -----------------------------------------------------------------------------
describe('the inbox', () => {
  it('shows each app its own notifications, with an unread count', async () => {
    const o = await paidOrder();
    const vendorInbox = (await call(grocer.token, 'get', '/notifications?unreadOnly=true')).body.data;
    const newOrder = vendorInbox.items.find((n) => n.type === 'NEW_ORDER' && n.data.orderVendorId === o.grocerPart);
    expect(newOrder).toMatchObject({ app: 'VENDOR', readAt: null });
    expect(vendorInbox.unread).toBeGreaterThan(0);

    const customerInbox = (await call(o.customer.token, 'get', '/notifications')).body.data;
    expect(customerInbox.items.map((n) => n.type)).toContain('PAYMENT_CONFIRMED');
    expect(customerInbox.items.map((n) => n.type)).not.toContain('NEW_ORDER');

    await call(grocer.token, 'post', '/notifications/read', { ids: [newOrder.id] });
    const after = (await call(grocer.token, 'get', '/notifications')).body.data;
    expect(after.items.find((n) => n.id === newOrder.id).readAt).not.toBeNull();
    // Someone else's notification cannot be marked.
    expect((await call(o.customer.token, 'post', '/notifications/read', { ids: [newOrder.id] })).body.data.marked).toBe(
      0,
    );
    await call(grocer.token, 'post', '/notifications/read-all', {});
    expect((await call(grocer.token, 'get', '/notifications')).body.data.unread).toBe(0);
  });
});

// -----------------------------------------------------------------------------
describe('push notifications', () => {
  beforeEach(async () => {
    // Earlier tests leave pending pushes; settle them so each test sees its own.
    await db.query(`UPDATE notifications SET push_status = 'SKIPPED' WHERE push_status = 'PENDING'`);
  });

  it('sends to the person’s registered phones for that app', async () => {
    const c = await verifiedCustomer(app);
    const token = `fcm-${uniq()}-${'x'.repeat(30)}`;
    expect(
      (await call(c.token, 'post', '/users/me/device-tokens', { token, platform: 'ANDROID' })).status,
    ).toBeLessThan(300);
    await db.withTransaction((q) =>
      notifications.notifyUser(q, c.user.id, {
        app: 'CUSTOMER',
        type: 'ORDER_DELIVERED',
        title: 'Delivered',
        body: 'Enjoy!',
        data: { orderId: 'x' },
      }),
    );
    await notifications.pushNotifications();
    const sent = pushOutbox.filter((m) => m.token === token);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ title: 'Delivered', data: { type: 'ORDER_DELIVERED', orderId: 'x' } });
    const { rows } = await db.query(
      `SELECT push_status FROM notifications WHERE user_id = $1 AND type = 'ORDER_DELIVERED'`,
      [c.user.id],
    );
    expect(rows[0].push_status).toBe('SENT');
  });

  it('records people without phones, and forgets phones Firebase says are gone', async () => {
    const c = await verifiedCustomer(app);
    await db.withTransaction((q) => notifications.notifyUser(q, c.user.id, { type: 'A', title: 'A', body: 'A' }));
    await notifications.pushNotifications();
    const [noDevice] = (
      await db.query(`SELECT push_status FROM notifications WHERE user_id = $1 AND type = 'A'`, [c.user.id])
    ).rows;
    expect(noDevice.push_status).toBe('NO_DEVICE');

    const dead = `invalid-${uniq()}-${'x'.repeat(30)}`;
    await call(c.token, 'post', '/users/me/device-tokens', { token: dead, platform: 'IOS' });
    await db.withTransaction((q) => notifications.notifyUser(q, c.user.id, { type: 'B', title: 'B', body: 'B' }));
    await notifications.pushNotifications();
    expect((await db.query('SELECT 1 FROM device_tokens WHERE fcm_token = $1', [dead])).rows).toHaveLength(0);
  });

  it('does not send a vendor’s notification to the same person’s customer-app phone', async () => {
    const customerPhone = `fcm-cust-${uniq()}-${'x'.repeat(30)}`;
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({
        identifier: (await db.query('SELECT email FROM users WHERE id = $1', [grocer.userId])).rows[0].email,
        password: PASSWORD,
        app: 'VENDOR',
      });
    expect(login.status).toBe(200);
    await db.query(
      `INSERT INTO device_tokens (user_id, app, platform, fcm_token) VALUES ($1, 'CUSTOMER', 'ANDROID', $2)`,
      [grocer.userId, customerPhone],
    );
    await db.withTransaction((q) =>
      notifications.notifyUser(q, grocer.userId, { app: 'VENDOR', type: 'NEW_ORDER', title: 'New order', body: 'x' }),
    );
    await notifications.pushNotifications();
    expect(pushOutbox.some((m) => m.token === customerPhone)).toBe(false);
  });

  it('rings urgently for a delivery request, and never for one that has already expired', async () => {
    const rider = await riderAccount(app, { place: NEAR_WESTLANDS });
    const phone = `fcm-rider-${uniq()}-${'x'.repeat(30)}`;
    await call(rider.token, 'post', '/users/me/device-tokens', { token: phone, platform: 'ANDROID' });
    const offer = (deliveryId, expiresAt) =>
      db.withTransaction((q) =>
        notifications.notifyUser(q, rider.userId, {
          app: 'RIDER',
          type: 'DELIVERY_OFFER',
          title: 'New delivery request',
          body: 'x',
          data: { deliveryId, expiresAt: expiresAt.toISOString() },
        }),
      );
    await offer('live', new Date(Date.now() + 30_000));
    await offer('stale', new Date(Date.now() - 1_000));
    await db.withTransaction((q) =>
      notifications.notifyUser(q, rider.userId, { app: 'RIDER', type: 'EARNINGS_CREDITED', title: 'Paid', body: 'x' }),
    );
    await notifications.pushNotifications();

    const sent = pushOutbox.filter((m) => m.token === phone);
    expect(sent.map((m) => m.data.deliveryId ?? m.data.type).sort()).toEqual(['EARNINGS_CREDITED', 'live']);
    const request = sent.find((m) => m.data.type === 'DELIVERY_OFFER');
    const earning = sent.find((m) => m.data.type === 'EARNINGS_CREDITED');
    expect(request).toMatchObject({ urgent: true });
    expect(earning).toMatchObject({ urgent: false });
    const { rows } = await db.query(
      `SELECT push_status, push_error FROM notifications WHERE user_id = $1 AND data->>'deliveryId' = 'stale'`,
      [rider.userId],
    );
    expect(rows[0]).toEqual({ push_status: 'SKIPPED', push_error: 'Expired before sending' });

    // What Firebase receives: the urgent channel, and a time-to-live so a late phone does not ring.
    const msg = push.fcmMessage(request);
    expect(msg.android.notification.channel_id).toBe(push.CHANNEL_URGENT);
    expect(Number(msg.android.ttl.replace('s', ''))).toBeGreaterThan(0);
    expect(Number(msg.android.ttl.replace('s', ''))).toBeLessThanOrEqual(30);
    expect(msg.apns.headers['apns-expiration']).toMatch(/^\d+$/);
    expect(push.fcmMessage(earning).android).toEqual({
      priority: 'HIGH',
      notification: { channel_id: push.CHANNEL_GENERAL },
    });
  });

  it('includes the expiry in a real delivery request', async () => {
    await resetRiders();
    const rider = await riderAccount(app, { place: NEAR_WESTLANDS });
    const o = await paidOrder();
    await call(grocer.token, 'post', `/vendors/me/orders/${o.grocerPart}/accept`, {});
    await call(electronics.token, 'post', `/vendors/me/orders/${o.electronicsPart}/accept`, {});
    const { rows } = await db.query(
      `SELECT data FROM notifications WHERE user_id = $1 AND type = 'DELIVERY_OFFER' ORDER BY created_at DESC LIMIT 1`,
      [rider.userId],
    );
    expect(rows).toHaveLength(1);
    const { rows: offer } = await db.query(
      `SELECT offer_expires_at FROM rider_assignments WHERE rider_id = $1 AND status = 'OFFERED'`,
      [rider.userId],
    );
    expect(new Date(rows[0].data.expiresAt).getTime()).toBe(new Date(offer[0].offer_expires_at).getTime());
  });
});
