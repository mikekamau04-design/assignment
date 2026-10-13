# PHASE 17 — Testing (and API documentation)

| | |
|---|---|
| **Current phase** | 17 of 18 |
| **Goal** | Section 44: tests for everything important, with proof that each required area is covered. Section 42: API documentation (Swagger/OpenAPI) covering endpoint, method, authentication, parameters, request body, response and error responses. |
| **Result** | API: **407 tests** in 22 files, 95% of lines and 76% of branches covered. Every one of the **233 endpoints** has at least one passing call. Dashboard: **22 tests** (new). CI runs everything on every push. |
| **Database changes** | None. |
| **New configuration** | None. |
| **Business rules** | Unchanged. Two bugs were found and fixed (see below). |

## How to run

```powershell
cd backend
npm test                 # all API tests (embedded database; see note)
npm run test:coverage    # the same, plus the coverage report; fails if coverage drops
npm run docs:openapi     # rebuild docs/openapi.json after changing a route
npm run docs:examples    # run every test while recording real responses, then rebuild the docs

cd ..\admin\admin_dashboard
npm test                 # dashboard tests (Vitest)
```

> **Note:** `backend/.env.test` points the tests at your local PostgreSQL (`TEST_DATABASE_URL`). Until you re-run `database\setup\setup-local-postgres.ps1`, that password is refused. Run `$env:TEST_DATABASE_URL=''; npm test` to use the embedded database instead (that is how everything here was run).

API documentation: start the API (`npm run dev`) and open **http://localhost:4000/api/docs**. It is not served in production.

## Section 44 checklist

| Required | Where it is tested |
|---|---|
| Registration | `auth.test.js` customer registration (Kenyan phone formats, password hashing, duplicates in any letter case or phone format, sub-county must belong to county). `vendor.test.js` and `rider.test.js` registration (documents, ID uniqueness, outside-Kenya refusal) |
| Login | `auth.test.js` sign-in (email or phone, same answer for wrong password and unknown account, lockout after 5 failures, suspended accounts, app separation) and sessions (token tampering and expiry, refresh rotation and reuse detection). `admin.test.js` dashboard cookie sessions |
| Email verification | `auth.test.js` email and phone verification (one use only, attempt limits, resend throttling). `endpoints.test.js` resending a code |
| Role permissions | `auth.test.js` RBAC. `superAdmin.test.js` custom roles (no one grants what they do not hold). **`openapi.test.js`: every `/admin` and `/super-admin` endpoint requires an admin session and a permission; every protected endpoint refuses an anonymous call; the list of public endpoints is fixed.** Dashboard: `App.test.tsx` |
| Vendor uniqueness | `vendor.test.js` (shop names regardless of case and spacing, one registration per National ID). `rider.test.js` (a National ID cannot be both vendor and rider). `database.schema.test.js` (enforced by the database too) |
| 50 km radius | `customer.test.js` (shops within and beyond 50 km, the radius is a setting). `catalog.test.js` product search. `cart.test.js` and `checkout.test.js` (out-of-range shops refused). `database.schema.test.js` (PostGIS) |
| Product creation | `catalog.test.js` (approval, validation, stock states, photos, moderation, soft delete) |
| Cart | `cart.test.js` (multi-shop grouping, stock, shop limit, live re-checks of prices, stock, opening and range) |
| Multi-vendor orders | `checkout.test.js` (one order with a part per shop, idempotent checkout, frozen rates, a shop declining) |
| Rider assignment | `delivery.test.js` (nearest rider, declined or expired offers move on, admin reassignment, manual assignment) |
| Order status | `checkout.test.js` lifecycle. `delivery.test.js` end to end. `realtime.test.js` live status. `endpoints.test.js` failed delivery |
| Payments | `payments.test.js` (verified server-side only, forged callbacks, amount mismatch, reconciliation, refunds, withdrawals). **`providers.test.js`: the real M-Pesa client against a fake Daraja (STK Push password and timestamp, query results, callbacks, B2C, whole shillings only)** |
| Commission calculations | `payments.test.js` settlement (escrow split with frozen rates). `checkout.test.js` (rates frozen at checkout, category overrides). `superAdmin.test.js` (commission changes audited) |
| Advertisements | `advertisements.test.js` (county targeting, dates, slots, statistics, access) |
| Account suspension | `admin.test.js` (customer and whole account). `vendor.test.js` and `rider.test.js` suspension. `auth.test.js` (takes effect immediately). `payments.test.js` (suspended vendors may still withdraw) |
| Admin audit logs | `admin.test.js` (filters, tamper detection, audited CSV export). `database.schema.test.js` (hash chain, cannot be edited). Most admin action tests check their audit record |

