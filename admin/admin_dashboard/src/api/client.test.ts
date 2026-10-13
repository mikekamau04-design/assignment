import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fail, fakeApi, ok } from '../test/fakeApi';
import { api, ApiError, getAccessToken, onSessionEnd, request, setAccessToken } from './client';

beforeEach(() => {
  setAccessToken(null);
  onSessionEnd(() => {});
});

describe('API client', () => {
  it('sends the token, the dashboard header and only non-empty query values', async () => {
    const fake = fakeApi({ 'GET /admin/users': () => ok([{ id: 'u1' }], { meta: { page: 2, limit: 25, total: 26 } }) });
    setAccessToken('access-1');
    const res = await api.list('/admin/users', { page: 2, q: '', status: undefined, role: 'VENDOR' });
    expect(res).toEqual({ data: [{ id: 'u1' }], meta: { page: 2, limit: 25, total: 26 }, message: undefined });
    const [call] = fake.calls;
    expect(call.headers.Authorization).toBe('Bearer access-1');
    expect(call.headers['X-AfriCart-Client']).toBe('admin-web');
    expect(Object.fromEntries(call.query)).toEqual({ page: '2', role: 'VENDOR' });
  });

  it('turns an error envelope into an ApiError with field messages', async () => {
    fakeApi({
      'POST /admin/users/u1/suspend': () =>
        fail(422, 'VALIDATION_ERROR', 'The request contains invalid data.', [
          { field: 'reason', message: 'Give a reason' },
          { field: 'reason', message: 'second message is ignored' },
        ]),
    });
    setAccessToken('access-1');
    const err = await api.post('/admin/users/u1/suspend', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 422, errorCode: 'VALIDATION_ERROR', requestId: 'req-test' });
    expect((err as ApiError).fieldErrors).toEqual({ reason: 'Give a reason' });
  });

  it('refreshes an expired token once for many requests at the same moment, then retries them', async () => {
    let current = 'old';
    const fake = fakeApi({
      'POST /auth/refresh': async () => {
        await new Promise((r) => setTimeout(r, 20));
        current = 'new';
        return ok({ tokens: { accessToken: 'new' } });
      },
      'GET /admin/dashboard': (c) => (c.headers.Authorization === `Bearer ${current}` && current === 'new' ? ok({ fine: true }) : fail(401, 'TOKEN_EXPIRED')),
    });
    setAccessToken('old');
    const results = await Promise.all([1, 2, 3].map(() => api.get('/admin/dashboard')));
    expect(results).toEqual([{ fine: true }, { fine: true }, { fine: true }]);
    expect(fake.callsTo('POST', '/auth/refresh')).toHaveLength(1);
    expect(getAccessToken()).toBe('new');
  });

  it('ends the session when the refresh token is refused', async () => {
    fakeApi({
      'POST /auth/refresh': () => fail(401, 'REFRESH_TOKEN_INVALID'),
      'GET /admin/dashboard': () => fail(401, 'TOKEN_EXPIRED'),
    });
    const ended = vi.fn();
    onSessionEnd(ended);
    setAccessToken('old');
    await expect(api.get('/admin/dashboard')).rejects.toMatchObject({ status: 401 });
    expect(ended).toHaveBeenCalledOnce();
    expect(getAccessToken()).toBeNull();
  });

  it('keeps the session when the server is only temporarily unavailable', async () => {
    fakeApi({
      'POST /auth/refresh': () => fail(503, 'SERVICE_UNAVAILABLE'),
      'GET /admin/dashboard': () => fail(401, 'TOKEN_EXPIRED'),
    });
    const ended = vi.fn();
    onSessionEnd(ended);
    setAccessToken('old');
    await expect(api.get('/admin/dashboard')).rejects.toBeInstanceOf(ApiError);
    expect(ended).not.toHaveBeenCalled();
  });

  it('never refreshes for a wrong password at sign-in', async () => {
    const fake = fakeApi({ 'POST /auth/login': () => fail(401, 'INVALID_CREDENTIALS', 'Incorrect email/phone or password.') });
    await expect(request('POST', '/auth/login', { body: { identifier: 'a', password: 'b', app: 'ADMIN' } })).rejects.toMatchObject({
      errorCode: 'INVALID_CREDENTIALS',
    });
    expect(fake.callsTo('POST', '/auth/refresh')).toHaveLength(0);
  });

  it('reports a network failure in plain words', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(api.get('/admin/dashboard')).rejects.toMatchObject({ errorCode: 'NETWORK_ERROR', status: 0 });
  });

  it('keeps tokens out of browser storage', async () => {
    fakeApi({ 'POST /auth/refresh': () => ok({ tokens: { accessToken: 'secret-access' } }), 'GET /x': () => fail(401, 'TOKEN_EXPIRED') });
    setAccessToken('old');
    await api.get('/x').catch(() => {});
    const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + document.cookie;
    expect(stored).not.toContain('secret-access');
  });
});
