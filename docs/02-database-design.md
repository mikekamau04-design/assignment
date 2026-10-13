# 02 — Database Design (PostgreSQL 18 + PostGIS)

This is the design that Phase 2's migrations implement. Column lists show the important columns, and the migrations are the source of truth.

## 1. Conventions

| Rule | Detail |
|---|---|
| Primary keys | `id UUID DEFAULT uuidv7()` (native in PostgreSQL 18). IDs are time-ordered, so they index well and are not guessable like 1, 2, 3. Small reference tables (counties, roles) use `SMALLINT`/`INTEGER` identity. |
| Timestamps | `created_at`, `updated_at timestamptz NOT NULL DEFAULT now()`. A trigger maintains `updated_at`. |
| Money | `BIGINT` cents, with the column suffix `_cents` (e.g. `unit_price_cents`). `CHECK (x >= 0)`. |
| Rates | `INTEGER` basis points, suffix `_bps` (1000 = 10%). `CHECK (x BETWEEN 0 AND 10000)`. |
| Enums | PostgreSQL `ENUM` types for stable state sets (order status, etc.). |
| Text uniqueness | `citext` for emails and shop names, so `Mama Mboga` and `mama mboga` collide. |
| Soft delete | `deleted_at` on users, products and shops. Financial rows are never deleted. |
| Geography | `geography(Point, 4326)` with a GiST index. Boundaries use `geography(MultiPolygon, 4326)`. |
| Sensitive data | Passwords: Argon2id hash. National ID: AES-256-GCM encrypted (`national_id_encrypted BYTEA`) plus `national_id_hash` (HMAC) for uniqueness checks. Tokens and OTPs: SHA-256 hash only. |
| FK deletes | `RESTRICT` by default (keeps history). `CASCADE` only for pure child rows (cart_items → cart, product_images → product). |
| Immutability | `transactions`, `audit_logs`, `security_events` and `commissions` have triggers that raise on `UPDATE`/`DELETE`. |

## 2. Entity-relationship overview

```mermaid
erDiagram
    users ||--o{ user_roles : has
    roles ||--o{ user_roles : grants
    roles ||--o{ role_permissions : has
    permissions ||--o{ role_permissions : in
    users ||--o{ user_sessions : has
    users ||--o| customers : "is"
    users ||--o| vendors : "is"
    users ||--o| riders : "is"
    users ||--|| wallets : owns

    counties ||--o{ sub_counties : contains
    customers ||--o{ addresses : saves
    sub_counties ||--o{ addresses : in

    vendors ||--|| shops : runs
    vendors ||--o{ vendor_documents : uploads
    shops ||--o{ shop_operating_hours : has
    shops ||--o| vendor_themes : styled_by
    sub_counties ||--o{ shops : in

    categories ||--o{ subcategories : has
    shops ||--o{ products : sells
    subcategories ||--o{ products : classifies
    products ||--o{ product_images : has

    customers ||--|| cart : has
    cart ||--o{ cart_items : contains
    products ||--o{ cart_items : in

    customers ||--o{ orders : places
    orders ||--o{ order_vendors : "split by vendor"
    shops ||--o{ order_vendors : fulfils
    order_vendors ||--o{ order_items : contains
    orders ||--|| deliveries : has
    deliveries ||--o{ delivery_stops : "pickups + dropoff"
    order_vendors ||--o| delivery_stops : "pickup for"
    deliveries ||--o{ rider_assignments : history
    riders ||--o{ rider_assignments : assigned
    riders ||--o{ rider_documents : uploads
    riders ||--o| rider_locations : "latest position"

    orders ||--o{ payments : paid_by
    payments ||--o{ transactions : produces
    order_vendors ||--o{ commissions : charges
    wallets ||--o{ transactions : "ledger lines"
    wallets ||--o{ withdrawals : requests

    orders ||--o{ ratings : rated_in
    ratings ||--o| reviews : "text review"

    advertisements ||--o{ advertisement_counties : targets
    counties ||--o{ advertisement_counties : targeted

    users ||--o{ notifications : receives
    users ||--o{ suspensions : subject_of
    users ||--o{ audit_logs : "performed by"
```

## 3. Tables by domain

### 3.1 Identity and access (Phase 2–3)

