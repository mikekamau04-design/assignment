/**
 * API client for the AfriCart admin dashboard.
 *
 * Every backend response uses the same envelope:
 *   success: { success: true, data, message?, meta? }
 *   failure: { success: false, message, errorCode, details?, requestId? }
 *
 * Session security (see backend/src/utils/webSession.js):
 *   - the access token (15 min) lives ONLY in memory, never in localStorage
 *   - the refresh token lives in an httpOnly cookie this code cannot read
 *   - on a 401 the client refreshes once (shared by concurrent requests) and retries
 */

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '/api/v1';
const CLIENT_HEADER = { 'X-AfriCart-Client': 'admin-web' };

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly errorCode: string,
    public readonly details?: unknown,
    public readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** Field-level validation messages, keyed by field name. */
  get fieldErrors(): Record<string, string> {
    if (!Array.isArray(this.details)) return {};
    const out: Record<string, string> = {};
    for (const d of this.details as { field?: string; message?: string }[]) {
      if (d.field && d.message && !out[d.field]) out[d.field] = d.message;
    }
    return out;
  }
}

export interface Meta {
  page: number;
  limit: number;
  total: number;
}

export interface Envelope<T> {
  data: T;
  meta?: Meta;
  message?: string;
}

type Query = Record<string, string | number | boolean | undefined | null>;

let accessToken: string | null = null;
let onSessionEnded: (() => void) | null = null;

export function setAccessToken(token: string | null) {
  accessToken = token;
}

/** The current in-memory access token (used to authenticate the live connection). */
export const getAccessToken = () => accessToken;

/** Called when the session can no longer be refreshed (the app shows the sign-in page). */
export function onSessionEnd(handler: () => void) {
  onSessionEnded = handler;
}

function url(path: string, query?: Query) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  const s = qs.toString();
  return `${API_BASE_URL}${path}${s ? `?${s}` : ''}`;
}

async function parse<T>(response: Response): Promise<Envelope<T>> {
  const body = await response.json().catch(() => null);
  if (!body) {
    throw new ApiError(`Unexpected response from the API (HTTP ${response.status}).`, response.status, 'BAD_RESPONSE');
  }
  if (!body.success) {
    throw new ApiError(body.message, response.status, body.errorCode, body.details, body.requestId);
  }
  return { data: body.data as T, meta: body.meta, message: body.message };
}

export type RefreshResult = 'ok' | 'rejected' | 'unavailable';
let refreshing: Promise<RefreshResult> | null = null;

/**
 * Uses the httpOnly cookie to get a new access token. Concurrent callers share one
 * refresh. 'rejected' = the session is over (sign in again); 'unavailable' = the
 * server could not answer right now (the session may still be fine).
 */
export function refreshSession(): Promise<RefreshResult> {
  if (!refreshing) {
    refreshing = (async (): Promise<RefreshResult> => {
      try {
        const res = await fetch(url('/auth/refresh'), {
          method: 'POST',
          credentials: 'include',
          headers: { ...CLIENT_HEADER, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: '{}',
        });
        if (res.status >= 500 || res.status === 429) return 'unavailable';
        const { data } = await parse<{ tokens: { accessToken: string } }>(res);
        accessToken = data.tokens.accessToken;
        return 'ok';
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          accessToken = null;
          return 'rejected';
        }
        return 'unavailable';
      } finally {
        refreshing = null;
      }
    })();
  }
  return refreshing;
}

interface RequestOptions {
  query?: Query;
  headers?: Record<string, string>;
  body?: unknown;
  form?: FormData;
  signal?: AbortSignal;
}

async function send(method: string, path: string, opts: RequestOptions, retry = true): Promise<Response> {
  const headers: Record<string, string> = { ...CLIENT_HEADER, Accept: 'application/json', ...opts.headers };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  let response: Response;
  try {
    response = await fetch(url(path, opts.query), { method, headers, body, credentials: 'include', signal: opts.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError('Cannot reach the AfriCart API. Check your connection.', 0, 'NETWORK_ERROR');
  }

  if (response.status === 401 && retry && !path.startsWith('/auth/login')) {
    const result = await refreshSession();
    if (result === 'ok') return send(method, path, opts, false);
    if (result === 'rejected') onSessionEnded?.();
    // 'unavailable': keep the session; the caller shows the error and can retry.
  }
  return response;
}

let reauthHandler: (() => Promise<boolean>) | null = null;
/** Registers the dialog that asks for the password again (sensitive money actions). */
export function setReauthHandler(handler: (() => Promise<boolean>) | null) {
  reauthHandler = handler;
}

export async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<Envelope<T>> {
  try {
    return await parse<T>(await send(method, path, opts));
  } catch (err) {
    // The server wants a fresh password check: ask, then try once more.
    if (err instanceof ApiError && err.errorCode === 'REAUTH_REQUIRED' && reauthHandler && (await reauthHandler())) {
      return parse<T>(await send(method, path, opts));
    }
    throw err;
  }
}

export const api = {
  get: <T>(path: string, query?: Query, signal?: AbortSignal) => request<T>('GET', path, { query, signal }).then((r) => r.data),
  list: <T>(path: string, query?: Query, signal?: AbortSignal) => request<T[]>('GET', path, { query, signal }) as Promise<Envelope<T[]>>,
  post: <T>(path: string, body: unknown = {}) => request<T>('POST', path, { body }),
  /** A request that must never run twice: retries reuse the same key (money corrections). */
  postOnce: <T>(path: string, body: unknown, idempotencyKey: string) => request<T>('POST', path, { body, headers: { 'Idempotency-Key': idempotencyKey } }),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, { body }),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, { body }),
  del: <T>(path: string, body: unknown = {}) => request<T>('DELETE', path, { body }),
  upload: <T>(method: 'POST' | 'PATCH', path: string, form: FormData) => request<T>(method, path, { form }),
};

/** Downloads a CSV (or any file) the API streams, keeping the server's file name. */
export async function download(path: string, query?: Query) {
  const response = await send('GET', path, { query });
  if (!response.ok) await parse(response); // throws the API's error
  const blob = await response.blob();
  const name = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1] ?? 'download';
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/** Opens a private file (e.g. an ID document) in a new tab without exposing a token in the URL. */
export async function openPrivateFile(path: string) {
  const tab = window.open('', '_blank');
  const response = await send('GET', path, {});
  if (!response.ok) {
    tab?.close();
    await parse(response);
  }
  const href = URL.createObjectURL(await response.blob());
  if (tab) tab.location.href = href;
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}
