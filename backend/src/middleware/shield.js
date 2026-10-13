'use strict';

/**
 * The attack shield on every API request (after blocked addresses are refused).
 * In order:
 *
 *  1. Attack signatures: vulnerability scanners looking for WordPress, .env files, .git,
 *     admin panels of other software; hacking tools by their User-Agent (sqlmap, nikto…);
 *     SQL/script injection and path tricks (../, /etc/passwd, ${jndi:) in the address.
 *     Refused at once, recorded (once per address and kind per 10 minutes), and the
 *     address is blocked temporarily after security.attack_block_threshold of them.
 *     Request bodies are not inspected here: every query is parameterised and every body
 *     validated, so injected text in a form is harmless data.
 *  2. Burst limit per address (security.burst_per_ip_per_ten_seconds, lowered by the shield level):
 *     floods are cut within seconds, before the per-15-minute limits even notice.
 *  3. Overload protection: when too many requests are in progress or the server is
 *     lagging (security.max_in_flight, security.overload_delay_ms), new requests get
 *     503 "busy, try again shortly" instead of everyone timing out.
 *  4. Under attack, and only if the Super Admin chose it: new sign-ups are paused.
 *
 * Never refused by 2-4: M-Pesa callbacks (money must always be recorded), health checks,
 * and the admin and Super Admin areas (signed-in admins can respond during an attack; those
 * areas still need an admin session and keep their normal 15-minute limits).
 * In automated tests 2-4 are skipped unless the request sends `x-test-shield: on`.
 * Allow-listed addresses skip 1-3.
 */

const AppError = require('../utils/AppError');
const config = require('../config');
const settings = require('../services/settings.service');
const traffic = require('../services/security/traffic.service');
const shield = require('../services/security/shield.service');
const ipRules = require('../services/security/ipRules.service');
const securityEvents = require('../services/securityEvent.service');
const { requestContext } = require('../utils/requestContext');

// ---- Attack signatures ------------------------------------------------------------------
/** Paths that only scanners ask for (this API has none of them). */
const SCANNER_PATHS = [
  /\/\.env(\.|$|\/)/i,
  /\/\.git(\/|$)/i,
  /\/\.(svn|hg|aws|ssh|htaccess|htpasswd|DS_Store)/i,
  /\/wp-(admin|login|content|includes|json)|\/xmlrpc\.php|\/wordpress\//i,
  /\/(php|pma|phpmyadmin|myadmin|adminer)[^/]*\.?php|\/phpmyadmin/i,
  /\.(php\d?|asp|aspx|jsp|cgi|pl)(\?|$)/i,
  /\/cgi-bin\//i,
  /\/(actuator|server-status|server-info|console|manager\/html|solr|jenkins|boaform|HNAP1)(\/|$)/i,
  /\/vendor\/phpunit|\/telescope|\/_ignition|\/debug\/default/i,
  /\/(config|backup|db|database|dump)\.(sql|zip|tar|gz|bak|json|yml|yaml)$/i,
];

/** Known attack tools announce themselves. */
const ATTACK_TOOLS =
  /\b(sqlmap|nikto|nmap|masscan|zgrab|acunetix|nessus|openvas|wpscan|dirbuster|gobuster|feroxbuster|ffuf|hydra|nuclei|jaeles|w3af|havij|commix|xsstrike|arachni|skipfish|whatweb|zmeu|morfeus)\b/i;

