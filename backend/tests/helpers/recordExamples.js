'use strict';

/**
 * With RECORD_API_EXAMPLES=<file> (npm run docs:examples), records what the API
 * really answered during the tests: one success example per endpoint and every
 * error code seen. src/docs/openapi.js puts them in the API documentation.
 * Without the variable this file does nothing.
 */

const fs = require('node:fs');

const out = process.env.RECORD_API_EXAMPLES;
if (out) {
  const express = require('express');
  const { Route } = require('router');
  const seen = {};

  // The full route pattern is known only while the route runs (before errors unwind it).
  const dispatch = Route.prototype.dispatch;
  Route.prototype.dispatch = function recordRoute(req, res, done) {
    const pattern = `${req.baseUrl}${this.path}`.replace(/\/+$/, '') || '/';
    req.docKey = `${req.method} ${pattern.replace(/:(\w+)/g, '{$1}')}`;
    return dispatch.call(this, req, res, done);
  };

  const send = express.response.send;
  express.response.send = function recordSend(body) {
    try {
      record(this, body);
    } catch {
      // recording must never affect a test
    }
    return send.call(this, body);
  };

  // Empty answers (204 No Content) go straight to end().
  const end = express.response.end;
  express.response.end = function recordEnd(...args) {
    try {
      if (!this.recorded && this.statusCode === 204) record(this, undefined);
    } catch {
      // recording must never affect a test
    }
    return end.apply(this, args);
  };

  function record(res, body) {
    const key = res.req.docKey;
    if (!key || !key.includes(' /api/') || res.recorded) return;
    res.recorded = true;
    const entry = (seen[key] ||= { errors: [] });
    const type = String(res.get('Content-Type') || '');
    const json = type.includes('json') && typeof body === 'string' ? JSON.parse(body) : null;
    if (res.statusCode >= 400) {
      if (json?.errorCode && !entry.errors.includes(json.errorCode)) entry.errors.push(json.errorCode);
      return;
    }
    let candidate = { status: res.statusCode, contentType: type.split(';')[0] };
    if (json) candidate = { status: res.statusCode, example: sanitise(json) };
    else if (res.statusCode === 204) candidate = { status: 204 };
    // Prefer an example that shows some data over an empty list.
    if (!entry.success || (isEmpty(entry.success.example) && !isEmpty(candidate.example))) entry.success = candidate;
  }

  const isEmpty = (ex) => !ex || ex.data === null || (Array.isArray(ex.data) && ex.data.length === 0);
  // Secrets and identity numbers never appear in the docs, even the fake ones from tests.
  const SECRET =
    /^(accessToken|refreshToken|token|pickupCode|deliveryPin|pin|otp|secret|password\w*|nationalId\w*|kraPin)$/i;

  function sanitise(value, depth = 0, key = '') {
    if (SECRET.test(key) && value !== null && typeof value !== 'object') return '«redacted»';
    if (depth > 8) return '…';
    if (Array.isArray(value)) return value.slice(0, 2).map((v) => sanitise(v, depth + 1));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitise(v, depth + 1, k)]));
    }
    if (typeof value === 'string' && value.length > 200) return `${value.slice(0, 200)}…`;
    return value;
  }

  afterAll(() => {
    // Test files run one after another (--runInBand), so read-merge-write is safe.
    const all = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};
    for (const [key, entry] of Object.entries(seen)) {
      const prev = all[key] || { errors: [] };
      const success =
        !prev.success || (isEmpty(prev.success.example) && !isEmpty(entry.success?.example))
          ? entry.success || prev.success
          : prev.success;
      all[key] = { ...(success ? { success } : {}), errors: [...new Set([...prev.errors, ...entry.errors])].sort() };
    }
    fs.writeFileSync(out, JSON.stringify(all));
  });
}
