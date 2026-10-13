'use strict';

/**
 * The attack shield: how strict the API is right now.
 *
 *   NORMAL        everyday limits
 *   ELEVATED      something unusual (a surge, overload, many attack signatures):
 *                 per-address burst limit halved, overload protection kicks in earlier
 *   UNDER_ATTACK  a flood is likely: burst limit a quarter, the first breach blocks the
 *                 address for a while, overload protection earliest, optionally new
 *                 sign-ups paused (a Super Admin choice, off by default)
 *
 * Mode (setting security.shield_mode, changed by a Super Admin with security.shield):
 *   AUTO     the level follows live traffic (default). It goes up at once and comes down
 *            one step at a time, only after security.shield_calm_minutes without signals.
 *   NORMAL / ELEVATED / UNDER_ATTACK   fixed by a person until changed back to AUTO.
 *
 * Every level change is an event in the Security Center; ELEVATED and UNDER_ATTACK alert
 * everyone who watches security. Never stricter than needed for long: AUTO always relaxes.
 *
 * Each API server decides its automatic level from its own traffic (a flood reaches every
 * server behind the load balancer, so they rise together). A manual level applies to all.
 */

const settings = require('../settings.service');
const traffic = require('./traffic.service');
const logger = require('../../utils/logger');

const LEVELS = ['NORMAL', 'ELEVATED', 'UNDER_ATTACK'];
const MODES = ['AUTO', ...LEVELS];

/** What each level does (shown in the Security Center, used by the shield middleware). */
const EFFECTS = {
  NORMAL: {
    label: 'Normal',
    burstFactor: 1,
    overloadFactor: 1,
    blockOnFirstBurst: false,
    describe: [
      'Everyday request limits per address.',
      'Addresses that go over their limits repeatedly are blocked for a short time.',
      'Requests are refused with "busy, try again" only when the server is truly overloaded.',
    ],
  },
  ELEVATED: {
    label: 'Elevated',
    burstFactor: 0.5,
    overloadFactor: 0.75,
    blockOnFirstBurst: false,
    describe: [
      'Burst limit per address halved.',
      'Overload protection starts earlier, so the server stays responsive for everyone else.',
      'Everyone watching security is alerted.',
    ],
  },
  UNDER_ATTACK: {
    label: 'Under attack',
    burstFactor: 0.25,
    overloadFactor: 0.5,
    blockOnFirstBurst: true,
    describe: [
      'Burst limit per address at a quarter.',
      'The first breach blocks the address temporarily (normally it takes several).',
      'Overload protection at its earliest.',
      'New sign-ups paused, if the Super Admin has chosen that.',
      'Payments from M-Pesa, health checks and admins signing in are never refused.',
    ],
  },
};

let state = { level: 'NORMAL', since: new Date().toISOString(), reason: 'Starting up', signals: null, calmSince: null };
let timer = null;

async function mode() {
  const m = String((await settings.get('security.shield_mode')) || 'AUTO').toUpperCase();
  return MODES.includes(m) ? m : 'AUTO';
}

/** What the live traffic says, and the level it points to. */
async function readSignals(now = Date.now()) {
  const [multiplier, minVolume] = (
    await Promise.all([
      settings.get('security.traffic_spike_multiplier'),
      settings.get('security.shield_min_requests_per_minute'),
    ])
  ).map(Number);
  const overloadMs = Number(await settings.get('security.overload_delay_ms'));
  const { last, lastBucket, history } = traffic.minuteHistory(now);
  const normal = history.length >= 10 ? history.reduce((a, b) => a + b, 0) / history.length : null;
  const ratio = normal ? last / Math.max(normal, 1) : null;
  const { eventLoopDelayMs } = traffic.load();
  const surge = ratio !== null && last >= minVolume;
  const signals = {
    requestsLastMinute: last,
    normalPerMinute: normal === null ? null : Math.round(normal),
    surgeRatio: ratio === null ? null : Math.round(ratio * 10) / 10,
    refusedOverloaded: lastBucket.shed,
    rateLimited: lastBucket.limited,
    attackSignatures: lastBucket.attack,
    blockedAddresses: lastBucket.blocked,
    eventLoopDelayMs,
  };
  const reasons = { UNDER_ATTACK: [], ELEVATED: [] };
  if (surge && ratio >= multiplier * 2)
    reasons.UNDER_ATTACK.push(`${last} requests in a minute, ${signals.surgeRatio}× normal`);
  if (lastBucket.shed >= 100)
    reasons.UNDER_ATTACK.push(`${lastBucket.shed} requests refused because the server was overloaded`);
  if (lastBucket.limited >= 1000) reasons.UNDER_ATTACK.push(`${lastBucket.limited} requests over their limits`);
  if (surge && ratio >= multiplier)
    reasons.ELEVATED.push(`${last} requests in a minute, ${signals.surgeRatio}× normal`);
  if (lastBucket.shed > 0)
    reasons.ELEVATED.push(`${lastBucket.shed} requests refused because the server was overloaded`);
  if (lastBucket.attack >= 20) reasons.ELEVATED.push(`${lastBucket.attack} requests with attack signatures`);
  if (lastBucket.limited >= 200) reasons.ELEVATED.push(`${lastBucket.limited} requests over their limits`);
  if (eventLoopDelayMs >= overloadMs) reasons.ELEVATED.push(`server delay ${eventLoopDelayMs} ms`);
  const level = reasons.UNDER_ATTACK.length ? 'UNDER_ATTACK' : reasons.ELEVATED.length ? 'ELEVATED' : 'NORMAL';
  return { signals, level, reasons: reasons[level] || [] };
}

