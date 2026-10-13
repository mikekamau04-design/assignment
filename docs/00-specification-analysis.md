# 00 — Specification Analysis

This document analyses the AfriCart master specification (sections 1–59). It covers what the specification leaves out, where it conflicts with itself, and the decisions taken to resolve each point. Every decision marked **[CONFIRM]** is a working default that the product owner should confirm before the phase that depends on it.

---

## 1. What we are building (one paragraph)

AfriCart is a Kenya-only marketplace. Customers buy from several nearby vendors in a single checkout and pay once with M-Pesa. One rider collects every vendor's items in an optimised sequence and delivers them together. Vendors run themed shops. Admins moderate the platform, and every admin action is audited. Super Admins control money rules (commissions, fees), platform settings, a data warehouse for analytics, and a defensive Security Center. The stack is three Flutter apps (customer, vendor and rider), one React web dashboard for Admin and Super Admin, and a Node/Express REST + Socket.IO API. The transactional database is PostgreSQL + PostGIS, with a separate PostgreSQL analytics warehouse.

---

## 2. Missing technical requirements (and how we fill them)

| # | Gap in the spec | Decision |
|---|---|---|
| M1 | **Geospatial engine** not specified. The 50 km radius, "nearest rider" and "which county am I in" are core features. | **PostGIS** extension on PostgreSQL. `geography(Point,4326)` columns with GiST indexes; `ST_DWithin` for radius checks and `ST_Contains` for county detection. PostGIS is supported by every major managed Postgres host. |
| M2 | **Redis** not mentioned, but multi-instance deployments need shared state for rate limits, Socket.IO fan-out, OTP throttling, live rider positions and background jobs. | **Redis** is required in production and optional in development until Phase 15. Used by BullMQ (jobs), the Socket.IO Redis adapter, rate-limit stores and a hot cache of rider locations. |
| M3 | **Background jobs** not specified (ad expiry, stock-reservation expiry, payment reconciliation, ETL, notification fan-out). | **BullMQ** queues on Redis, run by a separate `worker` process (the same codebase started with a different entry point). |
| M4 | **SMS provider** for phone verification not named. | **Africa's Talking** (Kenyan provider, supports all local networks) behind an `SmsProvider` interface. |
| M5 | **Email provider** not named. | Nodemailer over SMTP behind an `EmailProvider` interface. Development uses a local catch-all inbox (Mailpit). Production uses a transactional provider (e.g. Amazon SES, Postmark). |
| M6 | **Money representation** not defined. | All amounts are stored as **`BIGINT` in cents (KES × 100)**, so there are no floating-point errors. Rates are stored as **basis points** (`INTEGER`, 1% = 100 bps). The currency is always `KES`. |
| M7 | **Time zone** not defined. | The database stores `timestamptz` (UTC). The apps display times in `Africa/Nairobi`. Operating hours are evaluated in `Africa/Nairobi`. |
| M8 | **Phone number format** not defined. | Numbers are normalised to E.164 (`+2547XXXXXXXX` / `+2541XXXXXXXX`) using `libphonenumber-js`, and only Kenyan numbers are accepted. |
| M9 | **Data protection law.** Kenya's **Data Protection Act, 2019** applies to location, ID numbers and profile data. | We follow data minimisation, explicit consent records, encryption of National ID numbers at rest, retention limits on location history, account deletion/export endpoints, and a privacy policy. **The business must register with the ODPC (Office of the Data Protection Commissioner) before launch.** This is legal work, not code. |
| M10 | **API versioning** not mentioned. Old mobile app versions stay installed on users' phones for months. | All routes live under **`/api/v1/...`**. The spec's example paths (`/api/auth`, …) are kept, with the version inserted. The API can also reject app versions below a minimum (`X-App-Version` header, minimum version held in settings). |
| M11 | **Idempotency** for payments and checkout not mentioned. A double tap on bad mobile data must not create two orders or two STK pushes. | Checkout and payment-initiation endpoints require an `Idempotency-Key` header, and results are stored in `idempotency_keys`. |
| M12 | **Stock reservation** during "PENDING PAYMENT" not defined. | Stock is reserved at checkout for a configurable window (default 10 minutes). It is released automatically if payment fails or expires. |
| M13 | **Payout mechanism** for vendor/rider withdrawals not defined. | M-Pesa **B2C** payouts, with admin approval above a configurable threshold. Wallet balances are derived from the ledger (see M14). |
| M14 | **Ledger design** not specified ("immutable financial records"). | **Double-entry ledger.** Each money movement writes balanced `transactions` rows. Rows are never updated or deleted: a database trigger blocks it, and corrections are reversing entries. |
| M15 | **Kenya boundary data** (to detect county from GPS) not specified. | We load county and sub-county boundary polygons from the humanitarian open dataset (HDX / OCHA Kenya COD-AB, CC BY-IGO licence). If a point falls in no polygon it is outside Kenya, and service is refused. |
| M16 | **Map API key exposure.** The spec says "never put secret keys in Flutter", but Google Maps SDKs *require* a key inside the mobile app. | There are two kinds of key. **Client keys** (Maps SDK for Android/iOS) are shipped in the app but restricted in Google Cloud Console to our package name + SHA-1 fingerprint / iOS bundle ID. **Server keys** (Directions, Distance Matrix, Geocoding) live only on the backend, and the apps call our API, which proxies them. This is the standard, safe approach and does not break the rule's intent. |
| M17 | **Customer support / disputes workflow** only named as a status. | A `disputes` table and admin workflow (open → investigating → resolved with refund/no refund), built in Phase 13. |
| M18 | **Minimum app platform versions.** | Android 7.0 (API 24)+ and iOS 13+. These are Flutter defaults that cover about 99% of active devices in Kenya. |
| M19 | **Observability** (monitoring, error tracking). | Structured JSON logs (pino) with request IDs, readiness/liveness endpoints, Sentry (or equivalent) for errors, and uptime monitoring. Set up in Phase 18. |
| M20 | **Backups / disaster recovery.** | Managed Postgres with point-in-time recovery (7–35 days), daily logical backup copied to object storage, and a documented restore drill. Covered in Phase 18. |

