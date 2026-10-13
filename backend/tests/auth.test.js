'use strict';

/**
 * Phase 3: authentication, sessions, verification and role/permission checks,
 * exercised through the real HTTP API against the real (embedded) database.
 */

const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const db = require('../src/config/database');
const config = require('../src/config');
const { createApp } = require('../src/app');
const emailOutbox = require('../src/providers/email').outbox;
const smsOutbox = require('../src/providers/sms').outbox;
const users = require('../src/models/user.model');
const { authenticate } = require('../src/middleware/authenticate');
const { requireApp, requirePermission, requireNotSuspended } = require('../src/middleware/authorize');
const { errorHandler } = require('../src/middleware/errorHandler');
const { createSuperAdmin } = require('../src/services/bootstrap.service');
const { hashPassword } = require('../src/utils/password');
const { uniq, kenyanPhone } = require('./helpers/fixtures');

const app = createApp();
const PASSWORD = 'Safari2026pass';

afterAll(() => db.close());

function newCustomer(overrides = {}) {
  return {
    fullName: 'Wanjiku Kamau',
    email: `wanjiku-${uniq()}@example.com`,
    phone: kenyanPhone(),
    password: PASSWORD,
    countyId: 47,
    acceptTerms: true,
    locationConsent: true,
    ...overrides,
  };
}

async function register(overrides) {
  const body = newCustomer(overrides);
  const res = await request(app).post('/api/v1/auth/register/customer').send(body);
  return { res, body };
}

function latestCode(outbox, to) {
  const msg = [...outbox].reverse().find((m) => m.to === to);
  if (!msg) throw new Error(`No message sent to ${to}`);
  return (msg.text || msg.message).match(/\b(\d{6})\b/)[1];
}

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

async function login(identifier, password = PASSWORD, app_ = 'CUSTOMER') {
  return request(app).post('/api/v1/auth/login').send({ identifier, password, app: app_ });
}

async function securityEventsFor(userId, type) {
  const { rows } = await db.query('SELECT * FROM security_events WHERE user_id = $1 AND type = $2', [userId, type]);
  return rows;
}

// -----------------------------------------------------------------------------
describe('customer registration', () => {
  it('creates the account, returns tokens and emails a verification code', async () => {
    const { res, body } = await register();

    expect(res.status).toBe(201);
    expect(res.body.data.user).toMatchObject({
      fullName: 'Wanjiku Kamau',
      email: body.email,
      phone: body.phone,
      emailVerified: false,
      roles: ['CUSTOMER'],
    });
    expect(res.body.data.user.passwordHash).toBeUndefined();
    expect(res.body.data.tokens).toMatchObject({ tokenType: 'Bearer' });
    expect(res.body.data.verification.emailSent).toBe(true);
    expect(latestCode(emailOutbox, body.email)).toMatch(/^\d{6}$/);

    const { rows } = await db.query(
      `SELECT c.county_id, array_agg(co.type::text ORDER BY co.type::text) AS consents
         FROM customers c JOIN consents co ON co.user_id = c.user_id
        WHERE c.user_id = $1 GROUP BY c.county_id`,
      [res.body.data.user.id],
    );
    expect(rows[0]).toEqual({ county_id: 47, consents: ['LOCATION', 'PRIVACY', 'TERMS'] });
  });

  it('normalises Kenyan phone formats and stores a password hash, never the password', async () => {
    const digits = String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
    const { res } = await register({ phone: `07${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5)}` });
    expect(res.status).toBe(201);
    expect(res.body.data.user.phone).toBe(`+2547${digits}`);

    const { rows } = await db.query('SELECT password_hash FROM users WHERE id = $1', [res.body.data.user.id]);
    expect(rows[0].password_hash).toMatch(/^\$argon2id\$/);
    expect(rows[0].password_hash).not.toContain(PASSWORD);
  });

  it.each([
    ['a non-Kenyan phone', { phone: '+14155550100' }, 'phone'],
    ['a weak password', { password: 'password1' }, 'password'],
    ['a password without digits', { password: 'onlyletters' }, 'password'],
    ['terms not accepted', { acceptTerms: false }, 'acceptTerms'],
    ['an invalid email', { email: 'not-an-email' }, 'email'],
    ['an unexpected field', { role: 'SUPER_ADMIN' }, ''],
  ])('rejects %s with field-level details', async (_label, overrides, field) => {
    const { res } = await register(overrides);
    expect(res.status).toBe(422);
    expect(res.body.errorCode).toBe('VALIDATION_ERROR');
    expect(res.body.details.map((d) => d.field)).toContain(field);
  });

  it('rejects a sub-county that is not in the chosen county', async () => {
    const { rows } = await db.query("SELECT id FROM sub_counties WHERE name = 'Kisauni'"); // Mombasa
    const { res } = await register({ countyId: 47, subCountyId: rows[0].id });
    expect(res.status).toBe(422);
    expect(res.body.errorCode).toBe('INVALID_LOCATION');
  });

  it('rejects a duplicate email (any letter case) and a duplicate phone (any format)', async () => {
    const { body } = await register();
    const dupEmail = await register({ email: body.email.toUpperCase() });
    expect(dupEmail.res.status).toBe(409);
    expect(dupEmail.res.body.errorCode).toBe('EMAIL_TAKEN');

    const dupPhone = await register({ phone: body.phone.replace('+254', '0') });
    expect(dupPhone.res.status).toBe(409);
    expect(dupPhone.res.body.errorCode).toBe('PHONE_TAKEN');
  });
});

