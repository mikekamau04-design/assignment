# 03 — API Design

Base URL: `https://api.<domain>/api/v1` (development: `http://localhost:4000/api/v1`)

## 1. Conventions

**Success envelope**
```json
{ "success": true, "message": "optional", "data": { }, "meta": { "nextCursor": "…", "limit": 20 } }
```

**Error envelope** (Section 43)
```json
{
  "success": false,
  "message": "Vendor is outside the 50km service radius",
  "errorCode": "VENDOR_OUTSIDE_RADIUS",
  "details": [{ "field": "items[2].productId", "message": "…" }],
  "requestId": "0192…"
}
```
- `message` is always safe to show a user. Internal errors return a generic message. SQL, stack traces and constraint names are never returned.
- `requestId` also appears in the `X-Request-Id` header and in the server logs.

**Other rules**
| Topic | Rule |
|---|---|
| Auth | `Authorization: Bearer <access token>`. Refresh with `POST /auth/refresh`. Mobile keeps the refresh token in secure storage. The dashboard uses an httpOnly, Secure, SameSite=Strict cookie. |
| Authorisation | `requireAuth` → `requireRole(...)` / `requirePermission('vendors.approve')` → ownership check in the service (a vendor can only touch its own products). |
| Pagination | Cursor-based: `?limit=20&cursor=…` (maximum 100). Admin tables may use `?page=&pageSize=` with an indexed sort. |
| Filtering/sorting | `?status=ACTIVE&countyId=47&sort=-createdAt`. Sort fields are allowlisted per endpoint. |
| Idempotency | `Idempotency-Key` header is required on checkout, payment initiation and withdrawals. |
| App version | `X-App-Version` and `X-App-Platform` headers. The API returns `426 APP_UPDATE_REQUIRED` below the minimum version. |
| Money | Integers in cents plus `currency: "KES"`. Apps format them for display. |
| Time | ISO-8601 UTC strings. |

## 2. Route groups

Legend: 🌐 public · 👤 customer · 🏪 vendor · 🛵 rider · 🛡 admin (permission shown) · 👑 super admin

### `/health` (Phase 1)
| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | 🌐 | Liveness |
| GET | `/health/ready` | 🌐 | Readiness (DB reachable) |

### `/auth` (Phase 3)
| Method | Path | Auth |
|---|---|---|
| POST | `/auth/register/customer` | 🌐 |
| POST | `/auth/register/vendor` | 🌐 (multipart: ID documents) |
| POST | `/auth/register/rider` | 🌐 (multipart: ID, photo, licence) |
| POST | `/auth/login` | 🌐 (body: identifier, password, app) |
| POST | `/auth/refresh` · `/auth/logout` · `/auth/logout-all` | 🌐 / any |
| POST | `/auth/email/verify` · `/auth/email/resend` | 🌐 / any |
| POST | `/auth/phone/send-otp` · `/auth/phone/verify` | any |
| POST | `/auth/password/forgot` · `/auth/password/reset` | 🌐 |
| GET | `/auth/me` · `/auth/sessions` · DELETE `/auth/sessions/:id` | any |

### `/locations` (Phase 2/4)
| GET | `/locations/counties` · `/locations/counties/:id/sub-counties` | 🌐 |
| POST | `/locations/resolve` (lat,lng → county, sub-county, inServiceArea) | 🌐, rate-limited; coordinates are not stored |

### `/users` · `/customers` (Phase 4)
| GET/PATCH | `/users/me` | any |
| GET/POST/PATCH/DELETE | `/customers/me/addresses[/:id]` | 👤 |
| POST | `/users/me/device-tokens` | any |
| POST | `/users/me/data-export` · DELETE `/users/me` | any (Data Protection Act) |

### `/vendors` (Phase 5)
| GET | `/vendors/nearby?addressId=&categoryId=&q=&cursor=` | 👤 (backend applies radius and ranking) |
| GET | `/vendors/:shopSlug` | 👤 (404 if outside radius for the chosen address) |
| GET/PATCH | `/vendors/me/shop` · PATCH `/vendors/me/shop/status` (open/closed) | 🏪 |
| PUT | `/vendors/me/shop/hours` | 🏪 |
| GET/PUT | `/vendors/me/theme` · POST `/vendors/me/theme/preview` (returns contrast report) | 🏪 |
| POST | `/vendors/me/shop/location-change-requests` | 🏪 |
| GET | `/vendors/me/dashboard` · `/vendors/me/earnings` · `/vendors/me/transactions` | 🏪 |

