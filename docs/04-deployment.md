# 04 — Deployment Architecture

## 1. Target topology

```text
 Customer / Vendor / Rider apps           Admin dashboard (static SPA)
 (Google Play, App Store)                 served from CDN (e.g. Cloudflare Pages / S3+CloudFront)
            │                                         │
            └─────────────── HTTPS / WSS ─────────────┘
                                │
                  ┌─────────────▼──────────────┐
                  │ Cloudflare (DNS, TLS, WAF, │
                  │ DDoS, bot rules, CDN)      │
                  └─────────────┬──────────────┘
                  ┌─────────────▼──────────────┐
                  │ Load balancer (sticky WS)  │
                  └──────┬───────────────┬─────┘
             ┌───────────▼───┐     ┌─────▼─────────┐
             │ api container │ ... │ api container │   Node 24 LTS (deploy/api.Dockerfile)
             └──────┬────────┘     └──────┬────────┘   background jobs run inside the API
                    │  ┌──────────────────┘            (row locks make them safe on every
      ┌─────────────▼──▼─────┐   ┌─────────────────────┐  instance; JOBS_ENABLED=false to opt out)
      │ PostgreSQL 18 + PostGIS│   │ Redis (AUTH)        │
      │ TLS, backups/PITR      │   │ live events, limits │
      │ schema dw (warehouse)  │   └─────────────────────┘
      └──────────┬────────────┘
      ┌──────────▼────────────┐
      │ Object storage (S3/R2)│  private bucket: ID documents (signed URLs only)
      │                       │  public bucket via CDN: product images, logos, ads
      └───────────────────────┘
 External: Safaricom Daraja · Google Maps Platform · Africa's Talking · SMTP/SES · Firebase FCM
```

## 2. Hosting options

Any of these works. Choose based on budget and team skills:

| Option | API (jobs included) | Postgres + PostGIS | Redis | Storage |
|---|---|---|---|---|
| **A. Simple PaaS** (recommended to start) | Render / Railway / Fly.io | Their managed Postgres (PostGIS enabled) or Neon/Supabase | Upstash / provider Redis | Cloudflare R2 |
| **B. AWS** (scale) | ECS Fargate | RDS PostgreSQL 18 (PostGIS supported) | ElastiCache | S3 + CloudFront |
| **C. VPS** (lowest cost, most ops work) | Docker Compose on a VPS | Self-managed (you own backups) | Self-managed | R2/S3 |

**Data residency.** Kenya's Data Protection Act allows cross-border transfer with appropriate safeguards. Confirm the chosen region (e.g. AWS `af-south-1` Cape Town, or EU) with legal counsel during ODPC registration.

## 3. Environments

| | Development | Testing | Production |
|---|---|---|---|
| Database | `africart_dev` (local) | `africart_test` (local/CI, wiped per run) | managed `africart` |
| M-Pesa | Daraja **sandbox** | mocked provider | Daraja **production** |
| SMS / email | Africa's Talking sandbox / Mailpit | mocked | live |
| Storage | `backend/uploads/` (local driver) | temp dir | S3/R2 |
| Secrets | `backend/.env` (git-ignored) | `backend/.env.test` | platform secret manager |
| Mobile build | `--dart-define=API_BASE_URL=http://10.0.2.2:4000` | same | `https://api.<domain>` with release signing |

Production credentials are never used on a developer machine, and development credentials are never deployed.

## 4. Release pipeline (built in Phase 18; procedure in docs/phases/PHASE-18.md)

1. Every push (`.github/workflows/ci.yml`): lint, all tests on the embedded database and on PostgreSQL 18 + PostGIS, dashboard tests and build, then the whole production stack started in Docker and smoke-tested (`backend/scripts/smoke.js`). `flutter analyze` + `flutter test` are added when the apps exist.
2. CI green on `main` (`.github/workflows/release.yml`): the API and web images are published to GitHub Container Registry, tagged with the commit.
3. On the server: back up, set the new image tag, `docker compose up -d`. Migrations (forward-only) and reference data run first, automatically. Then run `npm run smoke` against the live domains.
4. Mobile: Fastlane / Codemagic builds, then Play Console internal track and TestFlight, then staged rollout.

## 5. Operations checklist

- Automated DB backups with PITR, plus a monthly **restore drill**.
- Uptime checks on `/api/v1/health/ready` (both domains). Alerts on 5xx rate and p95 latency.
- Logs are JSON on stdout (`docker compose logs`). Ship them to a log service with 30–90 day retention when traffic grows. Error tracking (e.g. Sentry) is optional, and needs a decision on what personal data it may receive.
- Secrets rotated on staff changes. Daraja passkeys, JWT secrets and the DB password are rotatable without downtime (dual-key window).
- The `settings` defaults and the Super Admin account are created by the seed/CLI, never hand-edited in production.

## 6. Behind Cloudflare

When Cloudflare proxies the domains (recommended for DDoS protection and the WAF):
- In `deploy/Caddyfile`, add `trusted_proxies static <Cloudflare IP ranges>` inside the existing `servers { … }` block of the global options (next to the timeouts).
- Set `TRUST_PROXY=2` in `deploy/.env`.

Without both changes, every customer would appear to come from Cloudflare's addresses. Rate limits and the Security Center's automatic blocks would then hit everyone at once.

## 7. Network shield (large DDoS)

AfriCart has two layers of protection against floods:

| Layer | Stops | Where |
|---|---|---|
| **Network shield** (Cloudflare or similar, in front) | Volumetric floods that would fill the server's internet connection before reaching AfriCart; most bots; known bad networks | Outside AfriCart: configured in Cloudflare |
| **Attack shield** (in the API) | Everything that still reaches the API: floods from single addresses (burst limit), overload (busy answers instead of timeouts), scanners, hacking tools, injection, password guessing; automatic levels Normal / Elevated / Under attack | Security Center → *Live traffic & shield* and *Protections* |
| **Proxy limits** (Caddy) | Slow-connection attacks: headers within 10 s, a body within 60 s, headers at most 16 KB, bodies at most 30 MB | `deploy/Caddyfile` |

No application can absorb a large network flood by itself, so production should run behind the network shield:

1. Put the domains on Cloudflare (proxied, orange cloud) and follow section 6 so real client addresses reach the API.
2. Turn on the Cloudflare WAF managed rules and *Bot Fight Mode*.
3. Add a Cloudflare rate-limiting rule for `/api/v1/auth/*` (for example 20 requests a minute per address). It stops password floods before they reach the API.
4. Optionally, only accept web traffic from Cloudflare's address ranges at the server's firewall, so attackers cannot go around the shield to the server's own address.

**During an attack:**
- In Cloudflare, switch on *Under Attack mode*.
- In the Security Center, watch *Live traffic & shield*. The attack shield rises by itself; a Super Admin can also fix it at *Under attack*.
- Block the busiest offending addresses (or their /24 range) from the busiest-addresses table.
- If needed, pause new sign-ups: Protections → Attack shield → "Pause new registrations while Under attack".

**Afterwards:**
- Return both shields to automatic or normal.
- Note what happened on the *Attack shield raised* event in the incident log.

