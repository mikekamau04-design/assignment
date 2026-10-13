'use strict';

/**
 * Checks a running AfriCart deployment from the outside (after every deploy).
 *
 *   node scripts/smoke.js --api https://api.africart.co.ke --admin https://admin.africart.co.ke
 *   --dev         checking a development server (docs and dev helpers allowed)
 *   --allow-http  production settings over plain HTTP (CI only)
 *
 * Read-only: it creates nothing and signs in as nobody. Exits 1 if any check fails.
 */

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .join(' ')
    .split(/\s*--/)
    .filter(Boolean)
    .map((a) => a.split(/\s+/)),
);
const API = (args.api || 'http://localhost:4000').replace(/\/$/, '');
const ADMIN = args.admin ? args.admin.replace(/\/$/, '') : null;
const expectProduction = !('dev' in args);

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, why: err.message });
  }
}
function assert(cond, message) {
  if (!cond) throw new Error(message);
}
const get = (url, init = {}) => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15_000), ...init });

async function main() {
  await check('API is up (/health)', async () => {
    const res = await get(`${API}/api/v1/health`);
    const body = await res.json();
    assert(res.status === 200 && body.success === true, `HTTP ${res.status}`);
  });
  await check('database reachable (/health/ready)', async () => {
    const res = await get(`${API}/api/v1/health/ready`);
    assert(res.status === 200, `HTTP ${res.status} ${await res.text()}`);
  });
  await check('reference data is seeded (47 counties)', async () => {
    const body = await (await get(`${API}/api/v1/locations/counties`)).json();
    assert(Array.isArray(body.data) && body.data.length === 47, `got ${body.data?.length} counties`);
  });
  await check('security headers, and the framework is hidden', async () => {
    const res = await get(`${API}/api/v1/health`);
    assert(res.headers.get('x-content-type-options') === 'nosniff', 'missing X-Content-Type-Options');
    assert(!res.headers.get('x-powered-by'), 'X-Powered-By is exposed');
    if (API.startsWith('https://')) assert(res.headers.get('strict-transport-security'), 'missing HSTS');
  });
  await check('consistent error envelope for unknown routes', async () => {
    const res = await get(`${API}/api/v1/no-such-endpoint`);
    const body = await res.json();
    assert(res.status === 404 && body.errorCode === 'ROUTE_NOT_FOUND', `HTTP ${res.status} ${body.errorCode}`);
  });
  await check('protected endpoints refuse anonymous calls', async () => {
    const res = await get(`${API}/api/v1/auth/me`);
    assert(res.status === 401, `HTTP ${res.status}`);
  });
  await check('other websites are not allowed by CORS', async () => {
    const res = await get(`${API}/api/v1/health`, { headers: { Origin: 'https://evil.example' } });
    assert(res.headers.get('access-control-allow-origin') !== 'https://evil.example', 'origin reflected');
  });
  if (expectProduction) {
    await check('no development helpers or API explorer in production', async () => {
      for (const path of ['/api/docs/', '/api/v1/dev/orders/x/simulate-payment']) {
        const res = await get(`${API}${path}`, { method: path.includes('/dev/') ? 'POST' : 'GET' });
        assert(res.status === 404, `${path} answered HTTP ${res.status}`);
      }
    });
    if (!('allow-http' in args)) {
      await check('API is served over HTTPS', async () => assert(API.startsWith('https://'), `${API} is not https`));
    }
  }
  if (ADMIN) {
    await check('dashboard loads', async () => {
      const res = await get(`${ADMIN}/`);
      const html = await res.text();
      assert(res.status === 200 && html.includes('<div id="root">'), `HTTP ${res.status}`);
      assert(res.headers.get('content-security-policy'), 'dashboard has no Content-Security-Policy');
    });
    await check('dashboard reaches the API on its own origin', async () => {
      const res = await get(`${ADMIN}/api/v1/health/ready`);
      assert(res.status === 200, `HTTP ${res.status}`);
    });
    await check('dashboard routes fall back to the app (deep links work)', async () => {
      const res = await get(`${ADMIN}/orders/some-order`);
      assert(res.status === 200 && (await res.text()).includes('<div id="root">'), `HTTP ${res.status}`);
    });
  }

  for (const r of results) console.log(`${r.ok ? '✔' : '✘'} ${r.name}${r.ok ? '' : `: ${r.why}`}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\n${failed} check(s) failed.` : `\nAll ${results.length} checks passed.`);
  process.exitCode = failed ? 1 : 0;
}

main();