### `/riders` (Phase 6/9)
| POST | `/riders/me/online` · `/riders/me/offline` | 🛵 (ACTIVE only) |
| POST | `/riders/me/location` (batched pings) | 🛵 (ONLINE/ON_DELIVERY only) |
| GET | `/riders/me/dashboard` · `/riders/me/earnings` · `/riders/me/deliveries` | 🛵 |

### `/categories` · `/products` · `/cart` (Phase 7)
| GET | `/categories` · `/categories/:id/subcategories` | 🌐 |
| GET | `/products/search?q=&addressId=&categoryId=` | 👤 |
| GET | `/products/:id` | 👤 |
| GET/POST/PATCH/DELETE | `/vendors/me/products[/:id]` · POST `/vendors/me/products/:id/images` | 🏪 |
| GET | `/cart` · POST `/cart/items` · PATCH/DELETE `/cart/items/:id` · DELETE `/cart` | 👤 |
| POST | `/cart/validate` (radius, stock, shop open, delivery-fee quote) | 👤 |

### `/orders` (Phase 8)
| POST | `/orders/checkout` | 👤 + Idempotency-Key |
| GET | `/orders` · `/orders/:id` · `/orders/:id/tracking` | 👤 (own orders) |
| POST | `/orders/:id/cancel` | 👤 (only before vendor acceptance) |
| GET | `/vendors/me/orders` · `/vendors/me/orders/:orderVendorId` | 🏪 |
| POST | `/vendors/me/orders/:orderVendorId/{accept,reject,preparing,ready}` | 🏪 |

### `/deliveries` (Phase 9)
| GET | `/deliveries/offers` · POST `/deliveries/offers/:id/{accept,decline}` | 🛵 |
| GET | `/deliveries/current` (stops in order, navigation targets) | 🛵 |
| POST | `/deliveries/:id/stops/:stopId/{arrived,picked-up}` (vendor pickup code) | 🛵 |
| POST | `/deliveries/:id/complete` (customer delivery PIN) | 🛵 |
| POST | `/deliveries/:id/cancel` (rider withdraws, triggering re-offer) | 🛵 |

### `/payments` · `/transactions` (Phase 10)
| POST | `/payments/mpesa/stk-push` | 👤 + Idempotency-Key |
| GET | `/payments/:id` | 👤 (reads the server-verified status) |
| POST | `/payments/mpesa/callback/:token` · `/b2c-result/:token` · `/b2c-timeout/:token` | Safaricom only (secret token + optional IP allowlist + STK Query verification) |
| POST | `/wallets/me/withdrawals` · GET `/wallets/me` | 🏪 🛵 |

### `/ratings` (Phase 11)
| GET · POST | `/orders/:id/ratings` (shop(s) and rider in one call) | 👤, delivered orders only, once each, within `ratings.window_days` |
| GET | `/vendors/:slug/reviews` | 👤 |
| GET | `/vendors/me/reviews` · POST `/vendors/me/reviews/:id/flag` | 🏪 |
| GET | `/riders/me/ratings` · POST `/riders/me/reviews/:id/flag` | 🛵 |

### `/advertisements` (Phase 12)
| GET | `/advertisements?placement=SPLASH\|IN_APP&slot=&lat&lng\|addressId\|countyId` | 🌐 / 👤 (server filters by status, dates, slot and county) |
| POST | `/advertisements/:id/events` (impression/click/dismiss) | 🌐, rate-limited |

### `/admin` (Phase 13) — every mutation is audited
| Area | Endpoints | Permission |
|---|---|---|
| Dashboard | GET `/admin/dashboard` | `dashboard.view` |
| Users | GET `/admin/users` · GET/PATCH `/admin/users/:id` (name only) | `users.view` / `users.edit` |
| Suspensions | POST `/admin/users/:id/{suspend,reactivate,sign-out}` (scope CUSTOMER or ACCOUNT) | `users.suspend` |
| Vendors | GET `/admin/vendors` · POST `/admin/vendors/:id/{approve,reject}` · document review | `vendors.approve` |
| Riders | GET `/admin/riders` · POST `/admin/riders/:id/{approve,reject}` · GET `/admin/riders/map` | `riders.approve` / `riders.track` |
| Products | GET `/admin/products` · POST `/admin/products/:id/{approve,reject,suspend,reinstate}` · PATCH | `products.view` / `products.moderate` |
| Orders | GET `/admin/orders` · GET `/admin/orders/:id` · POST `/admin/orders/:id/cancel` (refunds via finance) | `orders.view` / `orders.manage` |
| Deliveries | GET `/admin/deliveries` · GET `/admin/deliveries/:id` · GET `…/:id/candidate-riders` · POST `…/:id/assign` (reason required) | `orders.view` / `deliveries.reassign` |
| Finance | GET `/admin/finance/{summary,transactions,payments,refunds,withdrawals}` · GET `/admin/finance/transactions/export` · POST refunds, retries, withdrawal approve/reject (see PHASE-10) | `transactions.view` / `reports.export` / `refunds.issue` / `withdrawals.approve` |
| Ads | GET/POST `/admin/advertisements` · GET/PATCH/DELETE `/admin/advertisements/:id` · POST `…/:id/{activate,deactivate,archive}` · GET `…/:id/stats` | `ads.manage` |
| Reviews | GET `/admin/ratings` · POST `/admin/reviews/:id/{hide,restore}` | `reviews.moderate` |
| Audit | GET `/admin/audit-logs` · `/facets` · `/verify` · `/export` (also `reports.export`) | `audit.view` |
| Reports | GET `/admin/reports/{orders,shop-sales,rider-deliveries}?format=json\|csv` | `reports.export` |
| Settings (read) | GET `/admin/settings` · GET `/admin/settings/:key/history` | `settings.view` |
| Security | see `/admin/security` (Phase 16) below | `security.view` / `security.manage` / `security.block_ip` |

