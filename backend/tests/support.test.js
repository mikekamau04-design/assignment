'use strict';

/**
 * Support chat: customers, sellers and riders write to AfriCart; admins with
 * support.manage answer from the dashboard. Live events, notifications, the
 * open-conversation limit, privacy between people and apps, and permissions.
 */

const http = require('node:http');
const request = require('supertest');
const { io: connect } = require('socket.io-client');
const db = require('../src/config/database');
const realtime = require('../src/realtime');
const { createApp } = require('../src/app');
const { PLACES, uniq } = require('./helpers/fixtures');
const { bearer, adminLogin, vendorAccount, riderAccount, verifiedCustomer } = require('./helpers/api');

const app = createApp();
let server;
let url;
const sockets = [];
let agent;

beforeAll(async () => {
  server = http.createServer(app);
  await realtime.attach(server, { sweepMs: 3_600_000 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
  agent = await adminLogin(app, { fullName: 'Wanjiru Njeri' });
});
afterAll(async () => {
  for (const s of sockets) s.disconnect();
  await realtime.close();
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

const api = (token) => ({
  get: (path) => request(app).get(`/api/v1${path}`).set(bearer(token)),
  post: (path, body) => request(app).post(`/api/v1${path}`).set(bearer(token)).send(body),
});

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
    s.on('connect_error', reject);
  });
}
const nextEvent = (socket, event, match = () => true, ms = 4000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No "${event}" event arrived`)), ms);
    const on = (p) => {
      if (!match(p)) return;
      clearTimeout(timer);
      socket.off(event, on);
      resolve(p);
    };
    socket.on(event, on);
  });

const start = (token, fields = {}) =>
  api(token).post('/support/conversations', {
    topic: 'ORDER',
    subject: `Missing item ${uniq()}`,
    message: 'My order came without the milk.',
    ...fields,
  });

it('a customer writes, support answers live, and both sides see unread counts', async () => {
  const customer = await verifiedCustomer(app);
  const adminSocket = await live(agent.token);
  const customerSocket = await live(customer.token);

  const arrived = nextEvent(adminSocket, 'support:message');
  const res = await start(customer.token);
  expect(res.status).toBe(201);
  const conv = res.body.data;
  expect(conv).toMatchObject({ app: 'CUSTOMER', topic: 'ORDER', status: 'OPEN', unread: 0 });
  expect(conv.messages).toEqual([expect.objectContaining({ from: 'USER', body: 'My order came without the milk.' })]);
  expect((await arrived).conversationId).toBe(conv.id);

  // The support team is told about the new conversation.
  const { rows: notes } = await db.query(
    `SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'SUPPORT_NEW' AND data->>'conversationId' = $2`,
    [agent.id, conv.id],
  );
  expect(notes).toHaveLength(1);

  // The inbox shows it waiting, with who wrote.
  const inbox = await api(agent.token).get('/admin/support/conversations?status=OPEN');
  const row = inbox.body.data.find((c) => c.id === conv.id);
  expect(row).toMatchObject({
    unread: 1,
    user: { fullName: expect.any(String), email: expect.any(String) },
    assignedTo: null,
  });
  expect(inbox.body.meta.waiting).toBeGreaterThanOrEqual(1);

  // Support replies: live to the customer, a notification for their phone, and the conversation is taken.
  const toCustomer = nextEvent(customerSocket, 'support:message', (p) => p.message.from === 'SUPPORT');
  const reply = await api(agent.token).post(`/admin/support/conversations/${conv.id}/messages`, {
    body: 'Sorry about that! We have refunded the milk.',
  });
  expect(reply.status).toBe(201);
  expect((await toCustomer).message).toMatchObject({
    agentName: 'Wanjiru',
    body: 'Sorry about that! We have refunded the milk.',
  });
  const { rows: told } = await db.query(
    `SELECT app FROM notifications WHERE user_id = $1 AND type = 'SUPPORT_REPLY' AND data->>'conversationId' = $2`,
    [customer.user.id, conv.id],
  );
  expect(told).toEqual([{ app: 'CUSTOMER' }]);

  const mine = await api(customer.token).get('/support/conversations');
  expect(mine.body.data[0]).toMatchObject({ id: conv.id, unread: 1, lastMessage: { from: 'SUPPORT' } });
  const opened = await api(customer.token).get(`/support/conversations/${conv.id}`);
  expect(opened.body.data.messages.map((m) => m.from)).toEqual(['USER', 'SUPPORT']);
  expect(opened.body.data.messages[1]).not.toHaveProperty('email'); // agents appear by first name only
  expect((await api(customer.token).get('/support/conversations')).body.data[0].unread).toBe(0);

  const detail = await api(agent.token).get(`/admin/support/conversations/${conv.id}`);
  expect(detail.body.data.assignedTo).toEqual({ id: agent.id, fullName: 'Wanjiru Njeri' });
  expect(detail.body.data.unread).toBe(0);
});

it('resolving is audited; writing again reopens and tells the team', async () => {
  const customer = await verifiedCustomer(app);
  const conv = (await start(customer.token)).body.data;
  const done = await api(agent.token).post(`/admin/support/conversations/${conv.id}/status`, { status: 'RESOLVED' });
  expect(done.body.data).toMatchObject({ status: 'RESOLVED', resolvedAt: expect.any(String) });
  const { rows: logs } = await db.query(`SELECT action FROM audit_logs WHERE target_id = $1`, [conv.id]);
  expect(logs.map((l) => l.action)).toEqual(['SUPPORT_RESOLVED']);

  const again = await api(customer.token).post(`/support/conversations/${conv.id}/messages`, {
    body: 'It happened again today.',
  });
  expect(again.status).toBe(201);
  expect((await api(customer.token).get(`/support/conversations/${conv.id}`)).body.data.status).toBe('OPEN');
  const { rows: notes } = await db.query(
    `SELECT 1 FROM notifications WHERE type = 'SUPPORT_REOPENED' AND data->>'conversationId' = $1`,
    [conv.id],
  );
  expect(notes.length).toBeGreaterThanOrEqual(1);
});

it('keeps each person and each app separate', async () => {
  const shop = await vendorAccount(app, { place: PLACES.westlands, name: `Support Shop ${uniq()}` });
  const rider = await riderAccount(app, { place: PLACES.westlands });
  const other = await verifiedCustomer(app);

  const seller = (await start(shop.token, { topic: 'PAYMENT', subject: 'Payout not received' })).body.data;
  expect(seller.app).toBe('VENDOR');
  const riding = (await start(rider.token, { topic: 'DELIVERY', subject: 'Customer not answering' })).body.data;
  expect(riding.app).toBe('RIDER');

  expect((await api(other.token).get(`/support/conversations/${seller.id}`)).status).toBe(404);
  expect((await api(other.token).post(`/support/conversations/${seller.id}/messages`, { body: 'hi' })).status).toBe(
    404,
  );
  expect((await api(rider.token).get('/support/conversations')).body.data.map((c) => c.id)).toEqual([riding.id]);

  const sellers = await api(agent.token).get('/admin/support/conversations?app=VENDOR');
  expect(sellers.body.data.every((c) => c.app === 'VENDOR')).toBe(true);
  expect(sellers.body.data.map((c) => c.id)).toContain(seller.id);
});

it('limits open conversations and validates input', async () => {
  const customer = await verifiedCustomer(app);
  for (let i = 0; i < 5; i += 1) expect((await start(customer.token)).status).toBe(201);
  const sixth = await start(customer.token);
  expect([sixth.status, sixth.body.errorCode]).toEqual([409, 'SUPPORT_LIMIT']);

  const bad = await start(customer.token, { topic: 'GOSSIP', subject: 'x', message: ' ' });
  expect(bad.status).toBe(422);
  expect(Object.keys(bad.body.details || {}).length || bad.body.errorCode).toBeTruthy();
});

it('only admins with support.manage can use the inbox', async () => {
  const customer = await verifiedCustomer(app);
  expect((await api(customer.token).get('/admin/support/conversations')).status).toBe(403);
  expect((await api(agent.token).get('/support/conversations')).status).toBe(403); // the dashboard is not an app user

  const { rows } = await db.query(
    `DELETE FROM role_permissions rp USING roles r, permissions p
      WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.code = 'ADMIN' AND p.code = 'support.manage'
      RETURNING rp.role_id, rp.permission_id`,
  );
  try {
    expect((await api(agent.token).get('/admin/support/conversations')).status).toBe(403);
  } finally {
    for (const r of rows) {
      await db.query('INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)', [
        r.role_id,
        r.permission_id,
      ]);
    }
  }
});