// -----------------------------------------------------------------------------
describe('email and phone verification', () => {
  it('verifies email with the emailed code, only once', async () => {
    const { res, body } = await register();
    const token = res.body.data.tokens.accessToken;

    const wrong = await request(app).post('/api/v1/auth/email/verify').set(bearer(token)).send({ code: '000000' });
    expect(wrong.body.errorCode).toBe('CODE_INVALID');

    const code = latestCode(emailOutbox, body.email);
    const ok = await request(app).post('/api/v1/auth/email/verify').set(bearer(token)).send({ code });
    expect(ok.status).toBe(200);

    const me = await request(app).get('/api/v1/auth/me').set(bearer(token));
    expect(me.body.data.emailVerified).toBe(true);

    const again = await request(app).post('/api/v1/auth/email/verify').set(bearer(token)).send({ code });
    expect(again.body.errorCode).toBe('ALREADY_VERIFIED');
  });

  it('locks a code after too many wrong attempts, even if the right code is sent later', async () => {
    const { res, body } = await register();
    const token = res.body.data.tokens.accessToken;
    const code = latestCode(emailOutbox, body.email);
    const wrongCode = code === '111111' ? '222222' : '111111';

    const codes = [];
    for (let i = 0; i < 5; i += 1) {
      const r = await request(app).post('/api/v1/auth/email/verify').set(bearer(token)).send({ code: wrongCode });
      codes.push(r.body.errorCode);
    }
    expect(codes.slice(0, 4)).toEqual(Array(4).fill('CODE_INVALID'));
    expect(codes[4]).toBe('CODE_ATTEMPTS_EXCEEDED');

    const right = await request(app).post('/api/v1/auth/email/verify').set(bearer(token)).send({ code });
    expect(right.body.errorCode).toBe('CODE_ATTEMPTS_EXCEEDED');
  });

  it('refuses to send codes too quickly', async () => {
    const { res } = await register();
    const resend = await request(app)
      .post('/api/v1/auth/email/send-code')
      .set(bearer(res.body.data.tokens.accessToken));
    expect(resend.status).toBe(429);
    expect(resend.body.errorCode).toBe('TOO_MANY_CODES');
  });

  it('verifies the phone number with an SMS code', async () => {
    const { res, body } = await register();
    const token = res.body.data.tokens.accessToken;

    const send = await request(app).post('/api/v1/auth/phone/send-code').set(bearer(token));
    expect(send.status).toBe(200);
    const code = latestCode(smsOutbox, body.phone);

    const ok = await request(app).post('/api/v1/auth/phone/verify').set(bearer(token)).send({ code });
    expect(ok.body.data.phoneVerified).toBe(true);
  });
});