## What was added this phase

### API documentation (Section 42)
- `docs/openapi.json` (OpenAPI 3.1) is **generated from the code**:
  - **Endpoints and methods:** the real Express routes, all 233.
  - **Authentication:** the sign-in, app and permission checks each route uses. Each operation also lists them in words.
  - **Parameters and bodies:** the same Zod schemas that validate requests.
  - **Responses:** real examples recorded while the tests run (`docs/api-examples.json`). Tokens, codes, PINs and ID numbers are redacted.
  - **Errors:** every error code the route's checks can return, plus every code the tests actually received, with messages from the error catalogue.
- **Swagger UI** at `/api/docs` in development and test only, with "Try it out" against the local API.
- `tests/openapi.test.js` fails if the document is out of date, invalid, or missing any of the required parts. It also fails if an endpoint has no passing test.

### More tests
- **`providers.test.js`** (36 tests): the real outside services, with a fake network:
  - M-Pesa: STK Push, query, callbacks, B2C payouts, outages and bad keys.
  - Firebase push: a correctly signed service-account JWT; uninstalled apps are reported.
  - Africa's Talking SMS: sandbox vs live; failures never print the full number.
  - SMTP email.
  - Production configuration: 15 unsafe settings that must stop the server from starting.
- **`endpoints.test.js`** (14 tests): the success path of the 32 endpoints that no test had ever called successfully. Recording the whole suite revealed them.
- **Dashboard (Vitest + Testing Library)**, 22 tests:
  - The API client: one shared token refresh for simultaneous requests, signing out when the session ends but not on a server hiccup, no tokens in browser storage.
  - Formatting: money in cents, Nairobi time.
  - Badges (never colour alone) and audited-action dialogs (a reason is required).
  - Sign-in and permission-based navigation.
  - The Security Center: triage needs a note; only `security.block_ip_permanent` holders see "Permanent".
- **CI** (`.github/workflows/ci.yml`), with no secrets needed:
  - **API:** lint, formatting, API docs up to date, tests with coverage limits, and a dependency audit.
  - **API on PostgreSQL 18 + PostGIS:** the same tests against a real database server.
  - **Dashboard:** type check, tests, build, and a dependency audit.

## Bugs found and fixed

| Bug | Effect | Fix |
|---|---|---|
| Admin user search matched phone numbers using the digits inside **any** search text | Searching for `jane2024@gmail.com` also listed everyone whose phone contains 2024. Found because a test failed occasionally when random test data collided | Phone numbers are matched only when the search text looks like one. Regression test added |
| The M-Pesa client rounded fractional amounts silently (`Math.round` for payments, `Math.floor` for payouts) | Unreachable today: prices, fees, withdrawals and refunds are already whole shillings. But a future caller could have charged or paid a different amount than recorded | The client now refuses any amount that is not whole shillings, before contacting Safaricom |

## Coverage

| | Before | After |
|---|---|---|
| Lines | 90.8% | **95.0%** |
| Branches | 69.9% | **76.1%** |
| Functions | 90.4% | **95.8%** |
| M-Pesa client (lines) | 26% | 100% |
| Firebase push (lines) | 31% | 100% |
| Configuration checks (lines) | 53% | 100% |

`npm run test:coverage` fails below 93% of lines or 74% of branches. The least-covered code is now the logger and migration error paths, and the Redis adapter for running several API servers. Phase 18 checks that in staging.

## Not covered by automated tests (checked by hand instead)

- **Real money and real messages:** M-Pesa sandbox, Firebase, Africa's Talking and SMTP are only faked here. Phase 18 includes a sandbox checklist before going live.
- **The Flutter apps:** not built yet (Flutter is not installed). They will get `flutter_test` tests when they are built.
- **Load and performance:** planned for Phase 18 on the staging server.
