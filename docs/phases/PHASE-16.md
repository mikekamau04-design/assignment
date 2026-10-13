# PHASE 16 — Security hardening and the Security Center

| | |
|---|---|
| **Current phase** | 16 of 18 |
| **Goal** | Section 55: a Security Center that shows what is happening (55.1), watches for the events listed in 55.2, lets admins manage IP addresses (55.3), protects the platform automatically without locking out real customers (55.4), and keeps a complete incident log (55.5). The security audit (55.6) was done in Phase 14. |
| **Database changes** | Migration `0021_security_center_detection.sql` adds indexes only, so the detection queries stay fast. The tables (`security_events`, `ip_rules`) date from Phase 3 (`0011`). New settings, all editable in Settings → Security: `security.auto_block_enabled` (on), `security.detection_window_minutes` (10), `security.failed_login_ip_threshold` (30), `security.forbidden_ip_threshold` (20), `security.invalid_token_ip_threshold` (20), `security.rate_limit_block_threshold` (5), `security.registrations_per_ip_hour` (15), `security.admin_sensitive_views_threshold` (20), `security.traffic_spike_multiplier` (5), `security.login_attempts_retention_days` (90). |
| **New configuration** | None required. `REDIS_URL` (Phase 15), when set, also shares rate-limit counters between API servers. |
| **Dashboard** | A new **Security Center** page (sidebar, `security.view`) with three tabs: Overview, Incident log, IP addresses. It updates live when new events arrive. |
| **Business rules** | Unchanged. Wording follows Section 55.1: the system says "suspicious activity" or "potential threat". **Only a person can mark something a confirmed incident.** |

## How automatic protection works (55.4)

```text
request ─► IP guard ─► rate limits ─► route
   │          │            │            │
   │       blocked?     too many?    refused (403 / bad token / wrong password)
   │       → 403          │            │
   │                      ▼            ▼
   │              security event recorded (once per window, not per request)
   │                              │
   │                              ▼
   │                     detector: does this complete a pattern?
   │                       ├─ no  → nothing more
   │                       ├─ suspicious → event + live alert to the Security Center
   │                       └─ clear abuse → event, alert to security staff (HIGH),
   │                                        TEMPORARY block of that one address
   └─ counted for traffic-spike detection (checked every minute)
```

| Pattern (55.2) | Recorded as | What happens automatically |
|---|---|---|
| 30+ failed sign-ins from one address on **5+ different accounts** in 10 min | Password guessing suspected · High · Potential threat | Alert + temporary block |
| Many failures on **one** account | Account lockout (Phase 3) | The account is locked for a while; the address is *not* blocked (it may be the real owner) |
| 20+ refused requests to admin or other restricted endpoints | Restricted endpoint probing · Medium · Suspicious | Alert. At 40+: High, plus a temporary block |
| 20+ forged or tampered tokens | Token tampering suspected · Medium | Alert. At 40+: High, plus a temporary block |
| Rate limit exceeded 5+ times | API abuse suspected · High | Alert + temporary block |
| 15+ new accounts from one address in an hour | Many accounts from one source · Medium | **Alert only, never a block** (shared Wi-Fi, cyber cafés and offices are common in Kenya) |
| An admin opens 20+ ID numbers or documents in 10 min | Abnormal admin activity · High | Alert to security staff |
| An admin signs in from a new address | Admin sign-in from a new address · Low | Recorded |
| Traffic 5× the normal rate (and at least 600 requests a minute) | Traffic spike · High | Alert (at most once every 15 minutes) |
| Forged payment callbacks, amount mismatches, suspicious uploads (Phases 10 and 7) | as before | They now appear in the Security Center |

**Not blocking legitimate users:**
- Automatic blocks are **always temporary**: 15 minutes, doubling for each repeat in 30 days, at most 24 hours. Only a person can block permanently.
- One address only, never a range. Safaricom and Airtel put many customers behind shared addresses, so even manual blocks wider than /24 (IPv4) or /48 (IPv6) are refused.
- Allow-listed addresses (offices, payment partners) are never rate-limited or blocked automatically.
- An admin cannot block their own address.
- An alert is raised once per address per window, so one incident does not create hundreds of events.
- `security.auto_block_enabled` turns automatic blocking off (detection and alerts continue).

## Security Center (55.1)

- **Status line:** Normal / Watch (open medium events) / Elevated (open high events) / Critical.
- **Tiles:** active threats, suspicious activity waiting for review, blocked addresses (and how many were automatic), confirmed incidents, suspicious requests, failed and successful sign-ins, rate-limit events, account lockouts, API abuse signals, authentication alerts, admin security events. Clicking a tile opens the incident log filtered to it.
- **Charts and lists:** events per hour (Nairobi time), most active source addresses, recent medium and higher events, and event types.

