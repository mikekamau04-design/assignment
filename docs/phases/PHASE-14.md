# PHASE 14 — Super Admin Dashboard & Data & Intelligence

| | |
|---|---|
| **Current phase** | 14 of 18 |
| **Goal** | The Super Admin's controls (Sections 26, 41, 57, 55.6): admin accounts, roles & permissions, platform/commission/financial settings, Kenya locations, vendor themes, system audit. Plus **Data & Intelligence** (Section 54): a separate data warehouse, an ETL, analytics, data mining and reports, with every figure labelled. |
| **Database changes** | No new application migration. A **new warehouse migration track**: `database/warehouse/migrations/0001_star_schema.sql` creates schema `dw` (a star schema: 9 dimensions, 11 fact tables, a data-class catalogue, ETL runs and watermarks). `npm run db:migrate`, `npm run dev:db` and the tests apply it automatically. |
| **New configuration** | `WAREHOUSE_DATABASE_URL` (optional, a separate warehouse database), `WAREHOUSE_POOL_MAX` (5), `WAREHOUSE_ETL_INTERVAL_MINUTES` (60). |
| **Dashboard** | A new **Super Admin** group in the menu: Data & Intelligence, Admin management, Roles & permissions, Commissions & fees, Kenya locations, Shop themes, System audit. Settings are now editable for those allowed. The sign-in page can set or reset a password. |
| **Owner decision applied** | Suspended vendors and riders **can still withdraw** what they have earned (Phase 10 rule changed; a test covers it). |

## Super Admin controls

| Area | What the Super Admin can do | Permission |
|---|---|---|
| **Admin management** | Invite an admin: they receive a 6-digit code by email and set their own password, so **nobody else ever knows it**. Assign roles; deactivate (signed out everywhere at once) or reactivate; resend the code | `admins.manage` |
| **Roles & permissions** | Create custom roles (e.g. `FINANCE_ADMIN` with only finance permissions). Edit any staff role's permissions, which apply on the holder's very next request. Delete unused roles. Powerful permissions are flagged | `roles.manage` |
| **Settings** | Change any business rule, with a **reason**. The value is validated against its type and limits (JSON rules against their exact shape). A new version is stored in the history **by a database trigger**, so it cannot be skipped, and the change is audited. Money is entered in KES and rates in %; the dashboard converts them | `settings.edit` (platform), `commissions.edit` (commission, fees, delivery fees), `themes.manage` (theme rules) |
| **Kenya locations** | Rename a county; **pause or resume service** in a county (new addresses, searches and checkouts there are refused); add, rename, hide or show sub-counties. The 47 counties are fixed by the Constitution and are never created or deleted | `locations.manage` |
| **Shop themes** | Change what vendors may customise (custom colours, background, minimum contrast, which can **never go below 3:1**). Create or edit presets, which must pass the contrast checks. Choose the platform default. **Disable** an inappropriate shop theme (the vendor sees the reason and cannot change it); enable or reset it | `themes.manage` |
| **System audit** | One click answers: who signed in, who failed to sign in, who changed permissions or admin accounts, commissions or fees, suspensions, advertisements, platform settings, security settings, IP blocks, who exported data, who viewed ID numbers or documents | `audit.view` |

**Safety rules**, each covered by a test:
- Nobody can grant a permission they do not hold themselves, which prevents privilege escalation through role editing.
- Only a Super Admin can make someone a Super Admin.
- There must always be at least one active Super Admin.
- Nobody can deactivate themselves or remove their own Super Admin role.
- The `SUPER_ADMIN` role always holds every permission.
- App roles (customer, vendor, rider) cannot be given dashboard permissions.

Custom roles can use the dashboard: any role other than CUSTOMER, VENDOR or RIDER is a staff role, and what it may do is decided only by its permissions.

## Data & Intelligence

### Architecture (Section 54.1)

```text
Application database ──ETL (every 60 min + on demand)──► Warehouse (schema dw: star schema)
                                                                 │
                                       Analytics API (/super-admin/analytics/…) ── dashboard, CSV exports
```

- **Separate from the live database.** Analytics read **only** `dw.*` tables, never the application tables. Set `WAREHOUSE_DATABASE_URL` to put the warehouse on its own PostgreSQL database or server; without it, it lives in schema `dw` of the application database (fine to launch with).
- **The ETL** reads only what changed since the last load, plus a 5-minute overlap so transactions still in flight are never missed.
  - If anything about an order changed (shops, payment, delivery, refunds), the whole order is reloaded.
  - Daily totals are rebuilt for every day that received new data.
  - Each load is **one transaction**, so analytics never see half a load. Loads are idempotent (safe to repeat), only one runs at a time (lock), and each run is recorded.
  - "Full reload" re-reads everything.
- **Privacy:**
  - No customer names, phones, emails, ID numbers, addresses or coordinates are copied.
  - A customer is a **keyed hash**: the same person always has the same key, but the key cannot be turned back into an identity without the server secret.
  - Riders appear as a first name and last initial.
  - Any breakdown that counts customers hides groups of 1 to 4 (shown as "1–4"), so nobody can be singled out.
  - The map shows county headquarters, never customer locations.
  - A test checks that no warehouse column can hold contact details or positions.

### What is analysed (Section 54.2)

