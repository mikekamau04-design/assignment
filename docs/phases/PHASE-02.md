# PHASE 2 — PostgreSQL Database and Migrations

| | |
|---|---|
| **Current phase** | 2 of 18 |
| **Goal** | The complete transactional schema, a safe migration runner, idempotent seed data for Kenya, and database-level enforcement of the core business rules. |
| **Database changes** | 11 migrations (all tables in `docs/02-database-design.md`) and 7 seed files. |
| **API changes** | None. `/health/ready` now reports the PostGIS version. |
| **Flutter changes** | None. |

## Files

```text
database/migrations/0001_extensions_and_functions.sql   extensions, uuidv7 fallback, domains, helper triggers
                   0002_identity_and_access.sql         users, roles, permissions, sessions, codes, consents
                   0003_kenya_geography.sql             counties, sub_counties
                   0004_settings_audit_suspensions.sql  settings (+history), hash-chained audit log, suspensions
                   0005_categories.sql
                   0006_customers_vendors_riders.sql    addresses, vendors, shops, themes, riders, live location
                   0007_products_and_cart.sql
                   0008_orders_and_delivery.sql         multi-vendor orders, deliveries, stops, assignments
                   0009_payments_and_ledger.sql         payments, refunds, wallets, double-entry ledger
                   0010_ratings_ads_notifications.sql
                   0011_security_center.sql
database/seeds/001..007                                 roles, 47 counties, 290 sub-counties, categories,
                                                        settings, status workflow, theme presets, wallets
backend/src/db/migrator.js, seeder.js                   runner (checksums, advisory lock, per-file transactions)
backend/scripts/migrate.js, seed.js, db-reset.js, dev-db.js, lib/pglite-server.js
backend/tests/database.schema.test.js, global-setup.js, helpers/fixtures.js
```

## Business rules enforced by the database itself

| Rule | How |
|---|---|
| Kenya-only phone numbers | `phone_ke` domain (`+2547…` / `+2541…`) |
| Unique shop names (any letter case) | `citext UNIQUE` |
| 50 km radius | PostGIS `ST_DWithin` on GiST-indexed `geography` points; radius read from `settings` |
| One active rider per delivery | Partial unique index on `rider_assignments` |
| Riders online only when verified | `CHECK (availability = 'OFFLINE' OR account_status = 'ACTIVE')` |
| Historical commissions never change | Rates copied onto `order_vendors` / `deliveries` / `commissions` (append-only) |
| Every setting change is versioned | Trigger writes `settings_history` automatically |
| Money is exact | `BIGINT` cents; balanced double-entry journals checked at COMMIT; ledger rows immutable |
| Audit log is tamper-evident | Append-only + SHA-256 hash chain; `verify_audit_chain()` |
| Ads use safe links only | `https://` check; end date after start date |

## Running without installing PostgreSQL

```powershell
cd backend
npm run dev:db     # terminal 1: embedded PostgreSQL 18 + PostGIS on port 5433, migrates + seeds itself
npm run dev        # terminal 2: the API (backend/.env already points at port 5433)
```

With a real PostgreSQL install (setup guide Step 8):

```powershell
npm run db:migrate
npm run db:seed
npm run db:migrate:status
```

## Tests and results

`npm test` builds a fresh in-memory PostgreSQL 18.3 + PostGIS 3.6 database, runs every migration and seed, and checks the rules above (26 database tests). To run the suite against a real server instead, set `TEST_DATABASE_URL` in `backend/.env.test` to a database whose name ends in `_test`. That database is wiped on every run.