// -----------------------------------------------------------------------------
describe('sign-in', () => {
  let account;
  beforeAll(async () => {
    account = (await register()).body;
  });

  it('accepts email or phone (in local format) as the identifier', async () => {
    const byEmail = await login(account.email.toUpperCase());
    expect(byEmail.status).toBe(200);
    expect(byEmail.body.data.user.email).toBe(account.email);

    const byPhone = await login(account.phone.replace('+254', '0'));
    expect(byPhone.status).toBe(200);
  });

  it('gives the same answer for a wrong password and an unknown account', async () => {
    const wrong = await login(account.email, 'WrongPass123');
    const unknown = await login(`nobody-${uniq()}@example.com`, 'WrongPass123');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.message).toBe(unknown.body.message);
    expect(wrong.body.errorCode).toBe('INVALID_CREDENTIALS');
  });

  it('does not let a customer into the vendor, rider or admin apps', async () => {
    for (const other of ['VENDOR', 'RIDER', 'ADMIN']) {
      const res = await login(account.email, PASSWORD, other);
      expect(res.status).toBe(403);
      expect(res.body.errorCode).toBe('APP_ACCESS_DENIED');
    }
    const user = await users.findByEmail(db, account.email);
    expect(await securityEventsFor(user.id, 'ADMIN_ACCESS_DENIED')).toHaveLength(1);
  });

  it('locks the account after 5 wrong passwords, then refuses even the right one', async () => {
    const victim = (await register()).body;
    const results = [];
    for (let i = 0; i < 5; i += 1) results.push((await login(victim.email, 'WrongPass123')).body.errorCode);
    expect(results).toEqual([...Array(4).fill('INVALID_CREDENTIALS'), 'ACCOUNT_LOCKED']);

    const right = await login(victim.email);
    expect(right.status).toBe(423);
    expect(right.body.errorCode).toBe('ACCOUNT_LOCKED');

    const user = await users.findByEmail(db, victim.email);
    const events = await securityEventsFor(user.id, 'ACCOUNT_LOCKOUT');
    expect(events[0]).toMatchObject({ severity: 'MEDIUM', classification: 'SUSPICIOUS' });

    const { rows } = await db.query('SELECT count(*) AS n FROM login_attempts WHERE user_id = $1 AND NOT success', [
      user.id,
    ]);
    expect(rows[0].n).toBe(6);
  });

  it('blocks a suspended account at sign-in', async () => {
    const acct = (await register()).body;
    await db.query(`UPDATE users SET status = 'SUSPENDED' WHERE email = $1`, [acct.email]);
    const res = await login(acct.email);
    expect(res.status).toBe(403);
    expect(res.body.errorCode).toBe('ACCOUNT_SUSPENDED');
  });
});

