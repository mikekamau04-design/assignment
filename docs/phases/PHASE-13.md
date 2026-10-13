# PHASE 13 — Admin Dashboard (web app + API)

| | |
|---|---|
| **Current phase** | 13 of 18 |
| **Goal** | A professional, responsive web dashboard for AfriCart staff (Section 40), with the rest of the admin API it needs: the dashboard home, user management and suspensions, the audit-log viewer, reports, and a read-only view of settings. Every page and action follows the admin's permissions, and every change is audited. |
| **Database changes** | None. |
| **API changes** | A browser session for the dashboard (httpOnly cookie) plus new `/admin` endpoints; see below. |
| **Web app** | `admin/admin_dashboard`: React 19 + TypeScript + Vite, React Router, TanStack Query, Recharts. |
| **Flutter changes** | None. |

## What's in the dashboard

| Section | What an admin can do | Permission |
|---|---|---|
| **Dashboard** | Today's paid orders, sales, AfriCart income, deliveries, open shops, online riders. A **Needs attention** list (vendors/riders/products to approve, shop moves, deliveries without a rider, withdrawals, failed refunds, flagged reviews, security alerts), each linking to the right filtered page. 14-day charts (orders, sales), orders by status, top counties, top shops | `dashboard.view` |
| **Users** | Search by name, email or phone; filter by role and status. Account detail: verification, sessions, orders and spend, suspension history. Correct a **name** (email and phone belong to the user). **Suspend** shopping only, or the **whole account** (signed out everywhere). Reactivate. **Sign out everywhere** (lost phone) | `users.view` / `users.edit` / `users.suspend` |
| **Vendors** | Search and filter. Review an application: shop, owner, **National ID** (each view is audited), documents opened in a new tab (audited). Approve, reject, suspend (with an optional end date), reactivate. **Shop moves**: approve or reject relocation requests, with map links | `vendors.view` / `vendors.approve` / `users.suspend` / `vendors.edit` |
| **Riders** | Search and filter by status, availability and county. Review: ID, licence, vehicle, documents, rating, delivery record, last position. Approve, reject, suspend, reactivate | `riders.view` / `riders.approve` / `users.suspend` |
| **Products** | Moderation queue (pending first), filter by status or shop. Approve, reject, suspend, reinstate, correct the name or description, each with a reason | `products.view` / `products.moderate` |
| **Categories** | Create, edit, hide and delete categories and subcategories (only unused ones can be deleted). The **commission override** field appears only for the Super Admin (`commissions.edit`, business rule 11) | `categories.manage` |
| **Orders** | Search and filter by status, county, shop and dates. Order detail: money breakdown, each shop's part with its frozen commission, items, the full timeline, links to its payment and delivery. **Cancel** with a reason; a paid order is refunded automatically | `orders.view` / `orders.manage` |
| **Deliveries** | Active deliveries (live refresh). Detail: stops, the rider's last position, wrong-PIN attempts, every offer and assignment. **Assign / reassign** from riders ranked by distance, rating and acceptance (rules 6–7, reason required) | `orders.view` / `deliveries.reassign` |
| **Payments & finance** | Overview (payments, income by kind, amounts owed, system accounts). **Payments**: Safaricom callback outcomes, "check with M-Pesa now", manual refund. **Transactions**: the double-entry ledger with CSV export. **Refunds**: retry failed ones. **Withdrawals**: approve or reject | `transactions.view` / `refunds.issue` / `withdrawals.approve` / `reports.export` |
| **Advertisements** | List with "showing now / scheduled / ended". Create and edit with image upload, preview, screen, county picker, dates and tap action. Activate, deactivate, archive, delete drafts. Statistics (views, taps, tap rate, by day, by county) | `ads.manage` |
| **Ratings & reviews** | Moderation queue: allow held reviews, hide or restore with a reason | `reviews.moderate` |
| **Reports** | Shop sales, rider deliveries and orders for any date range and county, as tables or **CSV downloads** (audited; the orders report has no customer personal data) | `reports.export` |
| **Audit log** | Filter by action, target, admin, dates and text. Each entry shows previous and new values, reason, IP, device and request ID. **Verify integrity** re-checks the hash chain. CSV export (audited) | `audit.view` (+ `reports.export` to export) |
| **Settings** | Every business rule with its value (shown as KES, %, km, …), version and full change history. Read-only: changes are the Super Admin's (Phase 14) | `settings.view` |
| **System status** | API, database and PostGIS health (the Phase 1 page) | everyone |

A section the admin has no permission for is not shown in the menu. If opened by link, it explains why. **The API enforces every permission regardless**; the dashboard only avoids showing what would fail.

## New API endpoints

