'use strict';

/**
 * The real outside services (M-Pesa Daraja, Firebase Cloud Messaging,
 * Africa's Talking SMS, SMTP email) and the production configuration checks.
 * Nothing leaves the machine: `fetch` is replaced by a fake that records each
 * request and answers like the real service, so we check exactly what we send
 * and how we read the answers.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** Requires a module with extra environment variables, using a fresh copy of the config. */
function loadWith(env, modulePath, mocks = {}) {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  let mod;
  try {
    Object.assign(process.env, env);
    jest.isolateModules(() => {
      for (const [name, factory] of Object.entries(mocks)) jest.doMock(name, factory);
      mod = require(modulePath);
    });
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  return mod;
}

/** A fake fetch that answers each call with the next prepared response. */
function fakeFetch(...responses) {
  const calls = [];
  const fn = jest.fn(async (url, init = {}) => {
    calls.push({ url: String(url), ...init });
    const r = responses.shift();
    if (!r) throw new Error(`Unexpected request to ${url}`);
    const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {});
    return new Response(body, { status: r.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  });
  fn.calls = calls;
  return fn;
}

const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
});

// -----------------------------------------------------------------------------
describe('M-Pesa (Daraja)', () => {
  const ENV = {
    PAYMENT_PROVIDER: 'mpesa',
    MPESA_ENV: 'sandbox',
    MPESA_CONSUMER_KEY: 'ck_test',
    MPESA_CONSUMER_SECRET: 'cs_test',
    MPESA_SHORTCODE: '174379',
    MPESA_PASSKEY: 'pass-key',
    MPESA_CALLBACK_TOKEN: 'c'.repeat(40),
    PUBLIC_API_BASE_URL: 'https://api.africart.example/',
    MPESA_B2C_SHORTCODE: '600000',
    MPESA_B2C_INITIATOR_NAME: 'apiop',
    MPESA_B2C_SECURITY_CREDENTIAL: 'encrypted-credential',
  };
  const mpesa = () => loadWith(ENV, '../src/providers/payments/mpesa');
  const token = { body: { access_token: 'tok-1', expires_in: '3599' } };

  it('uses Nairobi time for the Daraja timestamp', () => {
    expect(mpesa().timestamp(new Date('2026-10-04T21:30:05Z'))).toBe('20261005003005');
  });

  it('sends an STK Push with the right password, whole shillings and the secret callback URL', async () => {
    const m = mpesa();
    global.fetch = fakeFetch(token, {
      body: { ResponseCode: '0', CheckoutRequestID: 'ws_CO_1', MerchantRequestID: 'm-1', CustomerMessage: 'Success' },
    });
    const out = await m.initiate({
      amountCents: 125_000,
      phone: '+254712345678',
      reference: 'AFC-20261004-0001',
      description: 'AfriCart order',
    });
    expect(out).toEqual({ providerRequestId: 'ws_CO_1', merchantRequestId: 'm-1', customerMessage: 'Success' });

    const [auth, stk] = global.fetch.calls;
    expect(auth.url).toBe('https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials');
    expect(auth.method).toBe('GET');
    expect(auth.headers.Authorization).toBe(`Basic ${Buffer.from('ck_test:cs_test').toString('base64')}`);

    expect(stk.url).toBe('https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest');
    expect(stk.headers.Authorization).toBe('Bearer tok-1');
    const b = JSON.parse(stk.body);
    expect(b.Timestamp).toMatch(/^\d{14}$/);
    expect(Buffer.from(b.Password, 'base64').toString()).toBe(`174379pass-key${b.Timestamp}`);
    expect(b).toMatchObject({
      BusinessShortCode: '174379',
      TransactionType: 'CustomerPayBillOnline',
      Amount: 1250,
      PartyA: '254712345678',
      PartyB: '174379',
      PhoneNumber: '254712345678',
      CallBackURL: `https://api.africart.example/api/v1/payments/mpesa/callback/${'c'.repeat(40)}`,
    });
    expect(b.AccountReference.length).toBeLessThanOrEqual(12);
    expect(b.TransactionDesc.length).toBeLessThanOrEqual(13);
  });

  it('reuses the access token until it expires', async () => {
    const m = mpesa();
    const ok = { body: { ResponseCode: '0', CheckoutRequestID: 'x', MerchantRequestID: 'y' } };
    global.fetch = fakeFetch(token, ok, ok);
    await m.initiate({ amountCents: 100, phone: '+254700000001', reference: 'r' });
    await m.initiate({ amountCents: 100, phone: '+254700000001', reference: 'r' });
    expect(global.fetch.calls.filter((c) => c.url.includes('/oauth/'))).toHaveLength(1);
  });

  it('never rounds money: fractional shillings are refused before anything is sent', async () => {
    const m = mpesa();
    global.fetch = fakeFetch();
    await expect(m.initiate({ amountCents: 4550, phone: '+254700000001', reference: 'r' })).rejects.toThrow(
      /whole shillings/,
    );
    await expect(m.payout({ amountCents: 4550, phone: '+254700000001' })).rejects.toThrow(/whole shillings/);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('reports a rejected request and an outage clearly', async () => {
    const m = mpesa();
    global.fetch = fakeFetch(token, {
      status: 400,
      body: { errorCode: '400.002.02', errorMessage: 'Bad Request - Invalid PhoneNumber' },
    });
    await expect(m.initiate({ amountCents: 100, phone: '+254700000001', reference: 'r' })).rejects.toThrow(
      'Invalid PhoneNumber',
    );
    global.fetch = fakeFetch({ status: 503, body: '<html>Service Unavailable</html>' });
    await expect(m.query('ws_CO_1')).rejects.toThrow('HTTP 503');
  });

  it('refuses to start without a valid consumer key', async () => {
    const m = mpesa();
    global.fetch = fakeFetch({
      status: 400,
      body: { errorCode: '400.008.01', errorMessage: 'Invalid Authentication' },
    });
    await expect(m.initiate({ amountCents: 100, phone: '+254700000001', reference: 'r' })).rejects.toThrow(
      /access token/,
    );
  });

  it('reads STK Query answers: still waiting, paid, cancelled by the customer', async () => {
    const m = mpesa();
    global.fetch = fakeFetch(
      token,
      { status: 500, body: { errorCode: '500.001.1001', errorMessage: 'The transaction is being processed' } },
      { body: { ResultCode: '0', ResultDesc: 'The service request is processed successfully.' } },
      { body: { ResultCode: '1032', ResultDesc: 'Request cancelled by user' } },
    );
    expect(await m.query('a')).toMatchObject({ state: 'PENDING', resultCode: null });
    expect(await m.query('a')).toMatchObject({ state: 'SUCCESSFUL', resultCode: '0' });
    expect(await m.query('a')).toMatchObject({
      state: 'FAILED',
      resultCode: '1032',
      resultDesc: 'Request cancelled by user',
    });
    expect(JSON.parse(global.fetch.calls[1].body).CheckoutRequestID).toBe('a');
  });

  it('parses the STK callback Safaricom posts', () => {
    const m = mpesa();
    const paid = {
      Body: {
        stkCallback: {
          MerchantRequestID: 'm-1',
          CheckoutRequestID: 'ws_CO_1',
          ResultCode: 0,
          ResultDesc: 'The service request is processed successfully.',
          CallbackMetadata: {
            Item: [
              { Name: 'Amount', Value: 1250 },
              { Name: 'MpesaReceiptNumber', Value: 'TJ4ABC123' },
              { Name: 'TransactionDate', Value: 20261004143000 },
              { Name: 'PhoneNumber', Value: 254712345678 },
            ],
          },
        },
      },
    };
    expect(m.parseCallback(paid)).toEqual({
      providerRequestId: 'ws_CO_1',
      resultCode: '0',
      resultDesc: 'The service request is processed successfully.',
      amountCents: 125_000,
      receipt: 'TJ4ABC123',
      phone: '+254712345678',
    });
    const cancelled = {
      Body: {
        stkCallback: { CheckoutRequestID: 'ws_CO_2', ResultCode: 1032, ResultDesc: 'Request cancelled by user' },
      },
    };
    expect(m.parseCallback(cancelled)).toMatchObject({ resultCode: '1032', amountCents: null, receipt: null });
    expect(m.parseCallback({})).toBeNull();
    expect(m.parseCallback({ Body: { stkCallback: {} } })).toBeNull();
  });

  it('sends B2C payouts with result URLs, and reads their results', async () => {
    const m = mpesa();
    global.fetch = fakeFetch(token, {
      body: { ResponseCode: '0', ConversationID: 'AG_1', OriginatorConversationID: 'oc-1' },
    });
    expect(await m.payout({ amountCents: 50_000, phone: '+254711000222', remarks: 'Withdrawal' })).toEqual({
      state: 'PROCESSING',
      conversationId: 'AG_1',
      originatorConversationId: 'oc-1',
    });
    const b = JSON.parse(global.fetch.calls[1].body);
    expect(global.fetch.calls[1].url).toBe('https://sandbox.safaricom.co.ke/mpesa/b2c/v1/paymentrequest');
    expect(b).toMatchObject({
      CommandID: 'BusinessPayment',
      Amount: 500,
      PartyA: '600000',
      PartyB: '254711000222',
      InitiatorName: 'apiop',
    });
    expect(b.ResultURL).toMatch(/\/payments\/mpesa\/b2c-result\/c{40}$/);
    expect(b.QueueTimeOutURL).toMatch(/\/payments\/mpesa\/b2c-timeout\/c{40}$/);

    expect(
      m.parseB2cResult({
        Result: { ConversationID: 'AG_1', ResultCode: 0, ResultDesc: 'ok', TransactionID: 'TJ4XYZ' },
      }),
    ).toEqual({
      conversationId: 'AG_1',
      resultCode: '0',
      resultDesc: 'ok',
      providerReference: 'TJ4XYZ',
    });
    expect(m.parseB2cResult({})).toBeNull();
  });

  it('treats a rejected payout as failed, and refuses payouts when B2C is not configured', async () => {
    const m = mpesa();
    global.fetch = fakeFetch(token, {
      body: { ResponseCode: '1', ResponseDescription: 'Insufficient funds in utility account' },
    });
    expect(await m.payout({ amountCents: 100, phone: '+254700000001' })).toEqual({
      state: 'FAILED',
      resultDesc: 'Insufficient funds in utility account',
    });
    const bare = loadWith({ ...ENV, MPESA_B2C_SHORTCODE: '' }, '../src/providers/payments/mpesa');
    await expect(bare.payout({ amountCents: 100, phone: '+254700000001' })).rejects.toThrow(/B2C is not configured/);
  });

  it('uses the production Daraja address in production mode', async () => {
    const m = loadWith({ ...ENV, MPESA_ENV: 'production' }, '../src/providers/payments/mpesa');
    global.fetch = fakeFetch(token, { body: { ResultCode: '0' } });
    await m.query('a');
    expect(global.fetch.calls[0].url).toMatch(/^https:\/\/api\.safaricom\.co\.ke\//);
  });
});

// -----------------------------------------------------------------------------
describe('Firebase Cloud Messaging', () => {
  let dir;
  let keyFile;
  let publicKey;
  beforeAll(() => {
    const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    publicKey = pair.publicKey;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'africart-fcm-'));
    keyFile = path.join(dir, 'service-account.json');
    fs.writeFileSync(
      keyFile,
      JSON.stringify({
        project_id: 'africart-test',
        client_email: 'push@africart-test.iam.gserviceaccount.com',
        private_key: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
      }),
    );
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const push = (env = {}) =>
    loadWith({ PUSH_PROVIDER: 'fcm', FIREBASE_SERVICE_ACCOUNT_PATH: keyFile, ...env }, '../src/providers/push');

  it('signs in with a service-account JWT and sends a message with string data', async () => {
    const p = push();
    global.fetch = fakeFetch(
      { body: { access_token: 'g-token', expires_in: 3599 } },
      { body: { name: 'projects/x/messages/1' } },
    );
    expect(
      await p.send({
        token: 'device-1',
        title: 'New order',
        body: 'AFC-1 is waiting',
        data: { orderId: 'o-1', count: 2 },
      }),
    ).toEqual({ ok: true });

    const [auth, send] = global.fetch.calls;
    expect(auth.url).toBe('https://oauth2.googleapis.com/token');
    const assertion = new URLSearchParams(String(auth.body)).get('assertion');
    const [h, c, sig] = assertion.split('.');
    expect(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${c}`), publicKey, Buffer.from(sig, 'base64url'))).toBe(true);
    const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
    expect(claims).toMatchObject({
      iss: 'push@africart-test.iam.gserviceaccount.com',
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
    });
    expect(claims.exp - claims.iat).toBe(3600);

    expect(send.url).toBe('https://fcm.googleapis.com/v1/projects/africart-test/messages:send');
    expect(send.headers.Authorization).toBe('Bearer g-token');
    const { message } = JSON.parse(send.body);
    expect(message).toMatchObject({
      token: 'device-1',
      notification: { title: 'New order', body: 'AFC-1 is waiting' },
    });
    expect(message.data).toEqual({ orderId: 'o-1', count: '2' });
  });

  it('reports an uninstalled app so its token can be forgotten, but not a temporary failure', async () => {
    const p = push();
    global.fetch = fakeFetch(
      { body: { access_token: 'g', expires_in: 3599 } },
      { status: 404, body: { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } } },
      { status: 503, body: { error: { status: 'UNAVAILABLE' } } },
    );
    expect(await p.send({ token: 'old', title: 't', body: 'b' })).toMatchObject({ ok: false, invalidToken: true });
    expect(await p.send({ token: 'ok', title: 't', body: 'b' })).toEqual({
      ok: false,
      invalidToken: false,
      error: 'FCM 503 UNAVAILABLE',
    });
  });

  it('explains a missing or broken service-account file', async () => {
    await expect(
      push({ FIREBASE_SERVICE_ACCOUNT_PATH: '' }).send({ token: 't', title: 't', body: 'b' }),
    ).rejects.toThrow(/FIREBASE_SERVICE_ACCOUNT_PATH/);
    const broken = path.join(dir, 'broken.json');
    fs.writeFileSync(broken, JSON.stringify({ project_id: 'x' }));
    await expect(
      push({ FIREBASE_SERVICE_ACCOUNT_PATH: broken }).send({ token: 't', title: 't', body: 'b' }),
    ).rejects.toThrow(/missing client_email/);
  });

  it('can be switched off or only logged', async () => {
    expect(await push({ PUSH_PROVIDER: 'none' }).send({ token: 't', title: 't', body: 'b' })).toMatchObject({
      ok: false,
    });
    expect(push({ PUSH_PROVIDER: 'none' }).enabled()).toBe(false);
    expect(await push({ PUSH_PROVIDER: 'log' }).send({ token: 't', title: 't', body: 'b' })).toEqual({ ok: true });
  });
});

// -----------------------------------------------------------------------------
describe("Africa's Talking SMS", () => {
  const sms = (env = {}) =>
    loadWith(
      {
        SMS_PROVIDER: 'africastalking',
        AT_USERNAME: 'sandbox',
        AT_API_KEY: 'at-key',
        AT_SENDER_ID: 'AFRICART',
        ...env,
      },
      '../src/providers/sms',
    );
  const accepted = {
    body: { SMSMessageData: { Recipients: [{ statusCode: 101, status: 'Success', number: '+254712345678' }] } },
  };

  it('sends through the sandbox with the API key, recipient, text and sender ID', async () => {
    global.fetch = fakeFetch(accepted);
    await sms().send({ to: '+254712345678', message: 'Your AfriCart code is 123456' });
    const [call] = global.fetch.calls;
    expect(call.url).toBe('https://api.sandbox.africastalking.com/version1/messaging');
    expect(call.headers.apiKey).toBe('at-key');
    const form = new URLSearchParams(String(call.body));
    expect(Object.fromEntries(form)).toEqual({
      username: 'sandbox',
      to: '+254712345678',
      message: 'Your AfriCart code is 123456',
      from: 'AFRICART',
    });
  });

  it('uses the live address for a real account', async () => {
    global.fetch = fakeFetch(accepted);
    await sms({ AT_USERNAME: 'africart', AT_SENDER_ID: '' }).send({ to: '+254712345678', message: 'x' });
    expect(global.fetch.calls[0].url).toBe('https://api.africastalking.com/version1/messaging');
    expect(new URLSearchParams(String(global.fetch.calls[0].body)).has('from')).toBe(false);
  });

  it('fails loudly when a message is not accepted, without printing the full number', async () => {
    global.fetch = fakeFetch({
      body: { SMSMessageData: { Recipients: [{ statusCode: 406, status: 'UserInBlacklist' }] } },
    });
    const err = await sms()
      .send({ to: '+254712345678', message: 'x' })
      .catch((e) => e);
    expect(err.message).toMatch(/UserInBlacklist/);
    expect(err.message).not.toContain('712345678');
    global.fetch = fakeFetch({ status: 401, body: 'The supplied authentication is invalid' });
    await expect(sms().send({ to: '+254712345678', message: 'x' })).rejects.toThrow('HTTP 401');
  });
});

// -----------------------------------------------------------------------------
describe('SMTP email', () => {
  it('sends through the configured server with the AfriCart sender address', async () => {
    const sendMail = jest.fn().mockResolvedValue({ messageId: '1' });
    const createTransport = jest.fn(() => ({ sendMail }));
    const email = loadWith(
      {
        EMAIL_PROVIDER: 'smtp',
        EMAIL_HOST: 'smtp.example.com',
        EMAIL_PORT: '465',
        EMAIL_SECURE: 'true',
        EMAIL_USER: 'apikey',
        EMAIL_PASSWORD: 'secret',
        EMAIL_FROM: 'AfriCart <hello@africart.co.ke>',
      },
      '../src/providers/email',
      { nodemailer: () => ({ createTransport }) },
    );
    await email.send({ to: 'wanjiku@example.com', subject: 'Verify', text: 'Code 123456' });
    await email.send({ to: 'otieno@example.com', subject: 'Verify', text: 'Code 654321' });
    expect(createTransport).toHaveBeenCalledTimes(1); // one connection pool, reused
    expect(createTransport).toHaveBeenCalledWith({
      host: 'smtp.example.com',
      port: 465,
      secure: true,
      auth: { user: 'apikey', pass: 'secret' },
    });
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'AfriCart <hello@africart.co.ke>',
        to: 'wanjiku@example.com',
        subject: 'Verify',
      }),
    );
  });
});

// -----------------------------------------------------------------------------
describe('configuration safety checks', () => {
  // A complete, valid production configuration; each test breaks one thing.
  const PROD = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://app:pw@db.internal:5432/africart',
    DB_SSL: 'true',
    JWT_ACCESS_SECRET: 'j'.repeat(48),
    OTP_HMAC_SECRET: 'o'.repeat(48),
    DATA_ENCRYPTION_KEY: 'a'.repeat(64),
    CORS_ORIGINS: 'https://admin.africart.co.ke',
    PAYMENT_PROVIDER: 'mpesa',
    MPESA_ENV: 'production',
    MPESA_CONSUMER_KEY: 'k',
    MPESA_CONSUMER_SECRET: 's',
    MPESA_SHORTCODE: '123456',
    MPESA_PASSKEY: 'p',
    MPESA_CALLBACK_TOKEN: 't'.repeat(40),
    PUBLIC_API_BASE_URL: 'https://api.africart.co.ke',
    STORAGE_DRIVER: 's3',
    S3_ACCESS_KEY_ID: 'key-id',
    S3_SECRET_ACCESS_KEY: 'key-secret',
    S3_PUBLIC_BUCKET: 'africart-media',
    S3_PRIVATE_BUCKET: 'africart-private',
    PUBLIC_MEDIA_BASE_URL: 'https://media.africart.co.ke',
    EMAIL_PROVIDER: 'smtp',
    EMAIL_HOST: 'smtp.example.com',
    SMS_PROVIDER: 'africastalking',
    AT_USERNAME: 'africart',
    AT_API_KEY: 'key',
    CARD_PROVIDER: 'flutterwave',
    VOICE_PROVIDER: 'none',
    FLUTTERWAVE_SECRET_KEY: 'FLWSECK-live-key',
    FLUTTERWAVE_SECRET_HASH: 'h'.repeat(40),
  };
  // Only these variables exist while loading (nothing leaks in from .env.test).
  function load(env) {
    const saved = process.env;
    process.env = { ...env };
    let result;
    try {
      jest.isolateModules(() => {
        result = require('../src/config');
      });
    } finally {
      process.env = saved;
    }
    return result;
  }

  it('accepts a complete production configuration', () => {
    const c = load(PROD);
    expect(c).toMatchObject({ isProduction: true, corsOrigins: ['https://admin.africart.co.ke'] });
    expect(c.payments.mpesa.baseUrl).toBe('https://api.safaricom.co.ke');
    expect(Object.isFrozen(c) && Object.isFrozen(c.payments.mpesa)).toBe(true);
    expect(c.payments.cards).toMatchObject({ provider: 'flutterwave', enabled: true });
    // Cards can also be switched off entirely.
    expect(load({ ...PROD, CARD_PROVIDER: 'none' }).payments.cards.enabled).toBe(false);
  });

  it.each([
    ['any website allowed by CORS', { CORS_ORIGINS: '*' }, /explicit origins/],
    ['an unencrypted database connection', { DB_SSL: 'false' }, /DB_SSL must be true/],
    ['simulated payments', { PAYMENT_PROVIDER: 'simulated' }, /PAYMENT_PROVIDER=mpesa/],
    ['the M-Pesa sandbox', { MPESA_ENV: 'sandbox' }, /MPESA_ENV=production/],
    ['uploads on the local disk', { STORAGE_DRIVER: 'local' }, /object storage/],
    ['emails only printed to the log', { EMAIL_PROVIDER: 'log' }, /EMAIL_PROVIDER=smtp/],
    ['SMS only printed to the log', { SMS_PROVIDER: 'log' }, /SMS_PROVIDER=africastalking/],
    ['missing M-Pesa keys', { MPESA_PASSKEY: '' }, /MPESA_PASSKEY/],
    ['an http callback address', { PUBLIC_API_BASE_URL: 'http://api.africart.co.ke' }, /https:\/\//],
    ['the same secret for tokens and codes', { OTP_HMAC_SECRET: 'j'.repeat(48) }, /must be different/],
    ['a short token secret', { JWT_ACCESS_SECRET: 'short' }, /JWT_ACCESS_SECRET/],
    ['a malformed encryption key', { DATA_ENCRYPTION_KEY: 'not-hex' }, /DATA_ENCRYPTION_KEY/],
    ['a non-PostgreSQL database URL', { DATABASE_URL: 'mysql://x' }, /postgres:\/\//],
    ['an SMTP server not named', { EMAIL_HOST: '' }, /EMAIL_HOST is required/],
    ['Africa’s Talking without a key', { AT_API_KEY: '' }, /AT_USERNAME and AT_API_KEY/],
    ['object storage without keys', { S3_SECRET_ACCESS_KEY: '' }, /S3_SECRET_ACCESS_KEY/],
    ['ID documents in the public bucket', { S3_PRIVATE_BUCKET: 'africart-media' }, /must be different buckets/],
    ['media served over http', { PUBLIC_MEDIA_BASE_URL: 'http://media.africart.co.ke' }, /PUBLIC_MEDIA_BASE_URL/],
    ['a missing database CA file', { DB_SSL_CA: '/nowhere/ca.pem' }, /DB_SSL_CA file not found/],
    ['simulated card payments', { CARD_PROVIDER: 'simulated' }, /CARD_PROVIDER=flutterwave/],
    ['simulated calls', { VOICE_PROVIDER: 'simulated' }, /VOICE_PROVIDER=africastalking/],
    [
      'real calls without a virtual number',
      { VOICE_PROVIDER: 'africastalking', AT_VOICE_NUMBER: '', VOICE_CALLBACK_TOKEN: 'v'.repeat(40) },
      /AT_VOICE_NUMBER/,
    ],
    ['a Flutterwave test key', { FLUTTERWAVE_SECRET_KEY: 'FLWSECK_TEST-abc' }, /live Flutterwave secret key/],
    ['Flutterwave without a key', { FLUTTERWAVE_SECRET_KEY: '' }, /FLUTTERWAVE_SECRET_KEY/],
    ['Flutterwave without a webhook secret hash', { FLUTTERWAVE_SECRET_HASH: '' }, /FLUTTERWAVE_SECRET_HASH/],
  ])('refuses to start in production with %s', (_name, change, message) => {
    expect(() => load({ ...PROD, ...change })).toThrow(message);
  });

  it('verifies the database certificate, with a provider CA when one is given', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'africart-ca-'));
    const ca = path.join(dir, 'ca.pem');
    fs.writeFileSync(ca, ['-----BEGIN CERTIFICATE-----', 'TEST', '-----END CERTIFICATE-----', ''].join('\n'));
    expect(load(PROD).db.sslOptions).toEqual({ rejectUnauthorized: true });
    expect(load({ ...PROD, DB_SSL_CA: ca }).db.sslOptions).toEqual({
      rejectUnauthorized: true,
      ca: expect.stringContaining('TEST'),
    });
    expect(load({ ...PROD, NODE_ENV: 'development', DB_SSL: 'false', STORAGE_DRIVER: 'local' }).db.sslOptions).toBe(
      false,
    );
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('runs background jobs unless told not to', () => {
    expect(load(PROD).jobsEnabled).toBe(true);
    expect(load({ ...PROD, JOBS_ENABLED: 'false' }).jobsEnabled).toBe(false);
  });

  it('lists every invalid variable at once', () => {
    expect(() => load({ NODE_ENV: 'production' })).toThrow(
      /DATABASE_URL[\s\S]*JWT_ACCESS_SECRET[\s\S]*OTP_HMAC_SECRET[\s\S]*DATA_ENCRYPTION_KEY/,
    );
  });
});

// -----------------------------------------------------------------------------
describe('S3-compatible object storage (Cloudflare R2, AWS S3, Spaces)', () => {
  const http = require('node:http');
  let server;
  let endpoint;
  const objects = new Map();
  const requests = [];
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const [, bucket, ...rest] = decodeURIComponent(req.url.split('?')[0]).split('/');
        const id = `${bucket}/${rest.join('/')}`;
        requests.push({ method: req.method, id, headers: req.headers });
        if (!String(req.headers.authorization || '').startsWith('AWS4-HMAC-SHA256 Credential=key-id/')) {
          res.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>');
        } else if (req.method === 'PUT') {
          if (req.headers['if-none-match'] === '*' && objects.has(id)) {
            res.writeHead(412).end('<Error><Code>PreconditionFailed</Code></Error>');
          } else {
            objects.set(id, Buffer.concat(chunks));
            res.writeHead(200, { ETag: '"x"' }).end();
          }
        } else if (req.method === 'GET') {
          if (!objects.has(id)) res.writeHead(404).end('<Error><Code>NoSuchKey</Code></Error>');
          else res.writeHead(200, { 'Content-Length': objects.get(id).length }).end(objects.get(id));
        } else if (req.method === 'DELETE') {
          objects.delete(id);
          res.writeHead(204).end();
        } else res.writeHead(405).end();
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    endpoint = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => new Promise((r) => server.close(r)));

  const storage = () =>
    loadWith(
      {
        STORAGE_DRIVER: 's3',
        S3_ENDPOINT: endpoint,
        S3_REGION: 'auto',
        S3_FORCE_PATH_STYLE: 'true',
        S3_ACCESS_KEY_ID: 'key-id',
        S3_SECRET_ACCESS_KEY: 'key-secret',
        S3_PUBLIC_BUCKET: 'africart-media',
        S3_PRIVATE_BUCKET: 'africart-private',
      },
      '../src/providers/storage',
    );

  it('keeps public images and private ID documents in different buckets, signed and typed', async () => {
    const st = storage();
    const logo = await st.put({ visibility: 'public', folder: 'shops/logos', ext: 'webp', body: Buffer.from('logo') });
    const id = await st.put({
      visibility: 'private',
      folder: 'vendors/documents',
      ext: 'pdf',
      body: Buffer.from('%PDF id'),
    });
    expect(objects.has(`africart-media/${logo}`)).toBe(true);
    expect(objects.has(`africart-private/${id}`)).toBe(true);
    expect(objects.has(`africart-media/${id}`)).toBe(false);

    const putLogo = requests.find((r) => r.method === 'PUT' && r.id.endsWith(logo));
    expect(putLogo.headers['content-type']).toBe('image/webp');
    expect(putLogo.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    const putId = requests.find((r) => r.method === 'PUT' && r.id.endsWith(id));
    expect(putId.headers['cache-control']).toBe('private, no-store');

    expect((await st.get('private', id)).toString()).toBe('%PDF id');
    await st.remove('public', logo);
    expect(objects.has(`africart-media/${logo}`)).toBe(false);
  });

  it('never overwrites a stored file, and refuses unsafe keys before any request', async () => {
    const st = storage();
    const key = await st.put({ visibility: 'public', folder: 'products', ext: 'png', body: Buffer.from('a') });
    const before = requests.length;
    await expect(st.get('public', '../../etc/passwd')).rejects.toThrow(/unsafe storage key/);
    await expect(st.get('secret', key)).rejects.toThrow(/Unknown storage visibility/);
    expect(requests.length).toBe(before);
    // A second write to the same key is refused by the store (If-None-Match: *).
    const { PutObjectCommand, S3Client } = require('@aws-sdk/client-s3');
    const client = new S3Client({
      endpoint,
      region: 'auto',
      forcePathStyle: true,
      credentials: { accessKeyId: 'key-id', secretAccessKey: 'key-secret' },
    });
    await expect(
      client.send(new PutObjectCommand({ Bucket: 'africart-media', Key: key, Body: 'b', IfNoneMatch: '*' })),
    ).rejects.toMatchObject({ $metadata: { httpStatusCode: 412 } });
    expect(objects.get(`africart-media/${key}`).toString()).toBe('a');
  });
});
