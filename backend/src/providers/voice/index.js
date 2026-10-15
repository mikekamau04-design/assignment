'use strict';

/**
 * Masked calls between a rider and a customer (UPDATE-11).
 *
 * How a call goes: AfriCart asks the provider to ring the CALLER from the virtual number.
 * When they answer, the provider asks our callback what to do; we answer "connect to the
 * other person" (<Dial>). Both phones only ever show the virtual number.
 *
 *   ringCaller({ to, sessionRef })  -> { providerSessionId }
 *   dialXml(phone)                  -> the provider's instruction to connect the call
 *   parseCallback(body)             -> { providerSessionId, active, durationSeconds, status }
 *
 *   simulated       development and tests: no phone rings; tests drive the callback.
 *   africastalking  Africa's Talking Voice (AT_USERNAME, AT_API_KEY, AT_VOICE_NUMBER).
 */

const crypto = require('node:crypto');
const config = require('../../config');

const cfg = () => config.voice;

/** Calls the simulator "made", for tests and the development log. */
const simulatedCalls = [];

async function ringCallerAfricasTalking({ to, sessionRef }) {
  const base =
    cfg().username === 'sandbox' ? 'https://voice.sandbox.africastalking.com' : 'https://voice.africastalking.com';
  const res = await fetch(`${base}/call`, {
    method: 'POST',
    headers: { apiKey: cfg().apiKey, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: cfg().username, from: cfg().virtualNumber, to, clientRequestId: sessionRef }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  const entry = data?.entries?.[0];
  if (!res.ok || !entry || !entry.sessionId || !/queued/i.test(String(entry.status || ''))) {
    throw new Error(`Africa's Talking did not place the call: ${entry?.status || data?.errorMessage || res.status}`);
  }
  return { providerSessionId: entry.sessionId };
}

async function ringCaller({ to, sessionRef }) {
  if (cfg().provider === 'africastalking') return ringCallerAfricasTalking({ to, sessionRef });
  const providerSessionId = `SIM-CALL-${crypto.randomBytes(6).toString('hex')}`;
  simulatedCalls.push({ to, sessionRef, providerSessionId, at: new Date() });
  return { providerSessionId };
}

const xmlEscape = (s) =>
  String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);

/** Connects the answered call to the other person; the virtual number is shown to them. */
function dialXml(phone) {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Dial phoneNumbers="${xmlEscape(phone)}" record="false" sequential="true"/></Response>`;
}

/** Ends the call politely when it cannot be connected. */
function sayXml(text) {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Say>${xmlEscape(text)}</Say></Response>`;
}

/** Africa's Talking posts form fields; the simulator posts the same names. */
function parseCallback(body) {
  const b = body || {};
  if (!b.sessionId) return null;
  return {
    providerSessionId: String(b.sessionId),
    active: String(b.isActive) === '1',
    durationSeconds:
      b.durationInSeconds === undefined ? null : Math.max(0, Math.round(Number(b.durationInSeconds) || 0)),
    status: b.status ? String(b.status) : null,
  };
}

function tokenMatches(given) {
  const expected = Buffer.from(String(cfg().callbackToken || (cfg().provider === 'simulated' ? SIMULATED_TOKEN : '')));
  const actual = Buffer.from(String(given || ''));
  return expected.length > 0 && expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

/** Used for the callback URL when VOICE_CALLBACK_TOKEN is not set (development and tests only). */
const SIMULATED_TOKEN = 'simulated-voice-callback-token-for-dev-only';

module.exports = { ringCaller, dialXml, sayXml, parseCallback, tokenMatches, simulatedCalls, SIMULATED_TOKEN };