---

## 3. Conflicts and ambiguities (with proposed resolution)

### C1. "Admin Dashboard" and "Super Admin Dashboard" as two web apps
The spec lists them separately, but Super Admin is Admin plus more permissions.
**Decision:** build **one** web application (`admin/admin_dashboard`). Menus and routes are shown or hidden by permission, and the **API enforces every permission**. Two codebases would duplicate about 80% of the screens and drift apart. **[CONFIRM]**

### C2. Which location is the 50 km radius measured from?
"Customer's relevant location" could mean the live GPS position or the delivery address.
**Decision:** it is measured from the **selected delivery address**. The live GPS position only pre-selects or suggests an address. The backend re-validates **every vendor in the cart against the delivery address at checkout**. The radius value is a setting (`shopping.max_radius_km`, default 50).

### C3. Multi-vendor order where vendors are far apart
Each vendor may be within 50 km of the customer yet up to 100 km from each other, which makes a long rider trip.
**Decision:** add configurable limits `delivery.max_vendors_per_order` (default 5) and `delivery.max_route_km` (default 60). The customer is warned before checkout if the cart exceeds them. **[CONFIRM defaults]**

### C4. Order status: one status or one per vendor?
Section 15 lists one lifecycle, but "Vendor preparing" and "Ready for pickup" happen per vendor.
**Decision:** use a two-level model:
- `order_vendors.status` (per vendor): `PENDING → ACCEPTED → PREPARING → READY_FOR_PICKUP → PICKED_UP`, or `REJECTED` / `CANCELLED`.
- `orders.status` (customer-facing): the spec's lifecycle, **derived** from the vendor statuses and the delivery state. For example, it becomes `READY_FOR_PICKUP` only when every active vendor is ready.

