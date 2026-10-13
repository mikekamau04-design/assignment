# Security 2: the attack shield (DDoS and attack defence)

| | |
|---|---|
| **Goal** | Make the Security Center (admin site, with Super Admin controls) defend against floods (DDoS) and attacks, and show in detail everything that may happen and what blocks it. |
| **Built on** | Phase 16 Security Center: automatic temporary blocks, IP rules, incident log and triage, rate limits, password-guessing and abuse detection. |
| **New in the API** | Attack shield (levels and modes), burst limit per address, overload protection, attack-signature detection, live traffic monitor, protection catalogue, stricter server and proxy timeouts. 4 new endpoints, 8 new settings, 1 new permission. |
| **New in the dashboard** | Security Center → **Live traffic & shield** and **Protections** tabs. |
| **Business rules** | Unchanged. Pausing sign-ups during an attack exists but is **off** unless a Super Admin turns it on. |
| **Tests** | API 434 (17 new, `tests/shield.test.js`), dashboard 25 (3 new). Checked in Edge against the real API with a scripted attack. |

## What protects AfriCart now

On every API request, in order:

1. **Blocked addresses**: refused (Phase 16; automatic blocks are temporary and double on repeat offences).
2. **Attack signatures**: refused at once and recorded once per address per 10 minutes. The address is blocked after `security.attack_block_threshold` of them (3).
   - **Vulnerability scanners** asking for paths this platform never has (`.env`, `.git`, WordPress, phpMyAdmin, `.php` files, other software's admin panels) get "not found", so they learn nothing.
   - **Hacking tools** that identify themselves (sqlmap, nikto, nmap, wpscan, hydra, nuclei and others).
   - **Injection and path tricks** in the address: SQL injection, script injection, Log4Shell-style lookups, `../`, `/etc/passwd`, command injection. The patterns are specific, so ordinary searches like "O'Brien", "select tomatoes" or "Union Avenue" pass. Request bodies are not pattern-matched: every query is parameterised and every body validated, so injected text in a form is harmless data.
3. **Burst limit per address**: `security.burst_per_ip_per_ten_seconds` (150) in 10-second windows, lowered by the shield level. Cuts floods within seconds. Repeated breaches lead to a temporary block (at once when under attack).
4. **Overload protection**: when one API server has too many requests in progress (`security.max_in_flight`, 400) or a **sustained** delay (`security.overload_delay_ms`, 400 ms for 3 seconds in a row), new requests get *503 "AfriCart is very busy, try again in a few seconds"* instead of everyone timing out.
5. **Sign-ups paused** while *Under attack*, only if a Super Admin chose that (`security.shield_pause_signups`, off).
6. **The 15-minute request limits and sign-in limits** (Phase 16), as before.

**Never refused by 3–5:**
- **M-Pesa callbacks:** money must always be recorded.
- **Health checks.**
- **The admin and Super Admin areas:** signed-in admins can respond during an attack. These still need an admin session and keep their 15-minute limits.

Allow-listed addresses skip 2–4.

## The attack shield

| Level | What changes |
|---|---|
| **Normal** | Everyday limits |
| **Elevated** | Burst limit halved; overload protection 25% earlier; everyone watching security alerted |
| **Under attack** | Burst limit at a quarter; the first breach blocks the address; overload protection at half; optional sign-up pause; critical alert |

- **Mode `AUTO` (default):** every 10 s the shield reads the live traffic and decides the level.
  - **Elevated** when the last minute is `security.traffic_spike_multiplier` (5)× the normal minute, or there were overload refusals, ≥ 20 attack signatures, ≥ 200 limited requests, or a sustained server delay.
  - **Under attack** at twice that surge, ≥ 100 overload refusals or ≥ 1,000 limited requests.
  - A surge only counts above `security.shield_min_requests_per_minute` (600), so a small site is never "under attack".
  - It rises at once and comes down **one level at a time** after `security.shield_calm_minutes` (10) without signals.
- **Fixed mode:** a Super Admin (new permission **`security.shield`**) can fix *Normal*, *Elevated* or *Under attack* (for a planned promotion, or while handling an attack), and return it to *Automatic*. A reason is required; it is recorded in the settings history and the audit log.
- **Every level change** is a `SHIELD_LEVEL_CHANGED` event (Elevated: high, alerts; Under attack: critical, alerts), and the dashboard updates live.
- **Several API servers:** each decides its automatic level from its own traffic (a flood reaches all of them); a fixed level applies to all.

## Live traffic (Security Center → Live traffic & shield)

Refreshes every 5 seconds; shield changes arrive live. It shows:
- The shield: level, mode, since when, why, and what it does now. Super Admins get the controls.
- The last minute: requests (against normal), blocked, over limits, attack signatures, refused because overloaded, server delay, requests in progress.
- Charts: requests per second, refused per second, requests per minute for the last hour.
- **Busiest addresses** (last 5 minutes) with requests, refused and last endpoint, plus *History* and **Block** buttons.
- **Busiest endpoints**, with server errors and average time. IDs are replaced by `:id`, and M-Pesa callback secrets are never shown.
- API servers: requests in progress, peak, delay.

With `REDIS_URL` every API server publishes its numbers and the page adds them up; without Redis it shows the one server. It is a live view kept in memory, not a log.

## Protections (Security Center → Protections)

The catalogue of **21 protections in 8 groups**:
- floods and overload (DDoS)
- break-in attempts
- scanning and injection
- stolen or forged sessions
- payments and money
- admin accounts
- fake accounts and abuse
- outside the API

Each protection is a row showing whether it is automatic, how often it fired in the last 24 hours, and the threat. Opening it shows:
- **How it is detected**
- **What happens automatically**
- **Thresholds:** the live setting values, each changeable by whoever holds the setting's permission, with a reason
- **When it last fired**, with a link to the events
- **What to do:** the playbook

You can filter by group or text, or show only the protections that fired.

## New API endpoints (`/api/v1/admin/security/...`)

| | Permission | |
|---|---|---|
| `GET /traffic` | security.view | Live traffic (all servers) |
| `GET /shield` | security.view | Mode, level, reason, effects, signals |
| `PUT /shield` | **security.shield** | `{ mode: AUTO \| NORMAL \| ELEVATED \| UNDER_ATTACK, reason }` |
| `GET /protections` | security.view | The catalogue with live thresholds and 24-hour counts |

**New error codes:**
- `REQUEST_REJECTED` (400): attack signature
- `SERVER_BUSY` (503, `Retry-After: 5`): overloaded
- `SIGNUPS_PAUSED` (503): sign-ups paused under attack

**New settings** (Security group), all changeable by a Super Admin:
- `security.shield_mode`: the shield mode (`AUTO` by default)
- `security.shield_min_requests_per_minute`, `security.shield_calm_minutes`, `security.shield_pause_signups`: when the automatic shield rises and falls, and the optional sign-up pause
- `security.burst_per_ip_per_ten_seconds`: the per-address burst limit
- `security.max_in_flight`, `security.overload_delay_ms`: overload protection
- `security.attack_block_threshold`: attack signatures before an address is blocked

Run `npm run db:seed` on an existing database to add them. The seed never overwrites values already set.

## Server and proxy hardening

- **API:**
  - A whole request may take at most 2 minutes (`requestTimeout`), enough for a 5 MB photo on slow mobile data.
  - At most 100 headers per request.
- **Caddy:**
  - Headers must arrive within 10 s and a body within 60 s.
  - Responses must be sent within 120 s, and idle connections close after 2 minutes.
  - Headers are limited to 16 KB.

Together these stop slow-connection (slowloris) attacks.

## Large floods

No application can absorb a flood that fills the server's internet connection. That is the network shield's job, which means running behind Cloudflare: see [docs/04-deployment.md, section 7](../04-deployment.md). The guide covers the setup, an extra rate rule for sign-ins, and what to do during and after an attack. The catalogue lists this as "Outside the API".

## Checked

- **API tests** (`tests/shield.test.js`, 17):
  - Scanners get "not found", are recorded once and are blocked after 3. Hacking tools and injection are refused. Ordinary searches with quotes and SQL-like words pass.
  - The burst limit cuts a flood without affecting other addresses. Under attack, the first breach blocks the address.
  - Overload gets 503 with Retry-After, both for too many requests in progress and for a lagging server. M-Pesa callbacks and the Security Center are never refused.
  - AUTO rises at once on a 25× surge, alerts everyone watching security, and steps down one level at a time after the calm period.
  - A small busy site is never "under attack".
  - Only `security.shield` holders can fix the level. Invalid modes are refused, both through the shield endpoint and the settings page. Changes are audited.
  - Sign-ups are paused only when chosen.
  - The live traffic and protection catalogue are complete, and M-Pesa secrets never appear.
- **Dashboard tests:**
  - The shield banner, numbers and tables.
  - A Super Admin fixes the level with a reason, and can block the busiest address.
  - The catalogue's filters and threshold editing.
- **In Edge against the real API**, a scripted attack from outside addresses:
  - The scanner got 404, 404, 404, then 403 (blocked).
  - sqlmap and injection got 400.
  - Of a 220-request parallel flood, 150 were served and 70 refused.
  - An ordinary visitor was still served.
  - In the dashboard: Live traffic showed the flooding address (660 requests, 210 refused) and the scanner paths. The shield went to *Elevated* by itself. Protections showed what fired. IP addresses showed the three automatic blocks with reasons and end times. The Super Admin fixed *Elevated* with a reason and returned to automatic.
  - A scanner seen again two hours later was blocked for 30 minutes instead of 15 (repeat offence).

## Found and fixed while building

| Problem | Fix |
|---|---|
| Overload was judged on a single one-second reading of server delay, so a momentary pause (memory clean-up, image processing) could refuse real customers | Only a delay sustained for 3 seconds in a row counts |
| A setting name with digits (`…_10s`) is refused by the settings table | Renamed `security.burst_per_ip_per_ten_seconds` |
| Wide tables pushed the dashboard's two-column layout past the screen | Columns may shrink; tables scroll inside their panel |
| The protection list was 10,000 pixels long | One collapsible row per protection |

## Also checked: shop colours (MOBILE-5) in the browser

- **Seller app in Edge:**
  - A purple main colour and grey text showed "Hard to read" (1.6:1, needs 4.5:1).
  - The suggested readable grey fixed it, and the colours saved.
  - The tip text now uses plain words ("Accent on page background") instead of the API's field names.
- **Customer app:** the shop page showed the purple header and the saved text colour.