| Table | Key columns | Notes |
|---|---|---|
| `roles` | id, code (`CUSTOMER`,`VENDOR`,`RIDER`,`ADMIN`,`SUPER_ADMIN`, plus custom), name, is_system | System roles cannot be deleted. |
| `permissions` | id, code (e.g. `vendors.approve`, `settings.commission.edit`), description | Seeded. Code checks permissions, not role names. |
| `role_permissions` | role_id, permission_id (PK both) | |
| `users` | id, full_name, email citext UNIQUE, phone_e164 UNIQUE, password_hash, email_verified_at, phone_verified_at, status (`ACTIVE`,`SUSPENDED`,`LOCKED`,`DEACTIVATED`), failed_login_count, locked_until, profile_photo_key, last_login_at, deleted_at | |
| `user_roles` | user_id, role_id, granted_by, granted_at | |
| `user_sessions` | id, user_id, refresh_token_hash UNIQUE, app (`customer`/`vendor`/`rider`/`admin`), device_info, ip, expires_at, revoked_at, replaced_by | Refresh-token rotation and reuse detection. |
| `verification_codes` | id, user_id, channel (`EMAIL`,`SMS`), purpose (`VERIFY`,`PASSWORD_RESET`), code_hash, attempts, expires_at, consumed_at | |
| `device_tokens` | id, user_id, fcm_token UNIQUE, platform, last_seen_at | Push notifications. |
| `consents` | id, user_id, type (`TERMS`,`PRIVACY`,`LOCATION`,`MARKETING`), version, granted_at, withdrawn_at | Data Protection Act evidence. |

### 3.2 Kenya geography (Phase 2)

| Table | Key columns | Notes |
|---|---|---|
| `counties` | id SMALLINT (official code 1–47), name UNIQUE, boundary geography(MultiPolygon), is_active | Seeded with all 47. |
| `sub_counties` | id, county_id FK, name, boundary, is_active; UNIQUE(county_id, name) | Seeded with 290. |

Service area check: `ST_Covers(counties.boundary, :point)`. If no county matches, the point is outside Kenya and the request is refused.

### 3.3 Actors (Phase 4–6)

| Table | Key columns |
|---|---|
| `customers` | user_id PK/FK, default_address_id, county_id, sub_county_id |
| `addresses` | id, customer_id, label, location geography(Point) **GiST**, county_id, sub_county_id, street/landmark text, delivery_instructions, is_default |
| `vendors` | user_id PK/FK, account_status (`PENDING_APPROVAL`,`ACTIVE`,`REJECTED`,`SUSPENDED`,`INACTIVE`), national_id_encrypted, national_id_hash UNIQUE, business_reg_no, approved_by, approved_at, rejection_reason |
| `vendor_documents` | id, vendor_id, type (`NATIONAL_ID_FRONT`,`NATIONAL_ID_BACK`,`BUSINESS_PERMIT`,`KRA_PIN`), storage_key, mime_type, size_bytes, sha256, review_status, reviewed_by |
| `shops` | id, vendor_id UNIQUE, name citext **UNIQUE**, slug UNIQUE, description, primary_category_id, location geography(Point) **GiST**, county_id, sub_county_id, address_text, is_open, logo_key, banner_key, rating_avg, rating_count, location_locked_at |
| `shop_operating_hours` | shop_id, day_of_week 0–6, opens_at time, closes_at time; PK(shop_id, day_of_week) |
| `shop_location_change_requests` | id, shop_id, new_location, reason, status, reviewed_by (authorised relocation process) |
| `vendor_themes` | shop_id PK, preset_id, primary_color, secondary_color, accent_color, button_color, text_color, background_color, contrast_report jsonb, updated_by, updated_at |
| `theme_presets` | id, name, colors…, is_default, is_active (Super Admin) |
| `riders` | user_id PK/FK, account_status (`PENDING_VERIFICATION`,`ACTIVE`,`INACTIVE`,`SUSPENDED`), availability (`OFFLINE`,`ONLINE`,`ON_DELIVERY`), vehicle_type (`MOTORBIKE`,`BICYCLE`,`CAR`,`VAN`), plate_number, driving_licence_no, national_id_encrypted, national_id_hash UNIQUE, county_id, sub_county_id, rating_avg, rating_count |
| `rider_documents` | like vendor_documents (`NATIONAL_ID`,`DRIVING_LICENCE`,`PROFILE_PHOTO`,`VEHICLE_LOGBOOK`,`INSURANCE`) |
| `rider_locations` | rider_id PK, location geography(Point) **GiST**, heading, speed_mps, accuracy_m, recorded_at |
| `delivery_location_pings` | id BIGINT, delivery_id, rider_id, location, recorded_at. Partitioned by month and purged after the retention period. |

