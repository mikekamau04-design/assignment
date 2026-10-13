# PHASE 18 — Production deployment

| | |
|---|---|
| **Current phase** | 18 of 18 |
| **Goal** | Section 47: the backend, database, storage and dashboard deploy to reliable cloud infrastructure. Section 46: development, testing and production kept apart, with production credentials never mixed with development ones. |
| **What was built** | Production code paths that did not exist yet: S3/R2 storage, the database's TLS certificate, and a background-jobs switch. Two container images, a complete one-server stack (`deploy/`), nightly backups and restore, a smoke test, a secrets generator, CI that starts the production stack and tests it, and image publishing. |
| **Database changes** | None. |
| **New configuration** | `S3_*` (storage), `DB_SSL_CA`, `JOBS_ENABLED`. Server settings are in `deploy/.env.example`. |
| **Business rules** | Unchanged. |
| **Not included** | The Flutter apps (Flutter is not installed yet). Their store release is described at the end, for when they exist. |

## What runs in production

```text
 Phones (apps) ──HTTPS──► api.africart.co.ke ─┐
 Admins (browser) ─HTTPS─► admin.africart.co.ke├─► web (Caddy: HTTPS certificates, security headers,
                                               │        dashboard files, /api + /socket.io forwarding)
                                               ▼
                                   api × 2 (Node 24, jobs included) ──► Redis (live events, rate limits)
                                               │ TLS, certificate checked
                                               ▼
                                   db: PostgreSQL 18 + PostGIS (+ schema dw) ◄── backup (nightly dumps)
                                               │
          Cloudflare R2: africart-media (public, media.africart.co.ke) · africart-private (ID documents)
          Outside: Safaricom Daraja · Africa's Talking · SMTP · Firebase
```

Everything is in `deploy/docker-compose.yml`:
- `migrate` runs before the API on every start. It applies new migrations (forward-only) and the reference data, which never overwrites settings the Super Admin changed.
- The dashboard is served on the admin domain together with the API it calls, so its sign-in cookie never crosses sites.

## Code changes

| Change | Why |
|---|---|
| **S3-compatible storage** (`STORAGE_DRIVER=s3`) | Production refused local disk storage (correctly), but the S3 driver did not exist yet. Production could not have started. Public and private files go to **two separate buckets**, so ID documents can never be exposed by a bucket setting. Files are never overwritten. Public files are cached for a year. |
| **`DB_SSL_CA`** | The API always verifies the database's certificate. Managed databases sign it with their own CA, so without this setting the API could not connect to them. It applies to the API, warehouse, migrations and seeds alike. |
| **`JOBS_ENABLED`** | Jobs are safe on every instance: payouts and refunds claim each row with `FOR UPDATE SKIP LOCKED`, so nothing is paid twice. This switch lets you keep them to chosen instances when you scale. |
| **Startup checks** | Production refuses to start when storage keys are missing, when both buckets are the same, when the media URL is not https, or when the CA file is missing. |
| **Docker images** | `deploy/api.Dockerfile`: production packages only, unprivileged user, built-in health check. `deploy/web.Dockerfile`: the built dashboard plus Caddy. |
| **`npm run smoke`** | Checks a deployment from outside (read-only): health, database, seeded data, headers, CORS, no docs or dev helpers, dashboard, deep links. |
| **`npm run secrets:generate`** | Fresh random values for the secrets AfriCart creates itself. |

## Go-live, step by step

### 1. Accounts and decisions (owner)
| Item | Notes |
|---|---|
| Domain | e.g. `africart.co.ke` (a KENIC registrar). Create `api.`, `admin.` and `media.` |
| Server | Ubuntu 24.04 LTS, 4 GB RAM, 2 vCPU, 80 GB SSD to start. **Choose the region with your lawyer** (data residency, below) |
| Cloudflare R2 | Two buckets: `africart-media` (public, custom domain `media.africart.co.ke`) and `africart-private` (**no public access**). One API token limited to those two buckets |
| Safaricom Daraja | Complete **Go Live** for the paybill/till. You receive the production consumer key, secret and passkey. B2C needs its own initiator and security credential |
| Africa's Talking | A live account, credit, and a registered **sender ID** (takes days) |
| Email | An SMTP service (SES, Brevo, Postmark), with SPF, DKIM and DMARC set for the domain |
| Firebase | A project. Download the service-account key (keep it out of git) |
| **Data protection** | Register with the **ODPC** as data controller and processor (Kenya Data Protection Act, 2019). Publish the privacy policy and terms the apps link to |

