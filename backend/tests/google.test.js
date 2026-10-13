'use strict';

/**
 * Sign in with Google (customer app). Tests play Google: they create a signing key,
 * publish it as Google's keys, and sign ID tokens with it, so every check runs for real
 * (signature, issuer, audience, expiry, verified email). Then: new accounts (no password,
 * no phone), linking an existing customer account, refusing seller/staff emails, the
 * phone step before checkout, and deleting an account that has no password.
 */

const crypto = require('node:crypto');
const request = require('supertest');
const db = require('../src/config/database');
const google = require('../src/services/googleAuth.service');
const { createApp } = require('../src/app');
const { uniq, kenyanPhone } = require('./helpers/fixtures');
const { bearer, registerCustomer, vendorAccount } = require('./helpers/api');

const app = createApp();
const CLIENT = 'africart-test.apps.googleusercontent.com';
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = 'test-key-1';

beforeAll(() => {
  google._setKeySource(async () => ({
    jwks: { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' }] },
    maxAgeSeconds: 3600,
  }));
});
afterAll(() => db.close());

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function idToken(claims = {}, { key = privateKey, kid = KID } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const body = {
    iss: 'https://accounts.google.com',
    aud: CLIENT,
    sub: `g-${uniq()}`,
    email: `g${uniq()}@gmail.com`.toLowerCase(),
    email_verified: true,
    name: 'Achieng Wanjiru',
    iat: now,
    exp: now + 3600,
    ...claims,
  };
  const unsigned = `${b64({ alg: 'RS256', kid, typ: 'JWT' })}.${b64(body)}`;
  return {
    token: `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url')}`,
    claims: body,
  };
}
const signIn = (token, extra = {}) =>
  request(app)
    .post('/api/v1/auth/google')
    .send({ idToken: token, app: 'CUSTOMER', ...extra });

describe('a new customer', () => {
  it('needs the Terms accepted, then gets a verified account without password or phone', async () => {
    const { token, claims } = idToken();
    expect((await signIn(token)).body.errorCode).toBe('TERMS_REQUIRED');

    const res = await signIn(token, { acceptTerms: true });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ created: true, phoneRequired: true });
    expect(res.body.data.user).toMatchObject({
      fullName: 'Achieng Wanjiru',
      email: claims.email,
      phone: null,
      emailVerified: true,
      roles: ['CUSTOMER'],
    });
    expect(res.body.data.tokens.accessToken).toBeTruthy();
    const { rows } = await db.query('SELECT password_hash, google_sub FROM users WHERE email = $1', [claims.email]);
    expect(rows[0]).toEqual({ password_hash: null, google_sub: claims.sub });

    // Next time: the same Google account signs straight in.
    const again = await signIn(token);
    expect(again.status).toBe(200);
    expect(again.body.data.created).toBe(false);
  });

  it('must add a phone before checkout; the phone is set once and must be unique', async () => {
    const { token } = idToken();
    const t = (await signIn(token, { acceptTerms: true })).body.data.tokens.accessToken;
    const checkout = await request(app)
      .post('/api/v1/orders/checkout')
      .set({ ...bearer(t), 'Idempotency-Key': `g-${uniq()}` })
      .send({ addressId: crypto.randomUUID() });
    expect(checkout.body.errorCode).toBe('PHONE_REQUIRED');

    const taken = (await registerCustomer(app)).user.phone;
    expect(
      (await request(app).post('/api/v1/users/me/phone').set(bearer(t)).send({ phone: taken })).body.errorCode,
    ).toBe('PHONE_TAKEN');
    const phone = kenyanPhone();
    const ok = await request(app).post('/api/v1/users/me/phone').set(bearer(t)).send({ phone });
    expect(ok.status).toBe(200);
    expect(ok.body.data.phone).toBe(phone);
    expect(
      (await request(app).post('/api/v1/users/me/phone').set(bearer(t)).send({ phone: kenyanPhone() })).body.errorCode,
    ).toBe('PHONE_ALREADY_SET');
  });

  it('can delete the account by typing DELETE (it has no password)', async () => {
    const { token, claims } = idToken();
    const t = (await signIn(token, { acceptTerms: true })).body.data.tokens.accessToken;
    const res = await request(app).delete('/api/v1/users/me').set(bearer(t)).send({ confirm: 'DELETE' });
    expect(res.status).toBe(200);
    const { rows } = await db.query('SELECT google_sub FROM users WHERE email = $1', [claims.email]);
    expect(rows).toHaveLength(0); // the email was anonymised, and the Google link removed
    // Signing in with Google again makes a fresh account; the old one stays deleted.
    expect((await signIn(token, { acceptTerms: true })).status).toBe(201);
  });
});

describe('existing accounts', () => {
  it('links Google to an existing customer account with the same email', async () => {
    const c = await registerCustomer(app);
    const { token } = idToken({ email: c.user.email });
    const res = await signIn(token);
    expect(res.status).toBe(200);
    expect(res.body.data.user.id).toBe(c.user.id);
    expect(res.body.data.phoneRequired).toBe(false);
  });

  it('refuses seller, rider and staff emails (they sign in with their password)', async () => {
    const seller = await vendorAccount(app);
    const { rows } = await db.query('SELECT email FROM users WHERE id = $1', [seller.userId]);
    const res = await signIn(idToken({ email: rows[0].email }).token, { acceptTerms: true });
    expect(res.status).toBe(403);
    expect(res.body.errorCode).toBe('GOOGLE_NOT_ALLOWED');
  });

  it('refuses a suspended account', async () => {
    const c = await registerCustomer(app);
    await db.query(`UPDATE users SET status = 'SUSPENDED' WHERE id = $1`, [c.user.id]);
    expect((await signIn(idToken({ email: c.user.email }).token)).body.errorCode).toBe('ACCOUNT_SUSPENDED');
  });

  it('a Google-only account cannot be entered with a password', async () => {
    const { token, claims } = idToken();
    await signIn(token, { acceptTerms: true });
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ identifier: claims.email, password: 'Anything-2026', app: 'CUSTOMER' });
    expect(res.body.errorCode).toBe('INVALID_CREDENTIALS');
  });
});

describe('token checks', () => {
  const otherKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  it.each([
    ['a forged signature', () => idToken({}, { key: otherKey }).token],
    ['another app’s audience', () => idToken({ aud: 'someone-else.apps.googleusercontent.com' }).token],
    ['a foreign issuer', () => idToken({ iss: 'https://evil.example' }).token],
    ['an expired token', () => idToken({ exp: Math.floor(Date.now() / 1000) - 3600 }).token],
    ['an unverified email', () => idToken({ email_verified: false }).token],
    ['an unknown key', () => idToken({}, { kid: 'nope' }).token],
  ])('refuses %s', async (_, make) => {
    const res = await signIn(make(), { acceptTerms: true });
    expect(res.status).toBe(401);
    expect(res.body.errorCode).toBe('GOOGLE_TOKEN_INVALID');
  });

  it('is only for the customer app', async () => {
    const res = await signIn(idToken().token, { app: 'VENDOR' });
    expect(res.status).toBe(422);
  });
});
