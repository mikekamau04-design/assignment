import { vi } from 'vitest';

/**
 * Stands in for the AfriCart API: each route answers like the real one
 * (same envelope), and every request is recorded for assertions.
 *   fakeApi({ 'GET /auth/me': () => ok(user), 'POST /auth/refresh': () => fail(401, 'REFRESH_TOKEN_INVALID') })
 */

export interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  body: unknown;
}
type Reply = { status: number; body: unknown };
type Handler = (call: Call) => Reply | Promise<Reply>;

export const ok = (data: unknown, extra: Record<string, unknown> = {}, status = 200): Reply => ({
  status,
  body: { success: true, data, ...extra },
});
export const fail = (status: number, errorCode: string, message = 'Refused', details?: unknown): Reply => ({
  status,
  body: { success: false, message, errorCode, requestId: 'req-test', ...(details ? { details } : {}) },
});

export function fakeApi(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const u = new URL(String(input), 'http://localhost');
    const path = u.pathname.replace(/^\/api\/v1/, '');
    const method = (init.method || 'GET').toUpperCase();
    const call: Call = {
      method,
      path,
      query: u.searchParams,
      headers: Object.fromEntries(Object.entries((init.headers as Record<string, string>) || {})),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
    };
    calls.push(call);
    const handler =
      routes[`${method} ${path}`] ||
      Object.entries(routes).find(([k]) => {
        const [m, p] = k.split(' ');
        return m === method && new RegExp(`^${p.replace(/:[^/]+/g, '[^/]+')}$`).test(path);
      })?.[1];
    const reply = handler ? await handler(call) : fail(404, 'ROUTE_NOT_FOUND', `No fake for ${method} ${path}`);
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock, callsTo: (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path) };
}