| Method | Path | Permission |
|---|---|---|
| GET | `/admin/dashboard` | `dashboard.view` |
| GET | `/admin/users?q&role&status` · `/admin/users/:id` | `users.view` |
| PATCH | `/admin/users/:id` `{fullName, reason}` | `users.edit` |
| POST | `/admin/users/:id/suspend` `{scope: CUSTOMER\|ACCOUNT, reason, expiresAt?}` · `/reactivate` `{scope, reason}` · `/sign-out` `{reason}` | `users.suspend` |
| GET | `/admin/audit-logs?actorId&action&targetType&targetId&q&from&to` · `/facets` · `/verify` | `audit.view` |
| GET | `/admin/audit-logs/export` | `audit.view` + `reports.export` |
| GET | `/admin/reports/:type?from&to&countyId&format=json\|csv` (`orders`, `shop-sales`, `rider-deliveries`) | `reports.export` |
| GET | `/admin/settings` · `/admin/settings/:key/history` | `settings.view` |

The admin order detail now also returns `deliveryId`.

**Rules for user management:**
- **CUSTOMER** suspension: the person can still sign in, but cannot check out, pay or rate (rule 10). It can have an end date.
- **ACCOUNT** suspension: sign-in is blocked and every session ends immediately.
- Vendor and rider suspensions stay in their own sections, because those also close the shop or take the rider offline.
- Admins cannot edit or suspend **admin accounts** (that is Super Admin "Admin Management", Phase 14), and nobody can suspend themselves.

## Sign-in security (browser)

The mobile apps keep their refresh token in secure device storage. A web page cannot do that safely, so for the dashboard:

- The **refresh token lives only in an httpOnly cookie** (SameSite=Strict, Secure in production, path `/api/v1/auth`). JavaScript, including any injected script, cannot read it.
- The **access token (15 min) lives only in memory**. Nothing is in localStorage. Reloading the page restores the session from the cookie.
- The cookie is accepted only together with the `X-AfriCart-Client: admin-web` header. Another website cannot add that header without passing CORS, so the cookie cannot be used for cross-site request forgery.
- Refresh tokens still rotate, and reusing an old one ends the whole session family (Phase 3).
- **A temporary server problem does not sign the admin out.** Only a rejected token clears the cookie.
- Mobile apps are unchanged (the refresh token stays in the response body).

**Production:** serve the dashboard from the same site as the API (e.g. `admin.africart.co.ke` and `api.africart.co.ke`), set `CORS_ORIGINS` to the dashboard's origin, and set `VITE_API_BASE_URL` to the API's URL when building.

## Charts

Charts follow one design method:
- **Two separate charts** for orders and for sales. Counts and shillings have different scales, so they never share a chart with two y-axes.
- **One validated colour** for both light and dark mode.
- Thin bars with rounded ends, hairline grid lines, and hover tooltips.
- A **"Show as table"** view under every chart, for screen readers and exact numbers.
- "No data for this period yet" instead of an empty plot.

Dark mode is its own colour set, not an inverted copy.

## Bugs found and fixed while testing in a real browser

- **Admins were signed out after a server hiccup.** When the server answered a refresh with a 500 (a busy database), the refresh cookie was cleared, ending the session. Now only a rejected token clears it, and the dashboard retries a few times before showing the sign-in page.
  - The cause showed up while clicking through the dashboard in Microsoft Edge (screenshots of every page, in light and dark mode and at phone width).
  - A regression test now covers it.
- The order page now links to its delivery using the new `deliveryId` instead of searching.
- Money is shown as "KES" everywhere.
- On a phone, wide tables scroll inside their frame and the page itself never scrolls sideways.

## Tests

- **Backend:** `tests/admin.test.js` adds 20 tests:
  - cookie session: httpOnly, rotation, reuse detection, the header requirement, sign-out, surviving a server hiccup; mobile apps unchanged
  - dashboard numbers and access
  - user search, name correction (audited), customer and account suspension and reactivation, sign-out everywhere, staff accounts protected
  - audit filters, **tamper detection**, audited CSV export
  - reports and audited CSV downloads
  - read-only settings

  **Total: 292 passing.**
- **Dashboard:** `npm run typecheck` and `npm run build` pass. Every page was opened in Microsoft Edge against a running API, in light mode, dark mode and at phone width.

## Run it

```powershell
# Terminal 1
cd backend; npm run dev:db
# Terminal 2
cd backend; npm run dev
# Terminal 3
cd admin\admin_dashboard; npm install; npm run dev     # http://localhost:5173
```

Sign in with the Super Admin you create with `npm run seed:super-admin` (in `backend`).

## Not in this phase

- **Super Admin** screens (admins, roles, settings and commission changes, Data & Intelligence): Phase 14.
- **Live updates** (sockets) and the notification bell: Phase 15. The dashboard currently refreshes lists every 15–60 seconds.
- **Security Center** screens: Phase 16. The dashboard already counts open high-severity alerts.
