# 01 — System Architecture

## 1. High-level view

```text
                         ┌──────────────────────────────────────────┐
                         │   ADMIN WEB DASHBOARD (React + Vite)     │
                         │   Admin screens + Super Admin screens     │
                         │   (Data & Intelligence, Security Center)  │
                         └────────────────────┬─────────────────────┘
                                              │ HTTPS (REST) + WSS
┌──────────────┐ ┌──────────────┐ ┌───────────▼──┐
│ Customer app │ │  Vendor app  │ │  Rider app   │   Flutter (Android / iOS)
└──────┬───────┘ └──────┬───────┘ └──────┬───────┘   share mobile/packages/africart_core
       └────────────────┴────────┬───────┘
                                 │ HTTPS (REST /api/v1) + WSS (Socket.IO)
                     ┌───────────▼────────────┐
                     │  Edge: Cloudflare/WAF  │  TLS, DDoS protection, CDN for images
                     └───────────┬────────────┘
                     ┌───────────▼────────────┐      ┌──────────────────────────┐
                     │  API (Node + Express)  │◄────►│  Redis                   │
                     │  N stateless instances │      │  rate limits, sockets,   │
                     │  REST + Socket.IO      │      │  job queues, rider cache │
                     └──┬─────────┬───────────┘      └────────────▲─────────────┘
                        │         │                               │
                        │         │  jobs                ┌────────┴─────────┐
                        │         └─────────────────────►│  Worker process   │
                        │                                │  (BullMQ)         │
                        │                                │  payments recon,  │
                        │                                │  ad expiry, ETL,  │
                        │                                │  notifications    │
                        ▼                                └───┬──────────┬────┘
          ┌──────────────────────────┐    ETL (incremental)  │          │
          │ PostgreSQL 18 + PostGIS  │───────────────────────┘          │
          │ africart (transactional) │                                  ▼
          └──────────────────────────┘                  ┌──────────────────────────┐
                                                        │ PostgreSQL africart_dw    │
                                                        │ star schema (analytics)   │
                                                        └──────────────────────────┘
  External providers (all behind interfaces in backend/src/providers):
   M-Pesa Daraja · Google Maps / Mapbox · Africa's Talking SMS · SMTP email ·
   Firebase Cloud Messaging · S3-compatible object storage
```

## 2. Technology choices

| Layer | Choice | Why |
|---|---|---|
| Mobile | Flutter 3.x, Dart 3 | One codebase for Android + iOS (spec). |
| Mobile state / routing / HTTP | Riverpod, go_router, Dio | Widely used, testable, and well documented for beginners. |
| Maps | OpenStreetMap: `flutter_map` in the apps, Leaflet in the dashboard (UPDATE-4) | No API key, nothing secret in the apps. The tile server is set at build time (`MAP_TILE_URL`), so a paid provider can replace OpenStreetMap's public servers for a busy release. |
| Mobile secure storage | `flutter_secure_storage` | Refresh tokens go in the Android Keystore / iOS Keychain. |
| Push | Firebase Cloud Messaging | Spec. Works on Android and iOS (via APNs). |
| Web dashboard | React 19 + TypeScript + Vite, TanStack Query, TanStack Table, Recharts, MapLibre | Fast, typed and widely used. Charts and maps are covered for the Data & Intelligence screens. |
| API | Node.js 22+ LTS, Express 5 | Spec. Express 5 handles async errors natively. |
| Validation | Zod | One schema validates the request and documents it (it feeds the OpenAPI generation). |
| Database | PostgreSQL 18 + PostGIS 3 | Spec plus geospatial support (see analysis M1). |
| DB access | `pg` with hand-written SQL in repository modules, and a small SQL migration runner | Full control over transactions, locking and PostGIS SQL. There is no ORM magic around money. |
| Auth | JWT access token (15 min) + rotating refresh token (30 days, hashed in DB) | Spec. Sessions can be revoked. |
| Passwords | Argon2id | The current OWASP recommendation. |
| Real-time | Socket.IO + Redis adapter | Spec. Rooms per order, delivery, vendor and admin. |
| Jobs | BullMQ on Redis | Retries, scheduling, and survives restarts. |
| Logs | pino (JSON) | Fast and structured. Secrets are redacted. |
| API docs | OpenAPI 3.1 + Swagger UI at `/api/docs` (non-production, or admin-protected) | Spec Section 42. |
| Tests | Jest + Supertest (API), `flutter_test` (apps), Vitest (dashboard) | Spec Section 44. |