### `/super-admin` (Phase 14)
See `docs/phases/PHASE-14.md` for the full table. Summary:

| Area | Endpoints |
|---|---|
| Admins | GET/POST `/super-admin/admins` · PATCH `/:id` · POST `/:id/{deactivate,reactivate,resend-invite}` |
| Roles & permissions | GET `/super-admin/roles` · GET `/super-admin/permissions` · POST `/roles` · PATCH/DELETE `/roles/:code` |
| Settings | PATCH `/super-admin/settings/:key` (reason required, versioned); read via `/admin/settings` |
| Kenya locations | GET `/super-admin/locations` · PATCH `/counties/:id` · POST `/counties/:id/sub-counties` · PATCH `/sub-counties/:id` |
| Themes | GET `/super-admin/themes` · POST `/themes/shops/:shopId/{reset,disable,enable}` · POST/PATCH `/themes/presets` · PUT `/themes/policy` |
| System audit | GET `/super-admin/system-audit` · `/system-audit/:question` |
| Data & Intelligence | GET `/super-admin/analytics/{overview,customers,vendors,riders,orders,products,categories,revenue,delivery,geography,advertisements,mining}` with filters `from,to,countyId,subCountyId,categoryId,shopId,riderId,productId,status,granularity` · GET `…/:section/export?dataset=` · GET `/analytics/options` · `/analytics/product-search` · GET/POST `/super-admin/warehouse` `/warehouse/run` |

### `/notifications` (Phase 15)
| GET | `/notifications?unreadOnly&page&limit` | any app (own notifications + unread count) |
| POST | `/notifications/read` `{ids}` · `/notifications/read-all` | any app |

### `/admin/security` (Phase 16): Security Center
| GET | `/admin/security/overview?hours` | security.view |
| GET | `/admin/security/events?severity&classification&status&type&ip&userId&q&from&to` · `/events/types` · `/events/:id` | security.view |
| PATCH | `/admin/security/events/:id` `{status?, classification?, note?}` (note required to resolve or mark a false positive) | security.manage |
| GET · POST | `/admin/security/ip-rules` · `{ip, list, reason, hours\|null}` | security.view · security.block_ip (permanent block: security.block_ip_permanent) |
| DELETE | `/admin/security/ip-rules/:id` `{reason}` | security.block_ip |
| GET | `/admin/security/ips/:ip` | security.view |

Every route except `/health` answers `403 IP_BLOCKED` to a blocked address. Live: room `admin:security`, event `security:event`.

### Real-time (Socket.IO, path `/socket.io`)
Authenticate with the handshake `auth: { token }`. Rooms and events are listed in `01-architecture.md` §6.

## 3. OpenAPI (built in Phase 17)

- `docs/openapi.json` (OpenAPI 3.1) is generated from the code by `backend/src/docs/openapi.js` (`npm run docs:openapi`):
  - **Routes:** the real Express routes.
  - **Authentication and permissions:** read from annotated middleware (`src/docs/annotate.js`).
  - **Parameters and bodies:** the Zod validators.
  - **Responses:** real examples recorded from the test suite (`docs/api-examples.json`, `npm run docs:examples`; secrets redacted).
  - **Errors:** from the error catalogue.
- Swagger UI is served at `/api/docs` in development and test. Production does not mount it.
- `tests/openapi.test.js` fails if the committed document is out of date or invalid, if an admin endpoint lacks a permission, if the public endpoint list changes, or if an endpoint has no passing test.
- The Flutter apps and the dashboard can be checked against the committed file.