### 3.4 Catalogue and cart (Phase 7)

| Table | Key columns |
|---|---|
| `categories` | id, name UNIQUE, slug, icon_key, sort_order, is_active, commission_bps NULL (override) |
| `subcategories` | id, category_id, name, slug, is_active; UNIQUE(category_id, name) |
| `products` | id, shop_id, subcategory_id, name, description, unit_price_cents, stock_qty, reserved_qty, sku, status (`PENDING_APPROVAL`,`ACTIVE`,`INACTIVE`,`OUT_OF_STOCK`,`SUSPENDED`), search_vector tsvector (GIN), name trigram (GIN), deleted_at; CHECK(stock_qty >= reserved_qty) |
| `product_images` | id, product_id, storage_key, sort_order, width, height |
| `cart` | id, customer_id UNIQUE, updated_at |
| `cart_items` | id, cart_id, product_id, quantity > 0, UNIQUE(cart_id, product_id) |
| `stock_reservations` | id, order_vendor_id, product_id, quantity, expires_at, released_at |

### 3.5 Orders and delivery (Phase 8–9)

| Table | Key columns |
|---|---|
| `orders` | id, order_number UNIQUE (human-readable `AFC-2609-7K3P`), customer_id, delivery_address snapshot (point + text, county_id, sub_county_id), status (enum, see analysis C4), items_subtotal_cents, delivery_fee_cents, service_fee_cents, total_cents, payment_status, settings_snapshot jsonb, placed_at, cancelled_reason |
| `order_vendors` | id, order_id, shop_id, status, subtotal_cents, **commission_bps (snapshot)**, commission_cents, vendor_payout_cents, pickup_code_hash, accepted_at, ready_at, picked_up_at; UNIQUE(order_id, shop_id) |
| `order_items` | id, order_vendor_id, product_id, **product_name / unit_price_cents snapshot**, quantity, line_total_cents |
| `order_status_history` | id, order_id, order_vendor_id NULL, from_status, to_status, actor_type, actor_id, note, created_at |
| `order_status_transitions` | from_status, to_status, allowed_actor (configurable state machine) |
| `deliveries` | id, order_id UNIQUE, current_rider_id, status, route_distance_m, route_polyline, stop_sequence_version, delivery_pin_hash, delivery_fee_cents, **rider_share_bps (snapshot)**, started_at, delivered_at |
| `delivery_stops` | id, delivery_id, sequence, type (`PICKUP`,`DROPOFF`), order_vendor_id NULL, location, status (`PENDING`,`EN_ROUTE`,`ARRIVED`,`COMPLETED`,`SKIPPED`), arrived_at, completed_at; UNIQUE(delivery_id, sequence) |
| `rider_assignments` | id, delivery_id, rider_id, status (`OFFERED`,`ACCEPTED`,`DECLINED`,`EXPIRED`,`CANCELLED_BY_RIDER`,`REASSIGNED`,`COMPLETED`), assigned_by (NULL = system), reason, offered_at, responded_at, ended_at. **Partial unique index:** one `ACCEPTED` row per delivery. |
| `disputes` | id, order_id, raised_by, reason, status, resolution, resolved_by, refund_id |

### 3.6 Money (Phase 10)

| Table | Key columns |
|---|---|
| `payments` | id, order_id, provider (`MPESA`), method, amount_cents, status (`PENDING`,`INITIATED`,`SUCCESSFUL`,`FAILED`,`REFUNDED`,`PARTIALLY_REFUNDED`), provider_request_id UNIQUE (CheckoutRequestID), provider_receipt UNIQUE (M-Pesa receipt), phone_e164, failure_reason, initiated_at, confirmed_at |
| `payment_callbacks` | id, provider, payload jsonb, signature_valid, received_at, processed_at (raw evidence, immutable) |
| `refunds` | id, payment_id, order_vendor_id NULL, amount_cents, reason, status, initiated_by |
| `wallets` | id, owner_type (`VENDOR`,`RIDER`,`PLATFORM`,`CUSTOMER_REFUND`), owner_id, currency 'KES'; balance is **derived** from transactions and cached in `balance_cents`, which only the ledger function may update |
| `transactions` | id, journal_id (groups a balanced set), wallet_id, direction (`DEBIT`,`CREDIT`), amount_cents > 0, type (`CUSTOMER_PAYMENT`,`VENDOR_EARNING`,`RIDER_EARNING`,`PLATFORM_COMMISSION`,`PAYMENT_CHARGE`,`REFUND`,`WITHDRAWAL`,`REVERSAL`), reference UNIQUE per line, order_id, payment_id, status, created_at. **Immutable.** |
| `commissions` | id, order_vendor_id, delivery_id NULL, kind (`VENDOR_COMMISSION`,`RIDER_SHARE`,`SERVICE_FEE`), base_cents, rate_bps, amount_cents, settings_version_id. **Immutable.** |
| `withdrawals` | id, wallet_id, amount_cents, phone_e164, status (`REQUESTED`,`APPROVED`,`PROCESSING`,`PAID`,`FAILED`,`REJECTED`), provider_reference, approved_by |
| `idempotency_keys` | key, user_id, endpoint, request_hash, response jsonb, created_at (expires after 24 h) |

