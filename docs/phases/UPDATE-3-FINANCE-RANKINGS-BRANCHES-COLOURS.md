# Update 3: financial management, rankings, branches, more shop colours

| | |
|---|---|
| **Asked for** | A Super Admin financial management module (commission settings, delivery pricing, transactions, corrections with approval, audit, analytics); rankings of the best vendors, riders and customers with PDF export, where branches such as Naivas Nairobi and Naivas Nakuru are separate; vendors can open branches; many more colours to choose from for shop themes. |
| **Decisions (2026-10-10)** | **Vendor commission:** 10% up to and including KSh 999, 8.7% above. The bracket is chosen **per shop part** (each shop's subtotal), and a category with its own rate keeps that rate. **Rider commission:** AfriCart keeps **20%** of the delivery fee and the rider gets 80% (no change for riders; the "20.5%" mentioned never existed in AfriCart). **Delivery fee:** **KSh 60 covers the first 3 km, then KSh 18 per km**, rounded to the **nearest KSh 10**; the KSh 50 per extra shop, the KSh 60 minimum and the KSh 1,500 maximum stay. **Branches:** one vendor account can run **several shops**. |
| **Tests** | All pass: API 482 (32 new), dashboard 34 (5 new), customer 20, seller 13 (2 new), rider 14, shared 14. Every API endpoint has a passing recorded example. Checked in Edge with two Super Admins (correction, password check, approval, PDF exports, rankings, branch approval) and in the seller app (branches, colour picker). |

## How the money worked before, and what changed

**Before this update:**
- Pricing came from nine flat settings (`commission.*`, `delivery.fee.*`, `fees.service_fee_*`).
- Checkout froze the values on the order (`settings_snapshot`, and each shop part's commission rate and amount, plus the delivery's rider share).
- On delivery, settlement moved the money out of escrow through the **append-only, double-entry ledger** (`transactions`). Each journal must balance (a database check at commit), and wallet balances are kept by a trigger.
- Refunds after delivery were paid from AfriCart revenue.

**Kept as it was:** all of the above. Nothing is recalculated, and corrections are added on top of the ledger.

**Changed:**
- **Pricing rules are versions** with an effective date (`pricing_rule_versions`).
  - Checkout uses the version in force at that moment and stores `orders.pricing_version`, plus the full rules in the snapshot.
  - `commissions.pricing_version` records which version produced each commission.
- **The nine old settings are retired:**
  - They are hidden from Settings, and edits to them are refused.
  - They are not deleted, because the history of past orders refers to them.
- **Migration 0025 installs two versions:**
  - **Version 1**: the old rules, copied from the settings.
  - **Version 2**: the agreed rules, in force from the migration.

## Financial management (Dashboard → Super Admin → Financial management)

Only **Super Admin** accounts can use it. The server checks both the role and the specific permission on every request:

| Permission | Allows |
|---|---|
| `finance.view` | Transactions, analytics, the corrections list, pricing |
| `commissions.edit` | Changing pricing rules |
| `finance.correct` | Requesting corrections and wallet adjustments |
| `finance.approve` | Approving or rejecting another admin's request |
| `finance.audit` | The audit history and its exports |

These permissions can never be granted to another role. The migration also removed any such grants.

Changes to money also need a **recent password check**: a dialog asks for the password again, valid for `finance.reauth_minutes` (default 10). Wrong passwords count towards the normal account lockout. Money endpoints are rate-limited.

**Not done: multi-factor authentication.** AfriCart has no MFA yet, so the password re-check is the step-up protection for now.

### Overview

Figures for a date range (default: the last 30 days), filterable by order status. The API also filters by vendor, rider and payment method.

- **Confirmed income:**
  - net AfriCart revenue
  - completed order value
  - vendor commissions
  - rider commission (AfriCart's share of delivery fees)
  - delivery revenue
- **Not yet income:**
  - pending revenue (an estimate)
  - refunds
  - owed to vendors and riders (outstanding settlements)
  - manual adjustments
  - failed payments and payouts
- **Reconciliation:**
  - payments stuck waiting for M-Pesa
  - delivered orders that were never settled
  - payments where M-Pesa and AfriCart disagree
  - failed refunds
  - the check that every wallet adds up to zero
- **Accounting rules**, shown on the page and in the PDF:
  - Confirmed income is what reached the AfriCart revenue account in the ledger in the period: commissions, the delivery share and service fees at settlement, plus revenue adjustments, minus refunds AfriCart paid after delivery.
  - Pending revenue is the expected share of orders that are paid but not yet delivered.
  - Unpaid, failed and cancelled orders are never counted as income.
- **Exports:** CSV and PDF.

### Transactions

- **One row per paid order**, showing:
  - the transaction ID (payment)
  - the order and customer
  - each shop with its town, and the rider
  - the date
  - the subtotal, discount, delivery fee and total
  - the vendor commission (rate and amount)
  - AfriCart's share of the delivery fee
  - what the vendor and rider are owed
  - AfriCart revenue (marked * if pending)
  - the M-Pesa receipt and status
  - the refund status
  - the last change, and who made it
- **Filters:**
  - date range, payment status and refund status
  - order number, and transaction ID or M-Pesa receipt
  - commission rate (10% or 8.7%)
  - amount range in KSh
  - corrected orders only
  - the API also filters by vendor and rider
- **Sorting** by date, order value, AfriCart revenue or commission, with pagination, and **CSV/PDF export**.
- **Not shown:** customer phone numbers, emails and payment credentials.
- **The detail view** shows:
  - each shop's original and current commission
  - payments and refunds
  - the pricing version and route distance
  - every ledger line (corrections labelled with their ADJ number)
  - the correction history

### Correct Transaction (and Adjust a wallet)

| What was wrong | What happens |
|---|---|
| Vendor commission / payable | A linked journal moves the difference between the vendor's wallet and AfriCart revenue. |
| Rider commission / payable | A linked journal moves the difference between the rider's wallet and AfriCart revenue. |
| Customer overcharged (e.g. delivery fee) | A **real M-Pesa refund** through the normal refund flow. It is marked paid only when M-Pesa confirms it. |
| Status / missing reference / M-Pesa discrepancy | **Asks M-Pesa.** A waiting payment is confirmed or failed from M-Pesa's answer. Any other mismatch is recorded for follow-up; nothing is overwritten by hand. |
| Missed settlement | Runs the normal settlement, with the rates frozen on the order. |
| Duplicate internal ledger entry | A reversal journal; each line points to the line it undoes. Real payments, refunds and payouts cannot be reversed this way. |
| Wallet adjustment (credit or debit a vendor or rider) | A journal between the wallet and AfriCart revenue. It is refused for a **settled** order, which must use Correct Transaction instead. |

**The workflow:**
1. Choose the type of correction and enter the corrected amount.
2. **Preview** the original, proposed and difference, and every affected balance before and after.
3. Choose a category, give a reason (10+ characters), and optionally add a reference and an evidence file (PDF or photo, stored privately).
4. Tick the confirmation and submit.

The request then shows as **Pending approval → Completed / Rejected / Failed / Cancelled**, with its ADJ number.

**A second Super Admin must approve** a request when:
- the amount is **KSh 5,000 or more** (setting `finance.approval_threshold_cents`), or
- a wallet would go **below zero**, or
- a withdrawal is waiting and the wallet would no longer cover it, or
- it reverses ledger entries (always).

**Integrity rules, enforced in the code and the database:**
- **The original is never overwritten.** A correction is a new, balanced journal linked to the request (`transactions.adjustment_id`). The ledger stays append-only.
- **Requests can only be finished, not rewritten.** A trigger allows only the decision and the outcome to be recorded, once. Requests are never deleted.
- **Nobody approves their own request**, enforced by a database check.
- **Only one open request per item.** A unique index stops conflicting approvals.
- **Applying re-reads the values under row locks.** If anything changed since the request, it fails with `STALE_ADJUSTMENT` and is recorded as failed.
- **A request is never applied twice.** Each one needs an `Idempotency-Key`; retrying returns the first request, and the same key with a different body is refused.
- **The ledger is checked after every correction:** each touched wallet must equal the sum of its entries, and all wallets must sum to zero. Otherwise everything rolls back.
- **A failure changes nothing** except recording the request as failed.

### Commission & fees (pricing rules)

- **The rules in force, in plain words**, for example: "10% from KSh 0 up to and including KSh 999; 8.7% above KSh 999".
- **The version list:**
  - each version's status, effective date, reason, reference and author
  - how many orders each version priced
  - **Restore** an older version (it becomes a new version)
  - **Cancel** one that has not started
- **Edit Commission:**
  - Edit the **brackets** (add or remove, up to 6), the **category-rate** switch, and AfriCart's share of the delivery fee.
  - Edit the **delivery** base fee, the km it covers, the per-km rate, the extra-shop charge (on/off), the minimum and maximum (on/off), and the rounding (nearest or up; KSh 1, 5, 10 or 50).
  - Edit the **service fee** (on/off).
  - Set the **effective date and time** (never in the past), and a reason and reference.
  - **Preview impact** recomputes the paid orders of the last 30 days, compares actual with new, and shows worked examples.
- **Validation:** no negative or over-limit rates, limits must rise, only the last bracket is open, the minimum must not exceed the maximum, and amounts must be whole shillings.
- **Every change is audited** with an exact list of the fields changed.
- **Known approximation:** the preview uses each product's *current* category for category rates, because order lines don't store a category.

### Audit history

- Every financial action is listed:
  - pricing scheduled, restored or cancelled
  - corrections requested, approved, rejected, completed, failed or cancelled
  - refunds and withdrawals
  - exports
- Each record shows who did it, what changed (before and after), the reason, the IP address and the request ID.
- Filters cover dates, action and text search. CSV and PDF exports are themselves audited.
- The audit log is append-only and hash-chained, and can't be edited from the dashboard.

## Top performers (Dashboard → Super Admin → Top performers)

- **Shops:** highest sales, best selling (units), top earning vendors, most commission for AfriCart, most orders, and best rated.
  - **Each branch is a separate row**, with its town and its brand's branch count.
- **Riders:** most deliveries, top earning, longest distance, best rated.
- **Customers:** top spenders, most orders, most ratings given.
  - **Customers are not rated in AfriCart**, so there is no "5-star customer" ranking.
  - Customers are shown by name and county only.
- **What counts:** delivered orders only. Rating rankings need at least 3 ratings in the period.
- **Filters:** dates and county. **Exports:** PDF and CSV (needs `reports.export`; audited).

## Branches (one vendor, several shops)

- **Seller app → Account → Branches → Add a branch:**
  - name, what it sells, address, and a location pin
  - the branch goes to AfriCart for approval
  - up to 3 can wait at once, and names stay unique
- **Admins** approve or reject a branch on the vendor's page (a rejection needs a reason).
  - Until approved, the branch is invisible to customers, can't be opened, and can't take orders. The availability function and the customer queries both check this.
  - Approval locks its location.
- **Each branch has its own** location, products, hours, orders, ratings, colours and rankings. **The account and the wallet are shared.**
- **Switching branch** uses the app bar menu or the Branches screen. The choice is remembered on the phone and sent as `X-Shop-Id`.
  - The server checks the branch belongs to the vendor.
  - Without the header, the first shop is used, so older app versions keep working.
  - A new-order notification carries its `shopId`, and tapping it switches to that branch.
- **Admin vendor list:** one row per vendor, with its branch count and pending branches. Search and county filters match any branch.

## Shop colours

- **The colour picker** has **200 colours** to scroll through:
  - 19 colour families from light to dark, plus "Kenya & AfriCart" (the flag and brand colours)
  - each family is a sideways row, with a tooltip showing its hex code
  - the exact `#RRGGBB` field stays
- **Presets** are a sideways row of colour cards. There are **15**: 10 new ones (Lake Victoria Teal, Jacaranda, Tea Leaf, Coffee Bean, Coral Coast, Midnight Navy, Flamingo Pink, Desert Sand, Kikoi Stripe and Mt Kenya Sky), all passing the readability checks.

## API (OpenAPI regenerated, 274 operations)

**Pricing rules** (`/super-admin/finance`):
- `GET /pricing`
- `POST /pricing/preview`
- `POST /pricing`
- `POST /pricing/:version/restore`
- `POST /pricing/:version/cancel`

**Transactions and analytics** (`/super-admin/finance`):
- `GET /transactions`
- `GET /transactions/export?format=csv|pdf`
- `GET /transactions/:orderId`
- `GET /summary`
- `GET /summary/export`

**Corrections** (`/super-admin/finance`):
- `GET /adjustments`
- `POST /adjustments/preview`
- `POST /adjustments` (needs an `Idempotency-Key`)
- `GET /adjustments/:id`
- `POST /adjustments/:id/approve`, `/reject` and `/cancel`
- `GET /adjustments/:id/evidence`
- `POST /evidence`

**Audit** (`/super-admin/finance`):
- `GET /audit`
- `GET /audit/export`

**Elsewhere:**
- `POST /auth/reauthenticate` (`{ password }`)
- `GET /super-admin/rankings` and `GET /super-admin/rankings/export`
- `GET /vendors/me/branches` and `POST /vendors/me/branches`
- `POST /admin/shops/:shopId/branch-decision`
- the seller endpoints accept an `X-Shop-Id` header

**New error codes:**

| Code | Status |
|---|---|
| `REAUTH_REQUIRED` | 403 |
| `STALE_ADJUSTMENT` | 409 |
| `APPROVAL_REQUIRED` | 409 |
| `EXPORT_TOO_LARGE` | 422 |

## Database migrations

**`0025_financial_management.sql`:**
- `pricing_rule_versions`, with a guard that only allows cancelling a future version
- versions 1 and 2
- `orders.pricing_version` and `commissions.pricing_version`
- retires the old settings
- `financial_adjustments`, with a guard, a one-open-request index and a sequence
- `transactions.adjustment_id`
- `user_sessions.reauthenticated_at`
- the finance permissions

**`0026_shop_branches.sql`:**
- removes "one shop per vendor"
- adds the branch approval columns and a check that only approved branches can be open
- updates `shop_is_accepting_orders`

**Seeds:**
- the finance permissions
- the retired settings, plus `finance.approval_threshold_cents` and `finance.reauth_minutes`
- 10 more theme presets

**No new environment variables.**

## Run and test in VS Code

```bash
# Backend (Git Bash). The dev database runs in its own terminal.
cd backend && npm run dev:db
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5433/postgres DB_POOL_MAX=1 npm run db:migrate
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5433/postgres DB_POOL_MAX=1 npm run db:seed
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5433/postgres DB_POOL_MAX=1 npm run dev     # API on :4000
TEST_DATABASE_URL='' npm test                       # all API tests (finance.test.js, branches.test.js, rankings.test.js)

# Dashboard
cd admin/admin_dashboard && npm run dev             # http://localhost:5173
npx vitest run                                       # dashboard tests

# Seller app
cd mobile/vendor_app && flutter test && flutter run
```

To try approvals, sign in with two Super Admin accounts. In development these are `dev.super.admin@africart.test` and `dev.super.admin2@africart.test`, both with the password `DevSuper2026pass`.

## Changed files

- **Backend:**
  - Finance services: `src/services/finance/{pricingRules,adjustments,transactions,exports}.service.js`
  - Branches: `src/services/vendor.service.js`, `vendorAdmin.service.js`, `src/models/vendor.model.js`, and customer visibility in `discovery`, `catalog`, `cart`, `advertisement` and `rating`
  - Routes: `src/routes/finance.routes.js`; the routes for super admin, vendor, admin and auth
  - Rankings: `src/services/superAdmin/rankings.service.js`
  - Middleware: `src/middleware/branch.js`, and `requireRecentAuth` in `authorize.js`
  - `src/utils/pdf.js` (a PDF writer with no dependencies)
  - Supporting changes:
    - pricing, checkout and settlement
    - the ledger (adjustment and reversal links)
    - `financeAdmin` (refunds run inside a correction)
    - `auth` (re-authentication)
    - settings (retired keys)
    - roles (Super-Admin-only permissions)
    - system audit
    - error codes
  - Tests: `tests/finance.test.js`, `tests/branches.test.js`, `tests/rankings.test.js`, `tests/helpers/pricing.js`, and updates to the checkout, payments and superAdmin tests
- **Dashboard:**
  - `src/pages/superadmin/finance/*` (page, tabs and test)
  - `src/pages/superadmin/RankingsPage.tsx`
  - `src/components/ReauthHost.tsx`
  - `src/api/client.ts` (password re-check, `postOnce`)
  - `src/components/Modal.tsx` (unique title ids, so stacked dialogs keep their names)
  - the branches on `VendorsPage.tsx`, the menu and routes, and the `ksh` / `pct` formatters
- **Apps:**
  - Core `ApiClient.defaultHeaders`
  - Seller app:
    - `features/account/branches_screen.dart` (Branches, Add a branch, the switcher)
    - `data/vendor.dart` (`currentBranchProvider`)
    - `features/account/palette.dart`, and the colour dialog and preset cards in `theme_screen.dart`
    - the router (branch-aware notifications)