// -----------------------------------------------------------------------------
describe('access tokens and sessions', () => {
  it('requires a token and rejects missing, tampered and expired ones', async () => {
    const none = await request(app).get('/api/v1/auth/me');
    expect(none.body.errorCode).toBe('UNAUTHENTICATED');

    const { res } = await register();
    const token = res.body.data.tokens.accessToken;
    const [h, p, s] = token.split('.');
    const forged = await request(app)
      .get('/api/v1/auth/me')
      .set(bearer(`${h}.${p}.${s.slice(0, -4)}AAAA`));
    expect(forged.body.errorCode).toBe('TOKEN_INVALID');

    const decoded = jwt.decode(token);
    const expired = jwt.sign(
      { app: decoded.app, sid: decoded.sid, exp: Math.floor(Date.now() / 1000) - 60 },
      config.auth.accessSecret,
      { subject: decoded.sub, issuer: config.auth.issuer, audience: 'africart-apps' },
    );
    const exp = await request(app).get('/api/v1/auth/me').set(bearer(expired));
    expect(exp.status).toBe(401);
    expect(exp.body.errorCode).toBe('TOKEN_EXPIRED');
  });

  it('rotates refresh tokens and detects reuse of an old one (possible theft)', async () => {
    const { res } = await register();
    const first = res.body.data.tokens;

    const r1 = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: first.refreshToken });
    expect(r1.status).toBe(200);
    const second = r1.body.data.tokens;
    expect(second.refreshToken).not.toBe(first.refreshToken);

    // The rotated-out session no longer authenticates; the new one does.
    expect((await request(app).get('/api/v1/auth/me').set(bearer(first.accessToken))).body.errorCode).toBe(
      'SESSION_REVOKED',
    );
    expect((await request(app).get('/api/v1/auth/me').set(bearer(second.accessToken))).status).toBe(200);

    // Replaying the old refresh token ends the whole chain, including the newest session.
    const replay = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: first.refreshToken });
    expect(replay.body.errorCode).toBe('REFRESH_TOKEN_REUSED');
    expect((await request(app).get('/api/v1/auth/me').set(bearer(second.accessToken))).body.errorCode).toBe(
      'SESSION_REVOKED',
    );
    expect(
      (await request(app).post('/api/v1/auth/refresh').send({ refreshToken: second.refreshToken })).body.errorCode,
    ).toBe('SESSION_REVOKED');

    const events = await securityEventsFor(res.body.data.user.id, 'REFRESH_TOKEN_REUSE');
    expect(events[0]).toMatchObject({ severity: 'HIGH', classification: 'POTENTIAL_THREAT' });
  });

  it('signs out one session, lists sessions, and can end another device', async () => {
    const { res, body } = await register();
    const phoneSession = res.body.data.tokens.accessToken;
    const tablet = (await login(body.email)).body.data.tokens.accessToken;

    const list = await request(app).get('/api/v1/auth/sessions').set(bearer(tablet));
    expect(list.body.data).toHaveLength(2);
    const other = list.body.data.find((s) => !s.current);

    const del = await request(app).delete(`/api/v1/auth/sessions/${other.id}`).set(bearer(tablet));
    expect(del.status).toBe(200);
    expect((await request(app).get('/api/v1/auth/me').set(bearer(phoneSession))).body.errorCode).toBe(
      'SESSION_REVOKED',
    );

    await request(app).post('/api/v1/auth/logout').set(bearer(tablet));
    expect((await request(app).get('/api/v1/auth/me').set(bearer(tablet))).body.errorCode).toBe('SESSION_REVOKED');
  });

  it('applies a suspension immediately, without waiting for the token to expire', async () => {
    const { res } = await register();
    const token = res.body.data.tokens.accessToken;
    expect((await request(app).get('/api/v1/auth/me').set(bearer(token))).status).toBe(200);

    await db.query(`UPDATE users SET status = 'SUSPENDED' WHERE id = $1`, [res.body.data.user.id]);
    const after = await request(app).get('/api/v1/auth/me').set(bearer(token));
    expect(after.body.errorCode).toBe('ACCOUNT_SUSPENDED');
  });
});