### 2. Prepare the server (once)
```bash
# as root on the new server
adduser africart && usermod -aG sudo africart     # then log in as africart with an SSH key
sudo sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/' /etc/ssh/sshd_config && sudo systemctl restart ssh
sudo apt update && sudo apt -y upgrade && sudo apt -y install unattended-upgrades git
sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw allow 443/udp && sudo ufw enable
curl -fsSL https://get.docker.com | sh && sudo usermod -aG docker africart   # log out and in again
```

### 3. DNS
Point `api.africart.co.ke` and `admin.africart.co.ke` (A records) at the server. Point `media.africart.co.ke` at the R2 bucket (R2 → Settings → Custom domain). Caddy gets the HTTPS certificates by itself once DNS works.

### 4. Settings
```bash
git clone <your GitHub repository> africart && cd africart/deploy
cp .env.example .env && chmod 600 .env
mkdir -p secrets && nano secrets/firebase.json && chmod 600 secrets/firebase.json   # paste the key
```
Fill in every value in `.env`. For the values marked `[generate]`, run `node backend/scripts/generate-secrets.js` on any computer with Node.

> **Keep `DATA_ENCRYPTION_KEY` in your password manager too.** National ID numbers are encrypted with it; without it they cannot be read.

### 5. Start
```bash
docker compose up -d --build          # first time: builds and starts everything (several minutes)
docker compose ps                     # db, redis, api ×2, web, backup "running"; db-certs and migrate "exited (0)"
docker compose run --rm -it api node scripts/create-super-admin.js
```
To use the images CI published instead of building on the server, set `API_IMAGE=ghcr.io/<owner>/africart-api:<commit>` and `WEB_IMAGE=ghcr.io/<owner>/africart-web:<commit>` in `.env`. Then run `docker compose pull && docker compose up -d`.

### 6. Check
```bash
node ../backend/scripts/smoke.js --api https://api.africart.co.ke --admin https://admin.africart.co.ke
```
All checks must pass. Then sign in at `https://admin.africart.co.ke`.

### 7. Money test before opening (with real money)
1. In the Daraja portal, set the callback URLs that AfriCart builds itself: `https://api.africart.co.ke/api/v1/payments/mpesa/callback/<MPESA_CALLBACK_TOKEN>` and the matching `b2c-result/` and `b2c-timeout/` URLs.
2. Create a test shop and a cheap product, e.g. KES 10 (the Super Admin can approve it). Order it with your own phone and pay. The total also includes the delivery and service fees.
3. Check the Admin → Payments page: the payment shows as *Successful*, with an M-Pesa receipt that matches your SMS.
4. Cancel the order before the shop accepts it. The full refund, fees included, must arrive on the phone (B2C), and the ledger must stay balanced (Payments & finance).
5. Make a KES 10 withdrawal from the test vendor wallet to a registered phone.
6. Delete the test shop and product afterwards (soft delete keeps the records for the audit).

Also check:
- an SMS code arrives
- a verification email arrives and does not land in spam
- a push notification reaches a test phone.