Allowed transitions are kept in a table-driven state machine, which is how "configurable where appropriate" is met.

### C5. "ORDER CONFIRMED" — who confirms?
The spec puts payment before confirmation. If a vendor then rejects (out of stock), the customer has already paid.
**Decision:** after payment each vendor must **accept within a configurable time** (default 10 min). If a vendor rejects or times out, that vendor's items are **refunded automatically** (partial refund) and the rest of the order continues. If every vendor rejects, the order is fully refunded and `CANCELLED`.

### C6. Commission terminology
"Vendor commission percentage", "rider commission percentage" and "platform commission" overlap.
**Decision:** use these definitions (all values in `settings`, versioned):
- **Vendor commission rate**: % of the vendor's item subtotal kept by the platform. It can be overridden per category.
- **Rider share of delivery fee**: % of the delivery fee paid to the rider. The platform keeps the rest.
- **Service fee**: optional flat or % fee charged to the customer.
- **Delivery fee**: `base + per_km × route_km + per_extra_stop × (stops − 1)`, with a minimum and maximum.
- **Payment processing charges**: recorded as a separate ledger line so reports show the true net.

The rates in force are **copied onto each `order_vendors` row and `commissions` row at checkout**, so later setting changes never alter past orders (business rule 13). **[CONFIRM definitions]**

### C7. Payment methods and Cash on Delivery
The spec names only M-Pesa. Cash on delivery is common in Kenya but not requested.
**Decision:** at launch we offer **M-Pesa STK Push only**. The `PaymentProvider` abstraction means card (e.g. Pesapal/Flutterwave) or COD can be added later without schema changes. **[CONFIRM: no COD at launch]**

### C8. The `locations` table
The spec lists `locations` without saying what it stores.
**Decision:** geography is split by purpose, for correctness and query speed:
- `counties` / `sub_counties` hold the administrative hierarchy and boundary polygons.
- `shops.location` and `addresses.location` are indexed PostGIS points (the hot path for radius search).
- `rider_locations` holds the latest live rider position, one row per rider.

A generic `locations` table would add a join to every radius query without adding value.

### C9. What is a "sub-county"?
Kenya has 290 **constituencies** (IEBC) and a different, changing list of national-government **sub-counties**.
**Decision:** seed the 290 constituency-based sub-counties, which have a stable, authoritative list and freely available boundary polygons. Super Admin can edit the list (Kenya Location Management). **[CONFIRM]**

### C10. One user, several roles?
A vendor owner may also want to shop as a customer.
**Decision:** a single `users` identity can hold several roles through `user_roles`. Each app requests a token for its own role. For example, the vendor app gets a token only if the user has an approved vendor profile. Riders cannot also be vendors, to avoid self-dealing on deliveries.

### C11. Rider state vs. availability
The spec defines `ACTIVE / INACTIVE / SUSPENDED / PENDING VERIFICATION` (account state) and separately `GO ONLINE / GO OFFLINE` (Section 19).
**Decision:** these are two separate fields:
- `riders.account_status`: `PENDING_VERIFICATION | ACTIVE | INACTIVE | SUSPENDED`
- `riders.availability`: `OFFLINE | ONLINE | ON_DELIVERY`

A rider can only go `ONLINE` if the account is `ACTIVE`. Location tracking runs only while `ONLINE` or `ON_DELIVERY`.

### C12. Vendor active/inactive vs. operating hours vs. approval
**Decision:** a vendor's shop accepts orders only when **all** of these hold:
1. `vendors.account_status = ACTIVE` (approved and not suspended)
2. `shops.is_open = true` (the manual toggle)
3. the current time (Nairobi) is within `shop_operating_hours`

### C13. Customer live location
**Decision:** the customer's GPS is used on the device to pick an address and to detect the county for ads. The backend stores **only saved delivery addresses**, never a location trail. For ad targeting, the app sends coordinates, the server resolves the county and discards the coordinates. Analytics use county/sub-county only, never coordinates.