async function announce(prev, next, reason, by) {
  const detector = require('./detector.service');
  const severity = next === 'UNDER_ATTACK' ? 'CRITICAL' : next === 'ELEVATED' ? 'HIGH' : 'INFO';
  const raising = LEVELS.indexOf(next) > LEVELS.indexOf(prev);
  await detector.raise({
    type: 'SHIELD_LEVEL_CHANGED',
    severity,
    classification: 'SECURITY_EVENT',
    description: `Attack shield ${raising ? 'raised' : 'lowered'}: ${EFFECTS[prev].label} → ${EFFECTS[next].label}. ${reason}`,
    metadata: { from: prev, to: next, by, signals: state.signals },
    actionTaken: `SHIELD_${next}`,
  });
  const realtime = require('../../realtime');
  realtime.emit('admin:security', 'security:shield', await status());
}

function setLevel(next, reason, by) {
  const prev = state.level;
  if (prev === next) return null;
  state = { ...state, level: next, since: new Date().toISOString(), reason, calmSince: null };
  logger.warn({ from: prev, to: next, reason, by }, 'Attack shield level changed');
  return announce(prev, next, reason, by).catch((err) => logger.error({ err }, 'Could not announce shield change'));
}

/** Runs every 10 s: follows the traffic in AUTO mode, applies a manual level otherwise. */
async function evaluate(now = Date.now()) {
  try {
    const m = await mode();
    const read = await readSignals(now);
    state.signals = read.signals;
    if (m !== 'AUTO') {
      await setLevel(m, 'Set by a Super Admin', 'SUPER_ADMIN');
      return state.level;
    }
    const current = LEVELS.indexOf(state.level);
    const wanted = LEVELS.indexOf(read.level);
    if (wanted > current) {
      await setLevel(read.level, read.reasons.join('; '), 'AUTO');
    } else if (wanted < current) {
      // Come down one step at a time, after a calm period.
      const calmMinutes = Number(await settings.get('security.shield_calm_minutes'));
      if (!state.calmSince) state.calmSince = now;
      if (now - state.calmSince >= calmMinutes * 60_000) {
        await setLevel(LEVELS[current - 1], `Calm for ${calmMinutes} minutes`, 'AUTO');
        state.calmSince = now;
      }
    } else {
      state.calmSince = null;
    }
  } catch (err) {
    logger.error({ err }, 'Attack shield evaluation failed');
  }
  return state.level;
}

function start() {
  if (timer) return;
  timer = setInterval(() => void evaluate(), 10_000);
  timer.unref();
}

function stop() {
  clearInterval(timer);
  timer = null;
}

/** The level the middleware applies right now (no database access on the hot path). */
const level = () => state.level;
const effects = (l = state.level) => EFFECTS[l];

async function status() {
  const m = await mode();
  return {
    mode: m,
    level: state.level,
    label: EFFECTS[state.level].label,
    since: state.since,
    reason: state.reason,
    effects: EFFECTS[state.level].describe,
    levels: LEVELS.map((l) => ({ level: l, label: EFFECTS[l].label, effects: EFFECTS[l].describe })),
    signals: state.signals || (await readSignals()).signals,
    pauseSignupsUnderAttack: (await settings.get('security.shield_pause_signups')) === true,
  };
}

/** A Super Admin fixes the level (or returns to AUTO). Audited through the settings history. */
async function setMode(auth, { mode: next, reason }, ctx) {
  const settingsAdmin = require('../superAdmin/settingsAdmin.service');
  await settingsAdmin.update('security.shield_mode', auth, { value: next, reason }, ctx);
  if (next !== 'AUTO') await setLevel(next, `Set by a Super Admin: ${reason}`, auth.userId);
  else await evaluate();
  return status();
}

function _reset() {
  state = { level: 'NORMAL', since: new Date().toISOString(), reason: 'Reset', signals: null, calmSince: null };
}

module.exports = {
  LEVELS,
  MODES,
  EFFECTS,
  evaluate,
  start,
  stop,
  level,
  effects,
  status,
  setMode,
  readSignals,
  _reset,
};