### 8. Backups, kept off the server
`backup` writes `deploy/backups/africart-<time>.dump` every night (02:00 Nairobi time) and keeps 14 days. **Also copy them off the server**, e.g. to a third, private R2 bucket with [rclone](https://rclone.org), daily from cron:
```bash
rclone copy ~/africart/deploy/backups r2:africart-backups --max-age 48h
```
**Monthly restore drill** (a backup only counts if it restores):
```bash
docker compose run --rm --entrypoint /bin/sh backup /scripts/restore.sh /backups/<latest>.dump africart_restore
docker compose exec db dropdb -U africart_app africart_restore    # after checking the counts it prints
```
After a restore, check the tamper-evident audit log with Admin → Audit log → **Verify integrity**.

### 9. Monitoring
- An uptime monitor (e.g. UptimeRobot or Better Stack, free tiers) on `https://api.africart.co.ke/api/v1/health/ready` and `https://admin.africart.co.ke/`, alerting the owner by SMS or email.
- `docker compose logs -f api` for the live log. Logs are JSON; personal fields are redacted at the source.
- The Security Center (Phase 16) watches abuse. HIGH events alert security staff in the dashboard.

## Updating and rolling back
```bash
cd ~/africart && git pull                               # or change API_IMAGE/WEB_IMAGE to the new tag
docker compose exec backup sh -c 'pg_dump -Fc -f /backups/before-update.dump'   # backup first
docker compose up -d --build                            # migrate runs first; API instances are replaced
node backend/scripts/smoke.js --api https://api.africart.co.ke --admin https://admin.africart.co.ke
```
- **Roll back code:** go back to the previous commit or image tag and run `up -d` again.
- **Migrations only go forward.** If an update with a migration must be undone, restore `before-update.dump` (step 8). This is why the backup comes first.

## Growing later
| When | Do |
|---|---|
| More traffic | Raise `API_REPLICAS` (Redis already shares live events and limits) |
| Database is the bottleneck, or you want point-in-time recovery | Move to managed PostgreSQL 18 with PostGIS (e.g. DigitalOcean, AWS RDS). Set `DATABASE_URL`, `DB_SSL=true` and `DB_SSL_CA=<their CA file>`. Remove the `db`/`backup` services |
| DDoS protection or a WAF | Put Cloudflare in front (docs/04-deployment.md §6: the trusted-proxy change is required) |
| A platform instead of a server | The same images run on Render, Fly.io or AWS ECS. Set the same variables and run `node scripts/migrate.js && node scripts/seed.js` before each release |

## CI and releases
- `.github/workflows/ci.yml` gains **Production stack (Docker) + smoke test**. It builds both images, starts the whole `deploy/` stack in production mode with throwaway values (`deploy/ci.env`) and runs the smoke test. It also proves the API's database connection is encrypted and a backup was written.
- `.github/workflows/release.yml` publishes `ghcr.io/<owner>/africart-api` and `africart-web` (tagged with the commit and `latest`) after CI passes on `main`. No extra secrets are needed.

## The mobile apps (when Flutter is installed)
They are not built yet. When they are:
- Build with `--dart-define=API_BASE_URL=https://api.africart.co.ke`.
- Connect live updates with the WebSocket transport only. Several API instances then need no sticky sessions.
- Add `google-services.json` / `GoogleService-Info.plist` from Firebase. They are git-ignored.
- Android: create an upload key (outside git) and publish to Play Console → internal testing → staged rollout.
- iOS: needs a Mac (or Codemagic) and an Apple Developer account; publish via TestFlight.

## How this phase was checked
- **Automated:** 415 API tests and 22 dashboard tests pass. New tests cover the S3 driver against a fake S3 server (two buckets, signed requests, no overwrite, unsafe keys refused) and the new startup checks.
- **Image contents:** the API image's layout (production packages only, no development packages) was rebuilt locally and started in production mode. Health, the error envelope, security headers and CORS worked. The docs and dev routes answered 404, and readiness correctly reported the missing database.
- **Web server:** Caddy 2.11 validated `deploy/Caddyfile`. A local copy (only the dashboard folder path and API address changed) passed all 10 smoke checks. In Edge, signing in, the live connection and deep links worked under the strict Content-Security-Policy, with no errors.
- **Not run here:** Docker is not installed on this computer, so the images and the compose stack have not been built here. The CI job does exactly that on GitHub after the first push.
