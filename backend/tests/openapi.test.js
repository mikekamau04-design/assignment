'use strict';

/**
 * Section 42: the API documentation. docs/openapi.json is generated from the
 * routes, so these tests guard that it is current and valid, and use it to check
 * access rules across the whole API at once.
 */

const fs = require('node:fs');
const request = require('supertest');
const { spawnSync } = require('node:child_process');
const db = require('../src/config/database');
const { createApp } = require('../src/app');
const { SPEC_FILE, EXAMPLES_FILE } = require('../src/docs/openapi');

const app = createApp();
afterAll(() => db.close());

const committed = JSON.parse(fs.readFileSync(SPEC_FILE, 'utf8'));
const examples = JSON.parse(fs.readFileSync(EXAMPLES_FILE, 'utf8'));
const operations = Object.entries(committed.paths).flatMap(([path, ops]) =>
  Object.entries(ops).map(([method, op]) => ({ method, path, key: `${method.toUpperCase()} ${path}`, op })),
);

describe('docs/openapi.json', () => {
  it('matches the code (run `npm run docs:openapi` after changing a route)', () => {
    let fresh;
    jest.isolateModules(() => {
      const { buildSpec, serialise } = require('../src/docs/openapi');
      fresh = serialise(buildSpec());
    });
    expect(JSON.parse(fresh)).toEqual(committed);
  });

  it('is a valid OpenAPI 3.1 document', () => {
    // The validator is an ES module, so it runs in its own Node process.
    const check = spawnSync(
      process.execPath,
      [
        '-e',
        "require('@apidevtools/swagger-parser').validate(process.argv[1]).then(() => console.log('valid'))",
        SPEC_FILE,
      ],
      { encoding: 'utf8' },
    );
    expect(check.stderr).toBe('');
    expect(check.stdout.trim()).toBe('valid');
    expect(committed.openapi).toBe('3.1.0');
  });

  it('documents method, authentication, parameters, body, response and errors for every endpoint', () => {
    expect(operations.length).toBeGreaterThan(200);
    for (const { key, path, op } of operations) {
      expect([key, typeof op.summary]).toEqual([key, 'string']);
      expect([key, Array.isArray(op.security)]).toEqual([key, true]);
      expect([key, op.description]).toEqual([key, expect.stringContaining('Sign-in')]);
      const pathParams = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      const documented = (op.parameters || []).filter((p) => p.in === 'path').map((p) => p.name);
      expect([key, documented]).toEqual([key, pathParams]);
      const statuses = Object.keys(op.responses);
      expect([key, statuses.some((s) => s < 400)]).toEqual([key, true]);
      expect([key, statuses]).toEqual([key, expect.arrayContaining(['500'])]);
    }
  });

  it('has a passing test for every endpoint (recorded by `npm run docs:examples`)', () => {
    const untested = operations.filter(({ key }) => !examples[key]?.status).map(({ key }) => key);
    expect(untested).toEqual([]);
  });
});

describe('access rules across the whole API', () => {
  it('requires an admin session and a permission for every /admin and /super-admin endpoint', () => {
    const gaps = operations
      .filter(({ path }) => /^\/api\/v1\/(admin|super-admin)\//.test(path))
      .filter(
        ({ op }) =>
          !(op['x-apps'] || []).includes('ADMIN') || !(op['x-permissions'] || []).length || !op.security.length,
      )
      .map(({ key }) => key);
    expect(gaps).toEqual([]);
  });

  it('keeps the list of public endpoints deliberate', () => {
    const open = operations
      .filter(({ op }) => !op.security.length || op.security.some((r) => !Object.keys(r).length))
      .map(({ key }) => key)
      .sort();
    expect(open).toEqual([
      'GET /api/v1/advertisements',
      'GET /api/v1/categories',
      'GET /api/v1/health',
      'GET /api/v1/health/ready',
      'GET /api/v1/locations/counties',
      'GET /api/v1/locations/counties/{countyId}/sub-counties',
      // Where the card page sends the customer back; it re-checks the payment with Flutterwave.
      'GET /api/v1/payments/card/return',
      'GET /api/v1/settings/public',
      'GET /api/v1/vendors/shop-name-availability',
      'POST /api/v1/advertisements/{id}/events',
      'POST /api/v1/auth/google',
      'POST /api/v1/auth/login',
      'POST /api/v1/auth/password/forgot',
      'POST /api/v1/auth/password/reset',
      'POST /api/v1/auth/refresh',
      'POST /api/v1/auth/register/customer',
      'POST /api/v1/auth/register/rider',
      'POST /api/v1/auth/register/vendor',
      'POST /api/v1/locations/resolve',
      // Flutterwave calls this; it is refused without the secret hash (verif-hash header).
      'POST /api/v1/payments/card/webhook',
      // M-Pesa calls these; the {token} path segment is a secret only Safaricom knows.
      'POST /api/v1/payments/mpesa/b2c-result/{token}',
      'POST /api/v1/payments/mpesa/b2c-timeout/{token}',
      'POST /api/v1/payments/mpesa/callback/{token}',
      // The voice provider (masked calls); the {token} path segment is a secret.
      'POST /api/v1/voice/callback/{token}',
    ]);
  });

  it('really refuses an anonymous call to every protected endpoint', async () => {
    const protectedOps = operations.filter(
      ({ op }) => op.security.length && op.security.every((r) => Object.keys(r).length),
    );
    const wrong = [];
    for (const { method, path, key } of protectedOps) {
      const url = path.replace(/\{\w+\}/g, '01a00000-0000-7000-8000-000000000000');
      const res = await request(app)[method](url).send({});
      if (res.status !== 401) wrong.push(`${key} -> ${res.status}`);
    }
    expect(wrong).toEqual([]);
  });
});

describe('Swagger UI (/api/docs)', () => {
  it('serves the interactive documentation and the document it reads', async () => {
    const bare = await request(app).get('/api/docs');
    expect(bare.status).toBe(301);
    expect(bare.headers.location).toBe('/api/docs/');
    const page = await request(app).get('/api/docs/');
    expect(page.status).toBe(200);
    expect(page.text).toContain('swagger-ui');
    expect((await request(app).get('/api/docs/swagger-initializer.js')).text).toContain("url: './openapi.json'");
    const spec = await request(app).get('/api/docs/openapi.json');
    expect(spec.status).toBe(200);
    expect(spec.body.info.title).toBe('AfriCart API');
  });

  it('is not available in production', async () => {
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
      CARD_PROVIDER: 'none',
      VOICE_PROVIDER: 'none',
      LOG_LEVEL: 'silent',
    };
    const saved = process.env;
    let prodApp;
    let prodDb;
    try {
      process.env = { ...PROD };
      jest.isolateModules(() => {
        prodApp = require('../src/app').createApp();
        prodDb = require('../src/config/database');
      });
    } finally {
      process.env = saved;
    }
    expect((await request(prodApp).get('/api/docs/')).status).toBe(404);
    expect((await request(prodApp).get('/api/docs/openapi.json')).status).toBe(404);
    await prodDb.close();
  });
});