| Tab | Contents |
|---|---|
| **Overview** | Paid orders, gross sales, average order, AfriCart revenue, active and new customers, completion rate, delivery time, each compared with the previous period; daily charts; a **7-day ESTIMATE** with its method stated |
| **Customers** | Registrations, order frequency, **retention by first-order month** (bought again 1/2/3 months later), county and sub-county distribution |
| **Vendors** | Performance (sales, commission, fulfilment, decline rate, accept and prepare times, rating), status counts, registrations, counties |
| **Riders** | Delivery times (assign, collect, deliver, 90th percentile), performance per rider, completed/failed per day, counties |
| **Orders** | Per day, week or month; status; county; category; vendor; average order value |
| **Products** | Most and least purchased, **views → orders conversion**, stock trend, top product per county |
| **Categories** | Sales, units, share, growth against the previous period |
| **Revenue** | Customer payments, AfriCart revenue (commission, delivery share, service fee), vendor and rider earnings, refunds, withdrawals, **payment success rate** and failure reasons |
| **Delivery** | **Demand heatmap** (weekday × hour), time by number of shops, counties |
| **Geography** | A map of Kenya with paid orders per county, county table, sub-counties |
| **Ads** | Views, taps, tap rate per ad, per day and per county |
| **Data mining** (54.3) | **Frequently bought together** (association rules: support, confidence, lift) for products and categories; peak shopping periods; repeat purchasing; weekly category trends; when the busiest vendors get orders |
| **Warehouse** | Where it lives, last load, schedule, recent runs, "Load new data now" and "Full reload" (`warehouse.manage`), and every table with its class and row count |

**Filters** apply across tabs: date range, county, sub-county, category, vendor, rider, product (search) and order status. Any dataset can be **exported as CSV**; the file includes its data class, and every export is audited (`reports.export`).

### Labels (Section 54.3)

Every dataset carries one of these labels:
- **Aggregated:** counts and sums of recorded events.
- **Calculated:** rates, averages, shares and data-mining scores.
- **Estimate:** a projection, shown with a dashed border and its method ("not a fact").

Data-mining results state that they show *what* happens together, not *why*, and describe no individual.

## API

| Method | Path | Permission |
|---|---|---|
| GET · POST | `/super-admin/admins` | `admins.manage` |
| PATCH | `/super-admin/admins/:id` `{fullName?, roles?, reason?}` | `admins.manage` |
| POST | `/super-admin/admins/:id/deactivate` · `/reactivate` `{reason}` · `/resend-invite` | `admins.manage` |
| GET | `/super-admin/roles` · `/super-admin/permissions` | `roles.manage` |
| POST · PATCH · DELETE | `/super-admin/roles` · `/super-admin/roles/:code` | `roles.manage` |
| PATCH | `/super-admin/settings/:key` `{value, reason}` | per setting (see above) |
| GET | `/super-admin/locations` | `locations.manage` |
| PATCH | `/super-admin/counties/:id` · POST `/super-admin/counties/:id/sub-counties` · PATCH `/super-admin/sub-counties/:id` | `locations.manage` |
| GET | `/super-admin/themes` | `themes.manage` |
| POST | `/super-admin/themes/shops/:shopId/{reset,disable,enable}` `{reason}` | `themes.manage` |
| POST · PATCH | `/super-admin/themes/presets` · `/presets/:id` | `themes.manage` |
| PUT | `/super-admin/themes/policy` | `themes.manage` |
| GET | `/super-admin/system-audit` · `/super-admin/system-audit/:question` | `audit.view` |
| GET | `/super-admin/analytics/:section?from&to&countyId&subCountyId&categoryId&shopId&riderId&productId&status&granularity` | `analytics.view` |
| GET | `/super-admin/analytics/:section/export?dataset=` | `analytics.view` + `reports.export` |
| GET | `/super-admin/analytics/options` · `/analytics/product-search?q=` | `analytics.view` |
| GET · POST | `/super-admin/warehouse` · `/super-admin/warehouse/run` `{full?}` | `analytics.view` / `warehouse.manage` |

## A bug found and fixed

**Pausing a county did not stop service there.** Until official county boundaries are imported, a location is matched to the *nearest county headquarters*, and that search only looked at active counties. So a point inside paused Nakuru was quietly assigned to a neighbouring county and still served. It now finds the nearest county among all counties and refuses if that county is paused. A test covers it.

## Tests

**Total: 320 passing.**

- `tests/superAdmin.test.js` (15 tests):
  - invitation and setting your own password; deactivation ends sessions
  - Super Admin protections; app roles refused
  - a custom role applying live; no privilege escalation; the Super Admin role is locked
  - commission change with history, reason and audit; type and limit validation; permission
  - pausing and resuming a county; sub-counties
  - disabling, enabling and resetting a shop theme; unreadable presets refused; theme rules (never below 3:1)
  - system audit answers
- `tests/warehouse.test.js` (12 tests):
  - the ETL copies the correct facts; pseudonymous customers and no personal columns
  - idempotent and incremental loads; concurrent loads never double-count
  - every section labelled; headline numbers match the application database; filters
  - association rules found; no customer keys in responses and small groups hidden
  - permission checks; audited CSV export; warehouse status and on-demand load
- `tests/payments.test.js`: suspended vendors can still withdraw.

The dashboard type-checks and builds. Every new page was opened in Microsoft Edge (light and dark) against a running API with a loaded warehouse.

## Try it

`backend/requests/super-admin.http`, or in the dashboard: sign in as your Super Admin → **Data & Intelligence** → **Warehouse** → "Load new data now".