// -----------------------------------------------------------------------------
describe('passwords', () => {
  it('answers "forgot password" identically for known and unknown emails', async () => {
    const { body } = await register();
    const known = await request(app).post('/api/v1/auth/password/forgot').send({ email: body.email });
    const unknown = await request(app)
      .post('/api/v1/auth/password/forgot')
      .send({ email: `ghost-${uniq()}@example.com` });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(known.body.message).toBe(unknown.body.message);
  });

  it('resets the password with the emailed code and signs out every session', async () => {
    const { res, body } = await register();
    const oldToken = res.body.data.tokens.accessToken;
    await db.query("UPDATE verification_codes SET created_at = created_at - interval '2 minutes' WHERE user_id = $1", [
      res.body.data.user.id,
    ]);

    await request(app).post('/api/v1/auth/password/forgot').send({ email: body.email });
    const code = [...emailOutbox].reverse().find((m) => m.to === body.email && /reset/i.test(m.subject));
    const resetCode = code.text.match(/\b(\d{6})\b/)[1];

    const reset = await request(app)
      .post('/api/v1/auth/password/reset')
      .send({ email: body.email, code: resetCode, newPassword: 'NewSafari2026' });
    expect(reset.status).toBe(200);

    expect((await request(app).get('/api/v1/auth/me').set(bearer(oldToken))).body.errorCode).toBe('SESSION_REVOKED');
    expect((await login(body.email)).status).toBe(401);
    expect((await login(body.email, 'NewSafari2026')).status).toBe(200);
  });

  it('changes the password when the current one is correct and keeps this session', async () => {
    const { res, body } = await register();
    const token = res.body.data.tokens.accessToken;

    const wrong = await request(app)
      .post('/api/v1/auth/password/change')
      .set(bearer(token))
      .send({ currentPassword: 'Nope12345', newPassword: 'Another2026x' });
    expect(wrong.body.errorCode).toBe('INVALID_CREDENTIALS');

    const ok = await request(app)
      .post('/api/v1/auth/password/change')
      .set(bearer(token))
      .send({ currentPassword: PASSWORD, newPassword: 'Another2026x' });
    expect(ok.status).toBe(200);
    expect((await request(app).get('/api/v1/auth/me').set(bearer(token))).status).toBe(200);
    expect((await login(body.email, 'Another2026x')).status).toBe(200);
  });
});

