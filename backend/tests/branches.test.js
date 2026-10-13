'use strict';

/**
 * Branches: one vendor runs several shops (e.g. "Naivas Westlands" and "Naivas
 * Nakuru"). Each branch has its own location, products, orders and ratings; the
 * account and wallet are shared. New branches wait for admin approval and stay
 * invisible to customers until then.
 */

const request = require('supertest');
const db = require('../src/config/database');
const { createApp } = require('../src/app');
const { PLACES, uniq, createProduct } = require('./helpers/fixtures');
const { bearer, adminLogin, vendorAccount, verifiedCustomer } = require('./helpers/api');

const app = createApp();
afterAll(() => db.close());

const call = (token, method, url, body, headers = {}) =>
  request(app)
    [method](`/api/v1${url}`)
    .set({ ...bearer(token), ...headers })
    .send(body);

let naivas;
let admin;
let branch;
const brand = `Naivas ${uniq()}`;

beforeAll(async () => {
  naivas = await vendorAccount(app, { place: PLACES.westlands, name: `${brand} Westlands` });
  admin = await adminLogin(app, { role: 'ADMIN', fullName: 'Branch Approver' });
});

it('asks for a branch in another town; it waits for approval and customers cannot see it', async () => {
  const res = await call(naivas.token, 'post', '/vendors/me/branches', {
    name: `${brand} Nakuru`,
    categoryId: (await db.query(`SELECT id FROM categories WHERE slug = 'groceries'`)).rows[0].id,
    lat: PLACES.nakuru.lat,
    lng: PLACES.nakuru.lng,
    addressText: 'Kenyatta Avenue, Nakuru town',
  });
  expect(res.status).toBe(201);
  branch = res.body.data;
  expect(branch).toMatchObject({ name: `${brand} Nakuru`, approvalStatus: 'PENDING', county: 'Nakuru', isOpen: false });

  const list = (await call(naivas.token, 'get', '/vendors/me/branches')).body.data;
  expect(list.map((b) => [b.name, b.approvalStatus])).toEqual([
    [`${brand} Westlands`, 'APPROVED'],
    [`${brand} Nakuru`, 'PENDING'],
  ]);

  // Working on the new branch: it cannot open before approval.
  const asBranch = { 'X-Shop-Id': branch.id };
  expect((await call(naivas.token, 'get', '/vendors/me', undefined, asBranch)).body.data.shop).toMatchObject({
    id: branch.id,
    approvalStatus: 'PENDING',
  });
  const open = await call(naivas.token, 'post', '/vendors/me/shop/status', { isOpen: true }, asBranch);
  expect(open.body.errorCode).toBe('VENDOR_NOT_ACTIVE');

  const nakuruCustomer = await verifiedCustomer(app, { place: PLACES.nakuru });
  const nearby = (
    await call(nakuruCustomer.token, 'get', `/vendors/nearby?addressId=${nakuruCustomer.addressId}&limit=50`)
  ).body.data;
  expect(nearby.map((s) => s.id)).not.toContain(branch.id);
  expect(
    (await call(nakuruCustomer.token, 'get', `/vendors/${branch.slug}?addressId=${nakuruCustomer.addressId}`)).status,
  ).toBe(404);
});

it('needs a reason to reject; approval makes the branch visible and openable', async () => {
  const noReason = await call(admin.token, 'post', `/admin/shops/${branch.id}/branch-decision`, { decision: 'REJECT' });
  expect(noReason.status).toBe(422);
  const detail = (await call(admin.token, 'get', `/admin/vendors/${naivas.userId}`)).body.data;
  expect(detail.branches.map((b) => b.approvalStatus)).toEqual(['APPROVED', 'PENDING']);

  const ok = await call(admin.token, 'post', `/admin/shops/${branch.id}/branch-decision`, { decision: 'APPROVE' });
  expect(ok.body.data).toEqual({ id: branch.id, approvalStatus: 'APPROVED' });
  const note = (
    await db.query(`SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'BRANCH_APPROVED'`, [naivas.userId])
  ).rows;
  expect(note).toHaveLength(1);

  const asBranch = { 'X-Shop-Id': branch.id };
  expect((await call(naivas.token, 'post', '/vendors/me/shop/status', { isOpen: true }, asBranch)).status).toBe(200);
  await createProduct(db, branch.id, { name: `Nakuru maize flour ${uniq()}` });
  const nakuruCustomer = await verifiedCustomer(app, { place: PLACES.nakuru });
  const nearby = (
    await call(nakuruCustomer.token, 'get', `/vendors/nearby?addressId=${nakuruCustomer.addressId}&limit=50`)
  ).body.data;
  expect(nearby.map((s) => s.id)).toContain(branch.id);
});

it('keeps each branch’s products separate and refuses another vendor’s branch', async () => {
  const mine = await call(naivas.token, 'get', '/vendors/me/products', undefined, { 'X-Shop-Id': branch.id });
  expect(mine.body.data.every((p) => p.name.startsWith('Nakuru maize flour'))).toBe(true);
  const main = await call(naivas.token, 'get', '/vendors/me/products');
  expect(main.body.data.some((p) => p.name.startsWith('Nakuru'))).toBe(false); // the first shop is the default

  const other = await vendorAccount(app, { place: PLACES.westlands, name: `Other Shop ${uniq()}` });
  const stolen = await call(other.token, 'get', '/vendors/me', undefined, { 'X-Shop-Id': branch.id });
  expect([stolen.status, stolen.body.errorCode]).toEqual([403, 'FORBIDDEN']);

  // One account, one wallet across branches; the admin list shows the vendor once.
  const wallet = await call(naivas.token, 'get', '/wallets/me', undefined, { 'X-Shop-Id': branch.id });
  const walletMain = await call(naivas.token, 'get', '/wallets/me');
  expect(wallet.body.data.balanceCents).toBe(walletMain.body.data.balanceCents);
  const vendors = (await call(admin.token, 'get', `/admin/vendors?q=${encodeURIComponent(brand)}`)).body.data;
  expect(vendors).toHaveLength(1);
  expect(vendors[0].branches).toEqual({ total: 2, pending: 0 });
});

it('limits pending branches and keeps names unique', async () => {
  const cat = (await db.query(`SELECT id FROM categories WHERE slug = 'groceries'`)).rows[0].id;
  const ask = (name) =>
    call(naivas.token, 'post', '/vendors/me/branches', {
      name,
      categoryId: cat,
      lat: PLACES.thika.lat,
      lng: PLACES.thika.lng,
      addressText: 'Thika town centre',
    });
  expect((await ask(`${brand} Nakuru`)).body.errorCode).toBe('SHOP_NAME_TAKEN');
  for (let i = 0; i < 3; i += 1) expect((await ask(`${brand} Thika ${i}`)).status).toBe(201);
  expect((await ask(`${brand} Thika 4`)).body.errorCode).toBe('INVALID_STATE');
});
