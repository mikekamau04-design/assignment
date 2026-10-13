'use strict';

/** HTTP helpers shared by API tests. */

const request = require('supertest');
const { uniq, kenyanPhone } = require('./fixtures');

const PASSWORD = 'Safari2026pass';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });

/** Registers a customer through the API and returns { user, token, email, phone }. */
async function registerCustomer(app, overrides = {}) {
  const body = {
    fullName: 'Test Customer',
    email: `customer-${uniq()}@example.com`,
    phone: kenyanPhone(),
    password: PASSWORD,
    countyId: 47,
    acceptTerms: true,
    ...overrides,
  };
  const res = await request(app).post('/api/v1/auth/register/customer').send(body);
  if (res.status !== 201) throw new Error(`Registration failed: ${JSON.stringify(res.body)}`);
  return { user: res.body.data.user, token: res.body.data.tokens.accessToken, email: body.email, phone: body.phone };
}

/** Creates an admin-dashboard account with `role` and signs it in. Returns { id, token }. */
async function adminLogin(app, { role = 'ADMIN', fullName = 'Grace Admin' } = {}) {
  const db = require('../../src/config/database');
  const users = require('../../src/models/user.model');
  const { hashPassword } = require('../../src/utils/password');
  const email = `admin-${uniq()}@africart.test`;
  const admin = await users.create(db, {
    fullName,
    email,
    phone: kenyanPhone(),
    passwordHash: await hashPassword(PASSWORD),
    emailVerified: true,
  });
  await users.addRole(db, admin.id, role);
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ identifier: email, password: PASSWORD, app: 'ADMIN' });
  return { id: admin.id, token: res.body.data.tokens.accessToken };
}

/**
 * An approved vendor with an open shop at `place`, signed in to the vendor app.
 * Returns { token, userId, shop }.
 */
async function vendorAccount(app, { place, name } = {}) {
  const db = require('../../src/config/database');
  const users = require('../../src/models/user.model');
  const { hashPassword } = require('../../src/utils/password');
  const { createVendorWithShop } = require('./fixtures');
  const { user, shop } = await createVendorWithShop(db, { place, name });
  await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [user.id, await hashPassword(PASSWORD)]);
  await users.addRole(db, user.id, 'VENDOR');
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ identifier: user.email, password: PASSWORD, app: 'VENDOR' });
  return { token: res.body.data.tokens.accessToken, userId: user.id, shop };
}

/** A verified rider, signed in to the rider app and ONLINE at `place`. Returns { token, userId }. */
async function riderAccount(app, { place, fullName = 'Test Rider' } = {}) {
  const db = require('../../src/config/database');
  const users = require('../../src/models/user.model');
  const { hashPassword } = require('../../src/utils/password');
  const { createRider } = require('./fixtures');
  const { user } = await createRider(db, { accountStatus: 'ACTIVE' });
  await db.query('UPDATE users SET password_hash = $2, full_name = $3 WHERE id = $1', [
    user.id,
    await hashPassword(PASSWORD),
    fullName,
  ]);
  await users.addRole(db, user.id, 'RIDER');
  const login = await request(app)
    .post('/api/v1/auth/login')
    .send({ identifier: user.email, password: PASSWORD, app: 'RIDER' });
  const token = login.body.data.tokens.accessToken;
  if (place) await request(app).post('/api/v1/riders/me/online').set(bearer(token)).send(place);
  return { token, userId: user.id };
}

/** A customer with a verified email and a saved address at `place` (default Nairobi CBD). */
async function verifiedCustomer(app, { place } = {}) {
  const db = require('../../src/config/database');
  const { PLACES } = require('./fixtures');
  const at = place || PLACES.nairobiCbd;
  const c = await registerCustomer(app);
  await db.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [c.user.id]);
  const addr = await request(app)
    .post('/api/v1/customers/me/addresses')
    .set(bearer(c.token))
    .send({ lat: at.lat, lng: at.lng, addressLine: 'Kenyatta Avenue, ICEA Building' });
  return { ...c, addressId: addr.body.data.id };
}

module.exports = { PASSWORD, bearer, registerCustomer, adminLogin, vendorAccount, riderAccount, verifiedCustomer };
