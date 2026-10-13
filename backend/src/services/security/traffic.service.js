'use strict';

/**
 * Live traffic monitor for the Security Center (what is hitting the API right now).
 *
 * Every request is counted in memory, per second (last 2 minutes) and per minute
 * (last hour): totals, answers by class (2xx-5xx), and what the protections did
 * (blocked address, rate-limited, refused while overloaded, attack signature).
 * Also: the busiest addresses and endpoints in the last 5 minutes, response times,
 * requests in progress and event-loop delay (how loaded this server is).
 *
 * Several API servers: with REDIS_URL each server publishes its snapshot every
 * 5 s and the Security Center adds them up; without Redis it shows this server.
 * Nothing here is stored in the database: it is a live view, not a log (the
 * Security Center's event log keeps what matters).
 */

const os = require('node:os');
const crypto = require('node:crypto');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const config = require('../../config');
const logger = require('../../utils/logger');

const INSTANCE = `${os.hostname()}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
const SECONDS = 120;
const MINUTES = 60;
const TOP_WINDOW_MINUTES = 5;
const MAX_KEYS_PER_MINUTE = 5000; // memory cap during a flood from many addresses

const KINDS = ['blocked', 'limited', 'shed', 'attack'];
const empty = (t) => ({
  t,
  total: 0,
  s2xx: 0,
  s3xx: 0,
  s4xx: 0,
  s5xx: 0,
  blocked: 0,
  limited: 0,
  shed: 0,
  attack: 0,
  ms: 0,
  slowest: 0,
});

const seconds = new Map(); // epoch second -> bucket
const minutes = new Map(); // epoch minute -> bucket
const ipsByMinute = new Map(); // epoch minute -> Map(ip -> {n, refused, lastPath})
const pathsByMinute = new Map(); // epoch minute -> Map(route -> {n, errors, ms})
let inFlight = 0;
let peakInFlight = 0;

const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();
let loopDelayMs = 0; // sustained delay: the lowest of the last 3 one-second p99 samples
const loopSamples = [];

function bucket(map, key, keep) {
  let b = map.get(key);
  if (!b) {
    b = empty(key);
    map.set(key, b);
    if (map.size > keep) for (const k of [...map.keys()].sort((a, c) => a - c).slice(0, map.size - keep)) map.delete(k);
  }
  return b;
}

function counter(map, minute) {
  let m = map.get(minute);
  if (!m) {
    m = new Map();
    map.set(minute, m);
    for (const k of [...map.keys()]) if (k < minute - TOP_WINDOW_MINUTES) map.delete(k);
  }
  return m;
}

function bump(m, key, fields) {
  let e = m.get(key);
  if (!e) {
    if (m.size >= MAX_KEYS_PER_MINUTE) return; // keep counting totals, stop tracking new keys
    e = { n: 0, refused: 0, errors: 0, ms: 0, lastPath: null };
    m.set(key, e);
  }
  for (const [k, v] of Object.entries(fields)) e[k] = k === 'lastPath' ? v : e[k] + v;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** The endpoint with IDs replaced (/api/v1/products/:id), so IDs do not make every request unique. */
function routeOf(req) {
  const path = req.originalUrl
    .split('?')[0]
    .replace(UUID, ':id')
    .replace(/\/\d+(?=\/|$)/g, '/:n')
    .replace(/\/mpesa\/([a-z0-9-]+)\/[^/]+$/i, '/mpesa/$1/:token') // never show callback secrets
    .slice(0, 100);
  return `${req.method} ${path}`;
}

/** Records what a protection did to this request (blocked, limited, shed or attack). */
function mark(req, kind) {
  if (!KINDS.includes(kind)) return;
  req.trafficKind = kind;
}

/** Express middleware, first in the chain: counts every request when its answer is sent. */
function track(req, res, next) {
  const started = process.hrtime.bigint();
  inFlight += 1;
  peakInFlight = Math.max(peakInFlight, inFlight);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    inFlight -= 1;
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const now = Date.now();
    const sec = Math.floor(now / 1000);
    const min = Math.floor(now / 60_000);
    const cls = `s${Math.min(5, Math.max(2, Math.floor(res.statusCode / 100)))}xx`;
    for (const b of [bucket(seconds, sec, SECONDS), bucket(minutes, min, MINUTES)]) {
      b.total += 1;
      b[cls] += 1;
      b.ms += ms;
      b.slowest = Math.max(b.slowest, ms);
      if (req.trafficKind) b[req.trafficKind] += 1;
    }
    const refused = req.trafficKind ? 1 : 0;
    bump(counter(ipsByMinute, min), req.ip || 'unknown', { n: 1, refused, lastPath: routeOf(req) });
    bump(counter(pathsByMinute, min), routeOf(req), { n: 1, errors: res.statusCode >= 500 ? 1 : 0, ms });
  };
  res.on('finish', finish);
  res.on('close', finish);
  next();
}

// Event-loop delay: sampled every second. A busy server (CPU-bound, or flooded) shows
// tens to hundreds of milliseconds here; a healthy one a few. Only a SUSTAINED delay
// counts (all of the last 3 seconds), so one pause (memory clean-up, a burst of image
// processing) never makes the server refuse real customers.
const sampler = setInterval(() => {
  loopSamples.push(Math.round(loop.percentile(99) / 1e6));
  if (loopSamples.length > 3) loopSamples.shift();
  loopDelayMs = loopSamples.length < 3 ? 0 : Math.min(...loopSamples);
  loop.reset();
}, 1000);
sampler.unref();

const load = () => ({ inFlight, peakInFlight, eventLoopDelayMs: loopDelayMs });

function sumWindow(map, fromKey, toKey) {
  const out = empty(fromKey);
  for (const [k, b] of map) {
    if (k < fromKey || k > toKey) continue;
    for (const f of Object.keys(out)) if (f !== 't') out[f] = f === 'slowest' ? Math.max(out[f], b[f]) : out[f] + b[f];
  }
  return out;
}

function top(byMinute, sortKey, limit) {
  const merged = new Map();
  for (const m of byMinute.values()) {
    for (const [k, e] of m) {
      const t = merged.get(k) || { key: k, n: 0, refused: 0, errors: 0, ms: 0, lastPath: null };
      t.n += e.n;
      t.refused += e.refused;
      t.errors += e.errors;
      t.ms += e.ms;
      t.lastPath = e.lastPath || t.lastPath;
      merged.set(k, t);
    }
  }
  return [...merged.values()].sort((a, b) => b[sortKey] - a[sortKey]).slice(0, limit);
}

/** This server's picture right now. */
function snapshot(now = Date.now()) {
  const sec = Math.floor(now / 1000);
  const min = Math.floor(now / 60_000);
  const series = (map, from, to) => {
    const out = [];
    for (let k = from; k <= to; k += 1) out.push(map.get(k) || empty(k));
    return out;
  };
  return {
    instance: INSTANCE,
    at: new Date(now).toISOString(),
    load: load(),
    perSecond: series(seconds, sec - 59, sec),
    perMinute: series(minutes, min - 59, min),
    lastMinute: sumWindow(seconds, sec - 60, sec - 1),
    topAddresses: top(ipsByMinute, 'n', 25).map((e) => ({
      ip: e.key,
      requests: e.n,
      refused: e.refused,
      lastPath: e.lastPath,
    })),
    topEndpoints: top(pathsByMinute, 'n', 15).map((e) => ({
      route: e.key,
      requests: e.n,
      serverErrors: e.errors,
      avgMs: e.n ? Math.round(e.ms / e.n) : 0,
    })),
  };
}

// ---- Several servers (Redis) -------------------------------------------------------------
let redis = null;
let publisher = null;
function redisClient() {
  if (!config.realtime.redisUrl) return null;
  if (!redis) {
    const { createClient } = require('redis');
    redis = createClient({ url: config.realtime.redisUrl });
    redis.on('error', (err) => logger.warn({ err }, 'Traffic monitor: Redis unavailable'));
    redis.connect().catch(() => {});
  }
  return redis;
}

function startPublishing() {
  const r = redisClient();
  if (!r || publisher) return;
  publisher = setInterval(() => {
    if (!r.isReady) return;
    r.set(`traffic:snap:${INSTANCE}`, JSON.stringify(snapshot()), { EX: 15 }).catch(() => {});
  }, 5000);
  publisher.unref();
}

function addBuckets(a, b) {
  const out = { ...a };
  for (const f of Object.keys(out)) if (f !== 't') out[f] = f === 'slowest' ? Math.max(a[f], b[f]) : a[f] + b[f];
  return out;
}

function mergeTop(lists, key, sortKey, limit) {
  const m = new Map();
  for (const list of lists) {
    for (const e of list) {
      const t = m.get(e[key]);
      if (!t) m.set(e[key], { ...e });
      else for (const [k, v] of Object.entries(e)) if (typeof v === 'number' && k !== 'avgMs') t[k] += v;
    }
  }
  return [...m.values()].sort((a, b) => b[sortKey] - a[sortKey]).slice(0, limit);
}

/** Every API server's traffic added together (or just this server's). */
async function liveView() {
  const mine = snapshot();
  const r = redisClient();
  let snaps = [mine];
  if (r && r.isReady) {
    try {
      const keys = await r.keys('traffic:snap:*');
      const others = (await Promise.all(keys.map((k) => r.get(k))))
        .filter(Boolean)
        .map((s) => JSON.parse(s))
        .filter((s) => s.instance !== INSTANCE);
      snaps = [mine, ...others];
    } catch (err) {
      logger.warn({ err }, 'Traffic monitor: could not read other servers');
    }
  }
  const zip = (field) =>
    mine[field].map((b, i) => snaps.slice(1).reduce((acc, s) => (s[field][i] ? addBuckets(acc, s[field][i]) : acc), b));
  return {
    at: mine.at,
    servers: snaps.map((s) => ({ instance: s.instance, at: s.at, ...s.load })),
    perSecond: zip('perSecond'),
    perMinute: zip('perMinute'),
    lastMinute: snaps.slice(1).reduce((acc, s) => addBuckets(acc, s.lastMinute), mine.lastMinute),
    topAddresses: mergeTop(
      snaps.map((s) => s.topAddresses),
      'ip',
      'requests',
      25,
    ),
    topEndpoints: mergeTop(
      snaps.map((s) => s.topEndpoints),
      'route',
      'requests',
      15,
    ),
  };
}

/** Requests in the minute before the last complete one, and the average of the 30 before (spike checks). */
function minuteHistory(now = Date.now()) {
  const last = Math.floor(now / 60_000) - 1;
  const history = [];
  for (let m = last - 30; m < last; m += 1) if (minutes.has(m)) history.push(minutes.get(m).total);
  return { last: (minutes.get(last) || empty(last)).total, lastBucket: minutes.get(last) || empty(last), history };
}

function _reset() {
  seconds.clear();
  minutes.clear();
  ipsByMinute.clear();
  pathsByMinute.clear();
  inFlight = 0;
  peakInFlight = 0;
}

module.exports = {
  track,
  mark,
  snapshot,
  liveView,
  load,
  minuteHistory,
  startPublishing,
  INSTANCE,
  _reset,
  _minutes: minutes,
};