### 3.7 Trust, content and communications (Phase 11–15)

| Table | Key columns |
|---|---|
| `ratings` | id, order_id, customer_id, target_type (`VENDOR`,`RIDER`), target_id, stars 1–5, created_at; **UNIQUE(order_id, target_type, target_id)**, so each order can be rated once per target |
| `reviews` | id, rating_id UNIQUE, body, status (`VISIBLE`,`HIDDEN`,`FLAGGED`), moderated_by |
| `advertisements` | id, title, description, image_key, action_type (`NONE`,`URL`,`SHOP`,`PRODUCT`,`CATEGORY`), action_value, placement (`SPLASH`,`IN_APP`), in_app_slot (`HOME`,`FEED`,`CATEGORY`), targeting (`NATIONWIDE`,`COUNTY`), starts_at, ends_at, display_seconds, is_dismissible, status (`DRAFT`,`ACTIVE`,`INACTIVE`,`ARCHIVED`), priority, created_by; CHECK(ends_at > starts_at) |
| `advertisement_counties` | advertisement_id, county_id (PK both) |
| `advertisement_events` | id BIGINT, advertisement_id, event (`IMPRESSION`,`CLICK`,`DISMISS`), county_id, app, created_at. No user_id, so ad statistics stay anonymous. |
| `notifications` | id, user_id, type, title, body, data jsonb, channel, read_at, created_at |
| `product_views` | id BIGINT, product_id, county_id, created_at (anonymous, for conversion analytics) |

### 3.8 Governance and security (Phase 13–16)

| Table | Key columns |
|---|---|
| `settings` | key PK (e.g. `shopping.max_radius_km`), value jsonb, value_type, min/max, description, is_sensitive, version, updated_by, updated_at |
| `settings_history` | id, key, old_value, new_value, version, changed_by, reason, changed_at. Commission snapshots reference this `id`. |
| `audit_logs` | id, actor_user_id, actor_name (snapshot), actor_role, action (`VENDOR_SUSPENDED`, …), target_type, target_id, target_label, previous_value jsonb, new_value jsonb, reason, ip, user_agent, request_id, created_at, prev_hash, row_hash. **Immutable**, with hash-chained rows so tampering is detectable. |
| `suspensions` | id, user_id, subject_type (`CUSTOMER`,`VENDOR`,`RIDER`), reason, suspended_by, starts_at, expires_at NULL, status (`ACTIVE`,`LIFTED`,`EXPIRED`), lifted_by, lifted_reason |
| `admin_actions` | id, admin_user_id, action_type, target_type, target_id, payload, status, created_at. This is the operational queue (approvals, reassignments), while `audit_logs` is the tamper-evident record. |
| `security_events` | id, type (`LOGIN_FAILED`,`RATE_LIMITED`,`INVALID_TOKEN`,`FORBIDDEN_ACCESS`,`SUSPICIOUS_UPLOAD`,…), severity (`INFO`..`CRITICAL`), classification (`SECURITY_EVENT`,`SUSPICIOUS`,`POTENTIAL_THREAT`,`CONFIRMED_INCIDENT`), source_ip inet, endpoint, user_id, description, action_taken, status, resolved_by, resolved_at, created_at |
| `ip_rules` | id, ip_or_cidr cidr, list (`BLOCK`,`ALLOW`), reason, expires_at NULL, created_by, created_at, removed_by, removed_at |
| `login_attempts` | id, email_hash, ip, success, reason, created_at (short retention) |

## 4. Critical indexes (beyond PK/FK)

