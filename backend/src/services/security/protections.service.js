'use strict';

/**
 * The protection catalogue for the Security Center: every threat the platform defends
 * against, how it is detected, what happens automatically, the thresholds (settings the
 * Super Admin can tune), how often it fired in the last 24 hours, and what an admin
 * should do about it (the playbook). Read-only; the data comes from the settings and
 * the security event log.
 */

const db = require('../../config/database');
const settings = require('../settings.service');
const shield = require('./shield.service');

const CATEGORIES = {
  FLOOD: 'Floods and overload (DDoS)',
  BREAK_IN: 'Break-in attempts',
  PROBING: 'Scanning and injection',
  TOKENS: 'Stolen or forged sessions',
  MONEY: 'Payments and money',
  INSIDER: 'Admin accounts',
  ABUSE: 'Fake accounts and abuse',
  EDGE: 'Outside the API (network and proxy)',
};

/**
 * Each protection. `settings` are the tunable thresholds; `events` the Security Center
 * event types it produces (for the counts); `action` what happens without anyone acting.
 */
const CATALOGUE = [
  // ---- Floods and overload ------------------------------------------------------------
  {
    id: 'attack-shield',
    category: 'FLOOD',
    name: 'Attack shield (automatic levels)',
    threat: 'A flood of requests meant to make AfriCart slow or unavailable (DDoS), or a sudden overload.',
    how: 'Every 10 seconds the shield compares the last minute with the normal traffic, and watches refused, limited and attack-signature requests and server delay. In AUTO mode it rises at once (Normal → Elevated → Under attack) and comes back down one step at a time after a calm period.',
    action:
      'Tightens every limit below; under attack the first flood from an address blocks it temporarily. Alerts everyone watching security.',
    settings: [
      'security.shield_mode',
      'security.traffic_spike_multiplier',
      'security.shield_min_requests_per_minute',
      'security.shield_calm_minutes',
      'security.shield_pause_signups',
    ],
    events: ['SHIELD_LEVEL_CHANGED'],
    playbook: [
      'Open Live traffic: which addresses and endpoints are busiest?',
      'A few addresses: block them (or their range) for a few hours from the table.',
      'Very many addresses (a botnet): the network shield (Cloudflare "Under attack" mode) is the real answer; switch it on.',
      'A genuine rush (a promotion, the news): set the shield back to AUTO or Normal so real customers are not limited.',
      'Record what happened on the SHIELD_LEVEL_CHANGED event when it is over.',
    ],
  },
  {
    id: 'burst-limit',
    category: 'FLOOD',
    name: 'Burst limit per address',
    threat: 'One address sending many requests in seconds (a script, a broken app, a flood).',
    how: 'Counts requests per address in 10-second windows on each API server. The limit is lowered by the shield level (½ elevated, ¼ under attack).',
    action:
      'Refuses the extra requests ("wait a few seconds"); repeated breaches lead to a temporary block (immediately when under attack).',
    settings: ['security.burst_per_ip_per_ten_seconds', 'security.rate_limit_block_threshold'],
    events: ['RATE_LIMIT_EXCEEDED', 'API_ABUSE_SUSPECTED'],
    note: 'Generous on purpose: many Kenyan mobile users share one public address through their network.',
    playbook: [
      'If one address keeps returning after its blocks, block it for longer (or permanently, with security.block_ip_permanent).',
      'If a whole mobile network is being limited during a rush, raise the burst limit.',
    ],
  },
  {
    id: 'rate-limits',
    category: 'FLOOD',
    name: 'Request limits (15 minutes) and sign-in limits',
    threat: 'Sustained high request rates, password guessing and code guessing from one address.',
    how: 'Every API request counts against a 15-minute limit per address; sign-in, registration, password reset and verification codes have their own tighter limits. Shared between API servers with Redis.',
    action: 'Refuses with "too many requests"; repeated breaches block the address temporarily.',
    settings: ['security.rate_limit_block_threshold'],
    events: ['RATE_LIMIT_EXCEEDED'],
    playbook: ['Check whether the address is a partner or the office; if so, allow-list it.'],
  },
  {
    id: 'overload',
    category: 'FLOOD',
    name: 'Overload protection (load shedding)',
    threat: 'The server being pushed past its capacity, so every request becomes slow and times out.',
    how: 'Watches requests in progress and event-loop delay (how far behind the server is). Thresholds tighten with the shield level.',
    action:
      'New requests get "AfriCart is very busy, try again in a few seconds" (503) until it recovers. M-Pesa callbacks, health checks and the admin areas are never refused.',
    settings: ['security.max_in_flight', 'security.overload_delay_ms'],
    events: [],
    live: 'shed',
    playbook: [
      'If this happens without an attack, the platform needs more API servers (scale out) or a slow endpoint needs fixing (see slowest endpoints in Live traffic).',
    ],
  },
  {
    id: 'slow-connections',
    category: 'FLOOD',
    name: 'Slow-connection attacks',
    threat: 'Connections that send a request extremely slowly to tie up the server (slowloris).',
    how: 'The proxy (Caddy) allows 10 s for request headers and 60 s for a body; the API gives a whole request at most 2 minutes and limits headers and body sizes (JSON 100 KB, files 5 MB).',
    action: 'Slow connections are closed.',
    settings: [],
    events: [],
    edge: true,
    playbook: ['Nothing to do day to day; these limits are fixed in the deployment.'],
  },
  // ---- Break-in attempts --------------------------------------------------------------------
  {
    id: 'password-guessing',
    category: 'BREAK_IN',
    name: 'Password guessing and credential stuffing',
    threat: 'Trying many passwords, or leaked email/password lists, against many accounts.',
    how: 'Failed sign-ins per address are counted across accounts in the detection window.',
    action:
      'Raises "password guessing suspected" and blocks the address temporarily (15 min, doubling on repeats, at most 24 h).',
    settings: [
      'security.failed_login_ip_threshold',
      'security.detection_window_minutes',
      'security.auto_block_minutes',
      'security.auto_block_enabled',
    ],
    events: ['PASSWORD_GUESSING_SUSPECTED'],
    playbook: [
      'Look at the accounts targeted (event details). Ask their owners to change passwords if any sign-in succeeded from the same address.',
    ],
  },
  {
    id: 'account-lockout',
    category: 'BREAK_IN',
    name: 'Account lockout',
    threat: 'Guessing one account’s password.',
    how: 'Failed sign-ins per account, from any address.',
    action: 'Locks that account for a while; the owner can reset the password.',
    settings: ['security.login_max_failures', 'security.lockout_minutes'],
    events: ['ACCOUNT_LOCKOUT'],
    playbook: ['Repeated lockouts of one account: contact the owner; consider whether someone targets them.'],
  },
  {
    id: 'code-guessing',
    category: 'BREAK_IN',
    name: 'Code guessing (verification, pickup and delivery codes)',
    threat: 'Guessing email/SMS codes, a shop’s pickup code or a customer’s delivery PIN.',
    how: 'Each code allows a few wrong attempts; codes expire.',
    action: 'The code locks; delivery codes alert the team who can reassign the delivery.',
    settings: ['auth.otp_max_attempts', 'auth.otp_ttl_minutes'],
    events: ['DELIVERY_CODE_LOCKED', 'REPEATED_PASSWORD_RESET'],
    playbook: ['A locked delivery PIN: call the customer and the rider before reassigning.'],
  },
  // ---- Scanning and injection -------------------------------------------------------------------
  {
    id: 'scanner-probes',
    category: 'PROBING',
    name: 'Vulnerability scanners',
    threat:
      'Automated scanners looking for weaknesses (WordPress, .env files, .git, phpMyAdmin, admin panels of other software).',
    how: 'Requests for paths this platform never has are recognised at once.',
    action: 'Answered "not found" (scanners learn nothing), recorded, and the address is blocked after a few.',
    settings: ['security.attack_block_threshold'],
    events: ['SCANNER_PROBE'],
    playbook: ['Usually internet background noise; no action unless it targets real AfriCart endpoints.'],
  },
  {
    id: 'attack-tools',
    category: 'PROBING',
    name: 'Known hacking tools',
    threat: 'Tools such as sqlmap, nikto, nmap, wpscan, hydra or nuclei.',
    how: 'Recognised by how they identify themselves.',
    action: 'Refused, recorded; blocked after a few requests.',
    settings: ['security.attack_block_threshold'],
    events: ['ATTACK_TOOL'],
    playbook: ['If it is your own security test (a penetration test), allow-list the tester’s address for the test.'],
  },
  {
    id: 'injection',
    category: 'PROBING',
    name: 'Injection and path tricks',
    threat:
      'SQL injection, script injection (XSS), Log4Shell-style lookups, ../ path tricks, attempts to read system files or run commands.',
    how: 'Recognised in the request address. Independently, every database query is parameterised and every input is validated, so injected text is stored as harmless data.',
    action: 'Refused, recorded; blocked after a few.',
    settings: ['security.attack_block_threshold'],
    events: ['INJECTION_ATTEMPT'],
    playbook: [
      'Check the endpoint in the event: if it is a real AfriCart endpoint, tell the developers so they can double-check it.',
    ],
  },
  {
    id: 'restricted-probing',
    category: 'PROBING',
    name: 'Probing restricted areas',
    threat: 'Repeatedly trying admin or other people’s data without permission.',
    how: 'Refused requests (403) per address in the detection window.',
    action: 'Raises "restricted endpoint probing" and blocks the address temporarily.',
    settings: ['security.forbidden_ip_threshold'],
    events: ['FORBIDDEN_ACCESS', 'RESTRICTED_ENDPOINT_PROBING', 'ADMIN_ACCESS_DENIED'],
    playbook: [
      'If the account is a real user’s, look at what they tried (event details); suspend it if it is clearly malicious.',
    ],
  },
  // ---- Sessions and tokens -----------------------------------------------------------------------
  {
    id: 'token-tampering',
    category: 'TOKENS',
    name: 'Forged or tampered sign-in tokens',
    threat: 'Someone editing or inventing access tokens.',
    how: 'Every token’s signature is checked; invalid ones are counted per address.',
    action: 'Refused; many from one address raise "token tampering" and block it.',
    settings: ['security.invalid_token_ip_threshold'],
    events: ['INVALID_TOKEN', 'TOKEN_TAMPERING_SUSPECTED'],
    playbook: ['No user action needed; check the address in the IP lookup.'],
  },
  {
    id: 'token-theft',
    category: 'TOKENS',
    name: 'Stolen session (refresh token reuse)',
    threat: 'A copied sign-in session used on another device.',
    how: 'Refresh tokens are single-use; a reused one means two devices hold it.',
    action:
      'Ends that session at once (every token in its chain), so the copy and the original both stop working; the owner signs in again.',
    settings: [],
    events: ['REFRESH_TOKEN_REUSE'],
    playbook: [
      'Contact the account owner: they should change their password (which signs out every device) and check their phone for unknown apps.',
    ],
  },
  // ---- Money --------------------------------------------------------------------------------
  {
    id: 'forged-callbacks',
    category: 'MONEY',
    name: 'Forged M-Pesa confirmations',
    threat: 'Fake "payment received" messages to get goods without paying.',
    how: 'Callbacks need a secret address, and every payment is confirmed directly with Safaricom before an order is marked paid. Amounts must match exactly.',
    action: 'Ignored and recorded; the order stays unpaid.',
    settings: [],
    events: ['FORGED_PAYMENT_CALLBACK', 'PAYMENT_AMOUNT_MISMATCH'],
    playbook: [
      'Treat as serious: check the order and the customer account; rotate the callback secret if forged callbacks reach a valid address.',
    ],
  },
  {
    id: 'payouts',
    category: 'MONEY',
    name: 'Payout problems',
    threat: 'Withdrawals that do not complete, or money moving unexpectedly.',
    how: 'Every payout is tracked to its M-Pesa result; large withdrawals need an admin’s approval.',
    action: 'Timeouts are flagged for checking; nothing is paid twice.',
    settings: [],
    events: ['PAYOUT_TIMEOUT', 'LATE_PAYMENT_REFUND'],
    playbook: ['Check the transaction in Finance before retrying anything.'],
  },
  // ---- Admins ---------------------------------------------------------------------------------
  {
    id: 'admin-new-address',
    category: 'INSIDER',
    name: 'Admin signing in from a new address',
    threat: 'A stolen admin password used from elsewhere.',
    how: 'Each admin sign-in is compared with the addresses that admin used before.',
    action: 'Recorded and alerted.',
    settings: [],
    events: ['ADMIN_SIGN_IN_NEW_ADDRESS'],
    playbook: [
      'Ask the admin whether it was them. If not: suspend the admin account, sign out all its sessions, review the audit log.',
    ],
  },
  {
    id: 'admin-activity',
    category: 'INSIDER',
    name: 'Unusual admin activity',
    threat: 'An admin account looking at much more personal data than usual (data theft).',
    how: 'Views of sensitive records (ID documents, personal details) per admin in the detection window.',
    action: 'Raises "abnormal admin activity" and alerts.',
    settings: ['security.admin_sensitive_views_threshold'],
    events: ['ABNORMAL_ADMIN_ACTIVITY'],
    playbook: ['Review what was viewed in the audit log; talk to the admin; suspend if unexplained.'],
  },
  // ---- Abuse ------------------------------------------------------------------------------------
  {
    id: 'mass-registration',
    category: 'ABUSE',
    name: 'Mass account creation',
    threat: 'Many accounts from one source (fake shops, fake riders, promotion abuse).',
    how: 'Registrations per address per hour.',
    action: 'Raises "multiple accounts from one source" and blocks the address temporarily.',
    settings: ['security.registrations_per_ip_hour'],
    events: ['MULTIPLE_ACCOUNTS_ONE_SOURCE'],
    playbook: ['Review the new accounts from that address; suspend the fake ones.'],
  },
  {
    id: 'uploads',
    category: 'ABUSE',
    name: 'Dangerous uploads',
    threat: 'Files pretending to be photos (malware, scripts) or hiding data.',
    how: 'Every upload’s real type is checked from its content; photos are re-encoded and their hidden data (GPS, metadata) removed; size limits apply.',
    action: 'Refused and recorded.',
    settings: [],
    events: ['SUSPICIOUS_UPLOAD'],
    playbook: ['Check the uploading account; suspend if repeated.'],
  },
  // ---- Outside the API ----------------------------------------------------------------------------
  {
    id: 'network-ddos',
    category: 'EDGE',
    name: 'Network floods (large DDoS)',
    threat: 'Traffic so large it fills the server’s internet connection before reaching AfriCart.',
    how: 'No application can stop this by itself: it must be absorbed before it reaches the server, by a network shield such as Cloudflare in front of AfriCart.',
    action:
      'Configured in the deployment (docs/04-deployment.md, "Network shield"). The API then trusts the shield’s addresses so blocks still apply to the real sender.',
    settings: [],
    events: [],
    edge: true,
    playbook: [
      'During a large attack: switch the network shield to its strictest mode, then use this Security Center for what still reaches the API.',
    ],
  },
];