### C14. Rider location history
Customers need live tracking, and disputes may need the route.
**Decision:** the latest position is kept in Redis plus `rider_locations`. The breadcrumb trail (`delivery_location_pings`) is stored **only during an active delivery** and purged after a configurable retention period (default 90 days).

### C15. "Delete categories where safe"
**Decision:** hard delete is allowed only if no product (including historical) references the category. Otherwise the category is disabled (`is_active = false`), and order history keeps its snapshot of names.

### C16. Rider assignment: offer or auto-assign?
**Decision:** by default the system **offers** the delivery to the best-ranked online rider, who has N seconds to accept (default 30). If the rider declines or times out, the offer goes to the next rider. Admins can manually assign or reassign at any time, and every change is written to `rider_assignments` and `audit_logs`. The ranking weights are settings.

### C17. Theme colours vs. accessibility
**Decision:** the backend validates that colours are `#RRGGBB`, computes WCAG 2.1 contrast ratios, and **rejects** text/background pairs below 4.5:1 (it only warns between 4.5 and 7). It returns a suggested accessible alternative. Themes are plain data. No CSS, HTML, JS or URLs are accepted except uploaded logo/banner files.

### C18. Security Center: "attack" wording and automatic blocking
**Decision:** events are classified as `SECURITY_EVENT → SUSPICIOUS → POTENTIAL_THREAT → CONFIRMED_INCIDENT`. Only a human admin can mark an incident confirmed. Automatic blocks are temporary only (default 15 min, escalating), permanent blocks are manual, and the allowlist always wins. Network-level DDoS protection belongs at the edge (Cloudflare/WAF), not in Node.

### C19. Data mining claims
**Decision:** every analytics widget is labelled with one of `RAW`, `AGGREGATED`, `CALCULATED` or `ESTIMATE`, as Section 54.3 requires. Analytics work on aggregates and pseudonymous keys only. Market-basket analysis (products bought together) reports support, confidence and lift, never individual customers.

### C20. Folder structure: `admin/admin_dashboard` only
The spec's tree shows no separate Super Admin folder. This is consistent with C1. We also add `mobile/packages/africart_core`, a shared Dart package (API client, models, auth, theme, widgets), so the three Flutter apps do not duplicate code.

### C21. Data warehouse technology
**Decision:** a **separate PostgreSQL database** (`africart_dw`) with a star schema, loaded by incremental ETL jobs (hourly and nightly). This needs no extra technology for a beginner-run project and can be moved to BigQuery/Redshift/ClickHouse later without changing the dashboards, which read through a warehouse API.

---

## 4. Decisions for the product owner to confirm

These have working defaults and do not block Phase 1:

1. **C1**: one web dashboard for Admin + Super Admin.
2. **C3**: max 5 vendors per order, max 60 km route.
3. **C5**: vendor must accept within 10 min, with automatic partial refund on rejection.
4. **C6**: commission definitions.
5. **C7**: M-Pesa only at launch (no cash on delivery).
6. **C9**: 290 constituency-based sub-counties.
7. **Business registration**: an M-Pesa **Paybill or Till** (Daraja production access) and ODPC registration are needed before go-live. Development uses the Daraja sandbox.

---

## 5. Risks to be aware of

| Risk | Mitigation |
|---|---|
| Mobile data is expensive and patchy for riders | Adaptive location intervals (e.g. 10–15 s while moving on delivery, none when offline), batched pings, and payload compression. |
| M-Pesa callbacks can be delayed or lost | Every STK push is reconciled by a scheduled **STK Query** job. Payment status is never taken from the app. |
| Fraud (fake vendors, rider collusion) | Document verification, admin approval, pickup confirmation codes at each vendor, a delivery PIN given to the customer, and anomaly events in the Security Center. |
| Scope size | Phased delivery (Section 51). Each phase ends with passing tests before the next begins. |