## Incident log and triage (55.5)

Each event keeps: when, type, severity, classification, status, source address, method and endpoint, account (if known), description, details, action taken, who classified it, who resolved it, when, and the resolution note.

- **The facts never change.** A database trigger allows changes only to status, classification and resolution.
- Triage: Open → Acknowledged → Resolved or False positive (or re-opened). Resolving or marking a false positive **requires a note**.
- Confirming an incident records who confirmed it. Every triage action is in the tamper-evident audit log.
- Filters: severity, classification, status, type, address or range, account, text, and dates.

## IP management (55.3)

- **Look up** any address: whether it is blocked or allow-listed, its rule history, its security events, and 30-day sign-in **counts**. *Which* accounts were tried is not shown (no unnecessary personal data).
- **Block** temporarily (1 hour to 30 days) or permanently, **allow-list**, **unblock**. Each needs a reason and records who and when. Each rule shows its expiry. Everything is audited (IP blocked / allow-listed / unblocked / rule removed).
- A block takes effect on all API servers within 15 seconds, and immediately on the server that made it. It also refuses live (Socket.IO) connections.

## Permissions

| Permission | Allows | Default roles |
|---|---|---|
| `security.view` | Security Center, events, address lookups. Live security alerts | Super Admin, Admin |
| `security.manage` | Triage: acknowledge, resolve, confirm incidents | Super Admin, Admin |
| `security.block_ip` | Temporary blocks, allow-list, unblock | Super Admin, Admin |
| `security.block_ip_permanent` | Permanent blocks | Super Admin |

## Hardening checklist (re-checked this phase)

| Area | State |
|---|---|
| Passwords | argon2id, never stored or logged in plain text |
| Tokens | JWT pinned to HS256, 15-minute access tokens, rotating refresh tokens with reuse detection |
| Sensitive data | National IDs and similar are encrypted at rest (AES-256-GCM). Sign-in records holding addresses are deleted after 90 days |
| HTTP | helmet headers, strict CORS, JSON size limits, validated input (Zod) on every route |
| Rate limits | per-route limits (login, registration, codes, refresh) plus a global limit. Shared through Redis when `REDIS_URL` is set |
| Payments | status verified server-side only; forged callbacks are refused and recorded |
| Secrets | `.env`, `.devdb` and Firebase keys are git-ignored, and none are tracked. No secret is in the dashboard or the apps |
| Dependencies | `npm audit --omit=dev`: 0 vulnerabilities (API and dashboard) |

## API

| Method | Path | Permission |
|---|---|---|
| GET | `/admin/security/overview?hours=` | security.view |
| GET | `/admin/security/events?severity&classification&status&type&ip&userId&q&from&to&page&limit` · `/events/types` · `/events/:id` | security.view |
| PATCH | `/admin/security/events/:id` `{status?, classification?, note?}` | security.manage |
| GET | `/admin/security/ip-rules?status&list&q&page&limit` | security.view |
| POST | `/admin/security/ip-rules` `{ip, list: BLOCK\|ALLOW, reason, hours\|null}` | security.block_ip (permanent block: security.block_ip_permanent) |
| DELETE | `/admin/security/ip-rules/:id` `{reason}` | security.block_ip |
| GET | `/admin/security/ips/:ip` | security.view |
| WS | room `admin:security`, event `security:event` | security.view |

A blocked address receives `403 IP_BLOCKED` on every API route except `/health`.

## Tests

`tests/security.test.js` adds 16 tests:
- password guessing is detected, alerted and blocked temporarily; many failures on one account are not
- endpoint probing is flagged, then blocked if it continues
- a rate-limit breach is recorded once per window; repeat offenders are blocked
- allow-listed addresses are never blocked or rate-limited
- repeat blocks double and never become permanent
- many registrations from one address only raise an alert
- unusual admin ID viewing and traffic spikes are flagged
- manual block, unblock and audit; refusing wide ranges and blocking yourself
- permanent blocks need `security.block_ip_permanent`
- triage (a note is required to close, confirmation is recorded, the facts are unchanged); overview tiles; permissions
- sign-in records are deleted after the retention period, and incidents are kept

A bug found and fixed while testing: the triage update failed on PostgreSQL ("inconsistent types deduced for parameter") and now uses explicit casts. The test fixtures also now store properly encrypted ID numbers.

**Total: 347 passing.**

Also checked in Microsoft Edge:
- 34 wrong passwords on 34 accounts from one address were detected. The address was blocked for 15 minutes, and the overview showed "Elevated".
- An invalid-token storm from a second address was flagged as suspicious, not blocked.
- Confirming and acknowledging the incident in the triage dialog worked.
- A manual block refused the address (403), and unblocking restored it.
- At phone width the page has no sideways scrolling.