/** Injection and path tricks in the address. Specific on purpose: a search for "O'Brien" or "1=1 offers" passes. */
const INJECTION = [
  /\bunion(\s|\+|%20|\/\*.*?\*\/)+(all(\s|\+|%20)+)?select\b/i,
  /'\s*(or|and)\s*'?\d+'?\s*=\s*'?\d+/i,
  /;\s*(drop|truncate|alter|delete|insert|update)\s+(table|from|into)?/i,
  /\b(sleep|benchmark|pg_sleep|waitfor\s+delay)\s*\(/i,
  /\bxp_cmdshell\b|\binformation_schema\b|\bpg_catalog\b/i,
  /<\s*script\b|javascript\s*:|\bon(error|load|mouseover)\s*=|<\s*(iframe|svg|img)[^>]*\bon\w+\s*=/i,
  /\$\{\s*(jndi|env|sys|java):/i,
  /(\.\.|%2e%2e|%252e%252e)(\/|\\|%2f|%5c)/i,
  /\/etc\/(passwd|shadow|hosts)|\bboot\.ini\b|\bwin\.ini\b/i,
  /\b(cmd|powershell)(\.exe)?\s*\/c\b|\|\s*(curl|wget|bash|sh)\b/i,
];

function decode(s) {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

/** What kind of attack signature this request carries, if any. */
function signatureOf(req) {
  const ua = req.get('user-agent') || '';
  if (ATTACK_TOOLS.test(ua)) return { kind: 'ATTACK_TOOL', detail: ua.slice(0, 120) };
  const url = req.originalUrl || req.url;
  const path = url.split('?')[0];
  if (SCANNER_PATHS.some((re) => re.test(path))) return { kind: 'SCANNER_PROBE', detail: path.slice(0, 200) };
  const raw = `${url} ${decode(url)}`;
  const hit = INJECTION.find((re) => re.test(raw));
  if (hit) return { kind: 'INJECTION_ATTEMPT', detail: decode(url).slice(0, 200) };
  return null;
}

const SIGNATURE_TEXT = {
  ATTACK_TOOL: 'A known hacking or scanning tool identified itself.',
  SCANNER_PROBE: 'A request for files or admin pages this platform does not have (typical of vulnerability scanners).',
  INJECTION_ATTEMPT: 'A request containing database or script injection, or a path trick.',
};

// ---- Per-address memory (this server) ----------------------------------------------------
const hits = new Map(); // ip -> { signatures: [times], burst: {window, n}, reported: {kind: time} }
function entry(ip) {
  let e = hits.get(ip);
  if (!e) {
    if (hits.size > 50_000) hits.clear(); // a flood from very many addresses: start afresh
    e = { signatures: [], window: 0, n: 0, reported: {} };
    hits.set(ip, e);
  }
  return e;
}

function reportOnce(e, key, minutes, fn) {
  const now = Date.now();
  if (e.reported[key] && now - e.reported[key] < minutes * 60_000) return;
  e.reported[key] = now;
  void fn();
}

async function blockAddress(ip, reason) {
  const detector = require('../services/security/detector.service');
  return detector.blockNow(ip, reason);
}

// ---- Routes that are never refused (2-4) ------------------------------------------------
const NEVER_REFUSED = [
  /^\/health/,
  /^\/payments\/mpesa\//, // Safaricom callbacks: money must always be recorded
  /^\/(admin|super-admin)\//, // signed-in admins responding to the attack
];

async function shieldGuard(req, res, next) {
  try {
    if (NEVER_REFUSED.slice(0, 2).some((re) => re.test(req.path))) return next();
    const ip = req.ip;
    if (await ipRules.isAllowed(ip)) return next();
    const e = entry(ip);
    const level = shield.level();
    const fx = shield.effects(level);

    // 1. Attack signatures
    const sig = signatureOf(req);
    if (sig) {
      traffic.mark(req, 'attack');
      const now = Date.now();
      const windowMin = Number(await settings.get('security.detection_window_minutes'));
      e.signatures = e.signatures.filter((t) => now - t < windowMin * 60_000);
      e.signatures.push(now);
      const threshold = Number(await settings.get('security.attack_block_threshold'));
      let actionTaken = 'REQUEST_REFUSED';
      if (e.signatures.length >= threshold) {
        const r = await blockAddress(ip, `${e.signatures.length} requests with attack signatures (${sig.kind})`);
        actionTaken = r.actionTaken;
        e.signatures = [];
      }
      reportOnce(e, sig.kind, 10, () =>
        securityEvents.record({
          type: sig.kind,
          severity: sig.kind === 'SCANNER_PROBE' ? 'LOW' : 'MEDIUM',
          classification: 'SUSPICIOUS',
          ctx: requestContext(req),
          description: SIGNATURE_TEXT[sig.kind],
          metadata: { detail: sig.detail, userAgent: (req.get('user-agent') || '').slice(0, 200), shieldLevel: level },
          actionTaken,
        }),
      );
      // Scanners learn nothing: the same answer as for any unknown address.
      return next(new AppError(sig.kind === 'SCANNER_PROBE' ? 'NOT_FOUND' : 'REQUEST_REJECTED'));
    }

    if (NEVER_REFUSED.some((re) => re.test(req.path))) return next();
    if (config.isTest && req.get('x-test-shield') !== 'on') return next();

    // 2. Burst limit per address (10-second windows)
    const window = Math.floor(Date.now() / 10_000);
    if (e.window !== window) {
      e.window = window;
      e.n = 0;
    }
    e.n += 1;
    const burst = Math.max(
      10,
      Math.floor(Number(await settings.get('security.burst_per_ip_per_ten_seconds')) * fx.burstFactor),
    );
    if (e.n > burst) {
      traffic.mark(req, 'limited');
      res.set('Retry-After', '10');
      if (e.n === burst + 1) {
        let actionTaken = 'REQUESTS_REFUSED';
        if (fx.blockOnFirstBurst)
          actionTaken = (await blockAddress(ip, `Flood of requests while the shield is ${fx.label}`)).actionTaken;
        reportOnce(e, 'REQUEST_FLOOD', 5, () =>
          securityEvents.record({
            type: 'RATE_LIMIT_EXCEEDED',
            severity: fx.blockOnFirstBurst ? 'MEDIUM' : 'LOW',
            classification: 'SECURITY_EVENT',
            ctx: requestContext(req),
            userId: req.auth ? req.auth.userId : null,
            description: `More than ${burst} requests in 10 seconds from one address (shield: ${fx.label}).`,
            metadata: { limit: 'burst', perTenSeconds: burst, shieldLevel: level },
            actionTaken,
          }),
        );
      }
      return next(new AppError('RATE_LIMITED', 'Too many requests at once. Please wait a few seconds.'));
    }

    // 3. Overload protection
    const { inFlight, eventLoopDelayMs } = traffic.load();
    const maxInFlight = Math.floor(Number(await settings.get('security.max_in_flight')) * fx.overloadFactor);
    const maxDelay = Math.floor(Number(await settings.get('security.overload_delay_ms')) * fx.overloadFactor);
    if (inFlight > maxInFlight || eventLoopDelayMs > maxDelay) {
      traffic.mark(req, 'shed');
      res.set('Retry-After', '5');
      return next(new AppError('SERVER_BUSY'));
    }

    // 4. Sign-ups paused under attack (optional)
    if (level === 'UNDER_ATTACK' && req.method === 'POST' && /^\/auth\/register\//.test(req.path)) {
      if ((await settings.get('security.shield_pause_signups')) === true) {
        res.set('Retry-After', '600');
        return next(new AppError('SIGNUPS_PAUSED'));
      }
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

function _reset() {
  hits.clear();
}

module.exports = { shieldGuard, signatureOf, SCANNER_PATHS, ATTACK_TOOLS, INJECTION, _reset };