// -----------------------------------------------------------------------------
describe('roles and permissions (RBAC)', () => {
  // A throwaway app with protected routes, to test the guards in isolation.
  const guarded = express();
  guarded.use(express.json());
  guarded.get('/vendors-approve', authenticate, requirePermission('vendors.approve'), (req, res) =>
    res.json({ ok: 1 }),
  );
  guarded.get('/settings-edit', authenticate, requirePermission('settings.edit'), (req, res) => res.json({ ok: 1 }));
  guarded.get('/customer-only', authenticate, requireApp('CUSTOMER'), requireNotSuspended('CUSTOMER'), (req, res) =>
    res.json({ ok: 1 }),
  );
  guarded.use(errorHandler);

  async function adminAccount(role) {
    const email = `${role.toLowerCase()}-${uniq()}@africart.test`;
    if (role === 'SUPER_ADMIN') {
      await createSuperAdmin({ fullName: 'Super Admin', email, phone: kenyanPhone(), password: PASSWORD });
    } else {
      const user = await users.create(db, {
        fullName: 'John Admin',
        email,
        phone: kenyanPhone(),
        passwordHash: await hashPassword(PASSWORD),
        emailVerified: true,
      });
      await users.addRole(db, user.id, role);
    }
    const res = await login(email, PASSWORD, 'ADMIN');
    expect(res.status).toBe(200);
    return res.body.data.tokens.accessToken;
  }

  it('lets an Admin approve vendors but not change platform settings', async () => {
    const token = await adminAccount('ADMIN');
    expect((await request(guarded).get('/vendors-approve').set(bearer(token))).status).toBe(200);
    const denied = await request(guarded).get('/settings-edit').set(bearer(token));
    expect(denied.status).toBe(403);
    expect(denied.body.errorCode).toBe('FORBIDDEN');
  });

  it('lets a Super Admin do both, and lists their permissions on /auth/me', async () => {
    const token = await adminAccount('SUPER_ADMIN');
    expect((await request(guarded).get('/vendors-approve').set(bearer(token))).status).toBe(200);
    expect((await request(guarded).get('/settings-edit').set(bearer(token))).status).toBe(200);

    const me = await request(app).get('/api/v1/auth/me').set(bearer(token));
    expect(me.body.data.roles).toEqual(['SUPER_ADMIN']);
    expect(me.body.data.permissions).toEqual(expect.arrayContaining(['settings.edit', 'commissions.edit']));
  });

  it('records admin sign-ins in the tamper-evident audit log', async () => {
    await adminAccount('ADMIN');
    const { rows } = await db.query(
      `SELECT actor_name, actor_role, ip FROM audit_logs WHERE action = 'ADMIN_SIGNED_IN' ORDER BY id DESC LIMIT 1`,
    );
    expect(rows[0]).toMatchObject({ actor_name: 'John Admin', actor_role: 'ADMIN' });
    expect((await db.query('SELECT * FROM verify_audit_chain()')).rows).toEqual([]);
  });

  it('never gives permissions to customer tokens', async () => {
    const { res } = await register();
    const denied = await request(guarded).get('/vendors-approve').set(bearer(res.body.data.tokens.accessToken));
    expect(denied.status).toBe(403);
    const { rows } = await db.query(`SELECT 1 FROM security_events WHERE user_id = $1 AND type = 'FORBIDDEN_ACCESS'`, [
      res.body.data.user.id,
    ]);
    expect(rows).toHaveLength(1);
  });

  it('blocks restricted actions during a role suspension (rule 10)', async () => {
    const { res } = await register();
    const token = res.body.data.tokens.accessToken;
    expect((await request(guarded).get('/customer-only').set(bearer(token))).status).toBe(200);

    const admin = await users.create(db, {
      fullName: 'Suspending Admin',
      email: `sa-${uniq()}@africart.test`,
      phone: kenyanPhone(),
      passwordHash: 'x',
    });
    await db.query(
      `INSERT INTO suspensions (user_id, subject_type, reason, suspended_by, expires_at)
       VALUES ($1, 'CUSTOMER', 'Chargeback fraud investigation', $2, now() + interval '7 days')`,
      [res.body.data.user.id, admin.id],
    );
    const blocked = await request(guarded).get('/customer-only').set(bearer(token));
    expect(blocked.status).toBe(403);
    expect(blocked.body.errorCode).toBe('ROLE_SUSPENDED');
    expect(blocked.body.message).toContain('Chargeback fraud investigation');
  });
});

// -----------------------------------------------------------------------------
describe('rate limiting on sensitive endpoints', () => {
  it('limits password-reset requests per network', async () => {
    const statuses = [];
    for (let i = 0; i < 16; i += 1) {
      const r = await request(app)
        .post('/api/v1/auth/password/forgot')
        .set('X-Test-Rate-Limit', 'on')
        .send({ email: 'not-valid' });
      statuses.push(r.status);
    }
    expect(statuses.slice(0, 15).every((s) => s === 422)).toBe(true);
    expect(statuses[15]).toBe(429);
  });
});

// -----------------------------------------------------------------------------
describe('locations (Kenya only)', () => {
  it("lists the 47 counties and a county's sub-counties", async () => {
    const counties = await request(app).get('/api/v1/locations/counties');
    expect(counties.body.data).toHaveLength(47);
    expect(counties.headers['cache-control']).toContain('max-age=3600');
    expect(counties.body.data.find((c) => c.id === 47)).toMatchObject({ name: 'Nairobi' });

    const subs = await request(app).get('/api/v1/locations/counties/47/sub-counties');
    expect(subs.body.data).toHaveLength(17);
    expect(subs.body.data.map((s) => s.name)).toContain('Westlands');
  });

  it('returns 404 for an unknown county and 422 for a malformed one', async () => {
    expect((await request(app).get('/api/v1/locations/counties/99/sub-counties')).status).toBe(404);
    expect((await request(app).get('/api/v1/locations/counties/abc/sub-counties')).status).toBe(422);
  });
});