## 3. Final folder structure

```text
africart/
├── README.md
├── .gitignore  .gitattributes  .editorconfig
│
├── docs/
│   ├── 00-specification-analysis.md
│   ├── 01-architecture.md               ← this file
│   ├── 02-database-design.md
│   ├── 03-api-design.md
│   ├── 04-deployment.md
│   ├── 05-vscode-setup-guide.md
│   └── phases/PHASE-01.md … PHASE-18.md
│
├── backend/
│   ├── package.json  .env.example  jest.config.js  eslint.config.js
│   ├── scripts/                         db-check, migrate, seed (CLI helpers)
│   ├── src/
│   │   ├── server.js                    HTTP + Socket.IO entry point
│   │   ├── worker.js                    background-job entry point (Phase 10+)
│   │   ├── app.js                       Express app factory
│   │   ├── config/                      env validation, db pool, redis
│   │   ├── db/                          migration runner + seeder
│   │   ├── routes/                      one file per route group
│   │   ├── controllers/                 HTTP ⇄ service translation only
│   │   ├── services/                    business rules (radius, checkout, commissions…)
│   │   ├── models/                      SQL repositories (one per aggregate)
│   │   ├── validators/                  Zod request schemas
│   │   ├── middleware/                  auth, rbac, rate limit, upload, audit, errors
│   │   ├── providers/                   pluggable integrations
│   │   │   ├── payments/  (mpesa.provider.js, index.js)
│   │   │   ├── maps/      (google.provider.js, mapbox.provider.js)
│   │   │   ├── sms/  email/  storage/  push/
│   │   ├── realtime/                    Socket.IO namespaces, rooms, auth
│   │   ├── jobs/                        BullMQ queues + processors
│   │   └── utils/                       AppError, logger, money, geo, pagination
│   ├── tests/                           unit + integration (Supertest)
│   ├── uploads/                         local dev storage only (git-ignored)
│   └── logs/                            optional file logs (git-ignored)
│
├── database/
│   ├── README.md
│   ├── migrations/                      0001_extensions.sql, 0002_roles_users.sql, … (ordered, forward-only)
│   ├── seeds/                           roles, permissions, counties, sub-counties, categories, settings, super admin
│   ├── schema/                          generated full schema snapshot (schema.sql) + ERD
│   └── warehouse/                       africart_dw star schema + ETL SQL
│
├── admin/
│   └── admin_dashboard/                 React + Vite + TS (Admin & Super Admin)
│
└── mobile/
    ├── packages/
    │   └── africart_core/               shared Dart package: API client, models, auth,
    │                                    design system widgets, location helpers
    ├── customer_app/
    ├── vendor_app/
    └── rider_app/
```

## 4. Backend layering

```text
Request → middleware (request ID, helmet, CORS, rate limit, auth, RBAC, validation)
        → route → controller → service → model (SQL) → PostgreSQL
                                   └──→ provider (M-Pesa, Maps, SMS, Storage…)
Errors thrown anywhere → centralised errorHandler → consistent JSON envelope
```

Rules:
1. **Controllers** never contain SQL or business rules. They read the validated input, call a service, and send the response.
2. **Services** hold every business rule (radius check, state transitions, commission maths). They receive a DB client so they can take part in a caller's transaction.
3. **Models** are the only place SQL lives. All SQL is parameterised (`$1, $2 …`), never string-built.
4. **Providers** implement a small interface (e.g. `PaymentProvider.initiate()`, `.verify()`, `.refund()`). A provider is selected by setting or environment variable, so a new provider only needs one new file.
5. Every admin mutation passes through `withAudit()`, which writes the change and its `audit_logs` row **in the same transaction**. If either fails, both fail.

## 5. Configuration layers