/** The catalogue with live values and the last 24 hours' counts. */
async function catalogue() {
  const keys = [...new Set(CATALOGUE.flatMap((p) => p.settings))];
  const values = await settings.getMany(keys);
  const { rows: meta } = await db.query(
    'SELECT key, value_type, min_value, max_value, description FROM settings WHERE key = ANY($1)',
    [keys],
  );
  const types = [...new Set(CATALOGUE.flatMap((p) => p.events))];
  const { rows: counts } = await db.query(
    `SELECT type, count(*)::int AS n, max(created_at) AS last
       FROM security_events WHERE type = ANY($1) AND created_at > now() - interval '24 hours' GROUP BY type`,
    [types],
  );
  const { rows: ever } = await db.query(
    'SELECT type, max(created_at) AS last FROM security_events WHERE type = ANY($1) GROUP BY type',
    [types],
  );
  const byType = Object.fromEntries(counts.map((c) => [c.type, c]));
  const lastEver = Object.fromEntries(ever.map((c) => [c.type, c.last]));
  const metaByKey = Object.fromEntries(meta.map((m) => [m.key, m]));
  const status = await shield.status();

  return {
    shield: { mode: status.mode, level: status.level, label: status.label },
    categories: Object.entries(CATEGORIES).map(([id, name]) => ({ id, name })),
    protections: CATALOGUE.map((p) => {
      const last24h = p.events.reduce((s, t) => s + (byType[t] ? byType[t].n : 0), 0);
      const lasts = p.events
        .map((t) => lastEver[t])
        .filter(Boolean)
        .map((d) => new Date(d).getTime());
      return {
        ...p,
        categoryName: CATEGORIES[p.category],
        automatic: !p.edge,
        settings: p.settings.map((k) => ({
          key: k,
          value: values[k],
          type: metaByKey[k] ? metaByKey[k].value_type : null,
          min: metaByKey[k] && metaByKey[k].min_value !== null ? Number(metaByKey[k].min_value) : null,
          max: metaByKey[k] && metaByKey[k].max_value !== null ? Number(metaByKey[k].max_value) : null,
          description: metaByKey[k] ? metaByKey[k].description : null,
        })),
        triggeredLast24h: last24h,
        lastTriggeredAt: lasts.length ? new Date(Math.max(...lasts)).toISOString() : null,
      };
    }),
  };
}

module.exports = { catalogue, CATALOGUE, CATEGORIES };