```sql
CREATE INDEX shops_location_gix        ON shops USING GIST (location);
CREATE INDEX addresses_location_gix    ON addresses USING GIST (location);
CREATE INDEX rider_locations_gix       ON rider_locations USING GIST (location);
CREATE INDEX products_shop_status_idx  ON products (shop_id, status) WHERE deleted_at IS NULL;
CREATE INDEX products_search_gin       ON products USING GIN (search_vector);
CREATE INDEX products_name_trgm        ON products USING GIN (name gin_trgm_ops);
CREATE INDEX orders_customer_idx       ON orders (customer_id, created_at DESC);
CREATE INDEX order_vendors_shop_idx    ON order_vendors (shop_id, status, created_at DESC);
CREATE UNIQUE INDEX one_active_rider   ON rider_assignments (delivery_id) WHERE status = 'ACCEPTED';
CREATE INDEX ads_active_idx            ON advertisements (placement, starts_at, ends_at) WHERE status = 'ACTIVE';
CREATE INDEX transactions_wallet_idx   ON transactions (wallet_id, created_at DESC);
CREATE INDEX audit_logs_actor_idx      ON audit_logs (actor_user_id, created_at DESC);
CREATE INDEX audit_logs_target_idx     ON audit_logs (target_type, target_id);
CREATE INDEX security_events_ip_idx    ON security_events (source_ip, created_at DESC);
```

## 5. The 50 km rule in SQL (backend-enforced)

```sql
-- Vendors a customer may shop from ($1 = lng, $2 = lat, $3 = radius metres from settings)
SELECT s.id, s.name, ST_Distance(s.location, ST_MakePoint($1, $2)::geography) AS distance_m
FROM shops s
JOIN vendors v ON v.user_id = s.vendor_id AND v.account_status = 'ACTIVE'
WHERE ST_DWithin(s.location, ST_MakePoint($1, $2)::geography, $3)
ORDER BY distance_m
LIMIT 20;
```

At checkout, the same `ST_DWithin` test is re-run for **every** shop in the cart, against the chosen delivery address, inside the checkout transaction.

## 6. Transaction-safe operations (examples)

| Operation | Protection |
|---|---|
| Checkout | One DB transaction. Product rows are locked with `SELECT … FOR UPDATE` (in id order, to avoid deadlocks). Reservations are made, and `orders`/`order_vendors`/`order_items` are created, all or nothing. |
| Payment callback | Idempotent on `provider_request_id`. The payment status, order status and ledger journal are written in one transaction. |
| Rider accept | The `one_active_rider` unique index guarantees two riders cannot both win the same delivery. |
| Settings change | The update, `settings_history` and `audit_logs` rows are written in one transaction. |

## 7. Data warehouse (`africart_dw`) — star schema

```text
            dim_date ─┐      dim_county ─┐    dim_category ─┐
                      ▼                  ▼                   ▼
 fact_orders (order_vendor grain): date_key, county_key, sub_county_key, shop_key,
      category_key, items, gross_cents, commission_cents, delivery_fee_cents, status, prep_minutes
 fact_order_items (line grain): product_key, qty, revenue_cents        ← market-basket source
 fact_deliveries: rider_key, stops, distance_m, pickup_minutes, delivery_minutes, status
 fact_payments: provider, status, amount_cents, charge_cents
 fact_ad_events: ad_key, county_key, event, count (daily)
 fact_daily_snapshot: registrations, active customers/vendors/riders by county
 dim_shop, dim_rider, dim_product, dim_customer (pseudonymous key, county, cohort month only)
```

- The **ETL** runs in the worker. Each fact source has an incremental watermark (`updated_at`), with an hourly run for the current day and a nightly full-day close.
- **No names, phones, emails, IDs or coordinates** are copied to the warehouse. Customers appear as a pseudonymous key (a keyed hash), so aggregate analysis works but individuals are not identifiable.
- Warehouse tables carry a `data_class` label (`RAW`, `AGGREGATED`, `CALCULATED`, `ESTIMATE`), and the dashboard shows it.

## 8. Seed data (Phase 2)

1. Roles: CUSTOMER, VENDOR, RIDER, ADMIN, SUPER_ADMIN, plus the permission catalogue and role-permission mapping.
2. All **47 counties** (official codes) and **290 sub-counties**, with boundaries loaded from the open dataset by a separate script.
3. Categories and subcategories from Section 16.
4. Settings with defaults: radius 50 km, commissions, delivery fee formula, ad durations, reservation timeout, rider offer timeout, rate limits.
5. Platform wallet.
6. Theme presets.
7. **Initial Super Admin**, created by an interactive CLI script (`npm run seed:super-admin`) that asks for the email and password. No default password exists in the repository.
