'use strict';

jest.mock('../src/config/database', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
  close: jest.fn(),
}));

const request = require('supertest');
const db = require('../src/config/database');
const { createApp } = require('../src/app');

const app = createApp();

describe('GET /api/v1/health (liveness)', () => {
  it('returns 200 with service status in the success envelope', async () => {
    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({ status: 'ok', service: 'africart-api', environment: 'test' });
    expect(typeof res.body.data.uptimeSeconds).toBe('number');
    expect(db.query).not.toHaveBeenCalled();
  });

  it('sets security headers and hides the framework', async () => {
    const res = await request(app).get('/api/v1/health');

    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
  });

  it('generates a request ID, or echoes a safe one from the caller', async () => {
    const generated = await request(app).get('/api/v1/health');
    expect(generated.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);

    const echoed = await request(app).get('/api/v1/health').set('X-Request-Id', 'lb-trace-12345678');
    expect(echoed.headers['x-request-id']).toBe('lb-trace-12345678');

    const rejected = await request(app).get('/api/v1/health').set('X-Request-Id', '<script>alert(1)</script>');
    expect(rejected.headers['x-request-id']).not.toContain('<');
  });
});

describe('GET /api/v1/health/ready (readiness)', () => {
  it('returns 200 when the database answers', async () => {
    db.query.mockResolvedValueOnce({ rows: [{ serverVersion: '18.0', postgisVersion: null }] });

    const res = await request(app).get('/api/v1/health/ready');

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('ready');
    expect(res.body.data.checks.database.status).toBe('up');
  });

  it('returns 503 DATABASE_UNAVAILABLE without leaking the underlying error', async () => {
    db.query.mockRejectedValueOnce(
      Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432 password=secret'), { code: 'ECONNREFUSED' }),
    );

    const res = await request(app).get('/api/v1/health/ready');

    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ success: false, errorCode: 'DATABASE_UNAVAILABLE' });
    expect(res.body.details.checks.database.status).toBe('down');
    const { requestId, ...visible } = res.body; // the random request ID could contain "5432" by chance
    expect(requestId).toBeDefined();
    expect(JSON.stringify(visible)).not.toMatch(/ECONNREFUSED|5432|secret/);
  });
});

describe('Error envelope', () => {
  it('returns ROUTE_NOT_FOUND for unknown endpoints', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ success: false, errorCode: 'ROUTE_NOT_FOUND' });
    expect(res.body.requestId).toBeDefined();
  });

  it('returns INVALID_JSON for a malformed body', async () => {
    const res = await request(app).post('/api/v1/health').set('Content-Type', 'application/json').send('{"broken":');

    expect(res.status).toBe(400);
    expect(res.body.errorCode).toBe('INVALID_JSON');
  });

  it('returns PAYLOAD_TOO_LARGE for oversized bodies', async () => {
    const res = await request(app)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ data: 'x'.repeat(200 * 1024) }));

    expect(res.status).toBe(413);
    expect(res.body.errorCode).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('CORS', () => {
  it('allows the configured dashboard origin and ignores others', async () => {
    const allowed = await request(app).get('/api/v1/health').set('Origin', 'http://localhost:5173');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173');

    const denied = await request(app).get('/api/v1/health').set('Origin', 'https://evil.example');
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });
});