| Layer | Where | Example | Who changes it |
|---|---|---|---|
| Secrets and infrastructure | Environment variables (`.env` locally, secret manager in production) | `DATABASE_URL`, `JWT_ACCESS_SECRET`, `MPESA_PASSKEY` | DevOps |
| Business rules | `settings` table (typed, versioned, audited) | `shopping.max_radius_km = 50`, `commission.vendor_default_bps = 1000` | Super Admin via dashboard |
| Reference data | Tables | categories, counties, theme presets | Admin / Super Admin |
| Safety limits | Code constants | a hard maximum radius of 200 km even if a setting says more; max upload size | Developers (code review) |

The fourth layer is how the spec's "security-critical restrictions should still have backend safeguards" (Section 49) is met: a mistyped setting cannot switch off a safeguard.

## 6. How the five roles communicate

Nothing talks to anything directly except through the API. The apps never talk to each other.

```mermaid
sequenceDiagram
    autonumber
    participant C as Customer app
    participant API as Backend API
    participant MP as M-Pesa
    participant V as Vendor app(s)
    participant R as Rider app
    participant A as Admin dashboard

    C->>API: POST /cart/checkout (Idempotency-Key)
    API->>API: validate radius, stock, shop open, reserve stock
    API-->>C: order PENDING_PAYMENT
    C->>API: POST /payments/mpesa/stk-push
    API->>MP: STK push
    MP-->>C: PIN prompt on phone
    MP->>API: callback (server-to-server)
    API->>MP: STK query (verify)
    API-->>C: socket order:status PAYMENT_CONFIRMED
    API-->>V: socket + push "New order"
    V->>API: accept → preparing → ready
    API->>API: when all vendors ready/near-ready: rank riders
    API-->>R: push + socket "Delivery offer"
    R->>API: accept offer
    API-->>C: socket rider:assigned
    loop each pickup stop (optimised order)
        R->>API: arrived / pickup confirmed (vendor code)
        API-->>V: socket "Rider arrived / collected"
        R-->>API: location ping (every 10–15 s)
        API-->>C: socket rider:location (only this order's room)
    end
    R->>API: delivered (customer PIN)
    API->>API: ledger: vendor earnings, rider earnings, platform commission
    API-->>C: socket DELIVERED → prompt rating
    A->>API: (any time) reassign rider / cancel / refund → audit_logs
```

### Real-time rooms (Socket.IO)

| Room | Members | Events |
|---|---|---|
| `order:{orderId}` | the customer, the assigned rider, admins watching | `order:status`, `rider:location`, `rider:assigned` |
| `vendor:{vendorId}` | the vendor's devices | `order:new`, `order:cancelled`, `rider:arriving` |
| `rider:{riderId}` | the rider's device | `delivery:offer`, `delivery:updated` |
| `admin:ops` | admins with `orders.monitor` | `order:*`, `delivery:*` summary events |
| `admin:security` | admins with `security.view` | `security:event` |

Socket connections authenticate with the same JWT. Room joins are authorised server-side, so a customer can only join rooms for their own orders.

## 7. Location privacy by design

| Actor | Stored | Visible to |
|---|---|---|
| Customer | Saved delivery addresses only (point + text). No live trail. | The assigned rider sees the drop-off point **only after pickup of the last item**. Vendors see only the customer's first name and area. |
| Vendor | Shop point (public by design, since it is a shop) | Everyone in range. |
| Rider | Latest point while ONLINE/ON_DELIVERY, plus a breadcrumb trail during a delivery | The customer and vendors of that order, during that order only. Admins with `riders.track`. |

## 8. Scalability notes

- The API is **stateless** (JWT + Redis), so it scales horizontally behind a load balancer.
- Hot queries (vendors within radius, nearest riders) use **GiST indexes** on geography columns. Search uses **pg_trgm** and full-text indexes.
- Every list endpoint is **paginated**: cursor-based for feeds and large admin tables, with a hard maximum page size of 100.
- Rider location pings go to **Redis first** and are written to Postgres in batches, so they never hit the DB once per second per rider.
- Analytics queries run against **the warehouse**, never the transactional database.
- Images are served from **object storage through a CDN**, never through Node.
