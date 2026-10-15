# AfriCart

A Kenya-only multi-vendor e-commerce and delivery platform. Customers buy from several nearby shops in one checkout and pay once with M-Pesa. One rider collects from every shop and delivers everything together.

| Component | Tech | Folder |
|---|---|---|
| Customer app | Flutter | `mobile/customer_app` |
| Vendor app | Flutter | `mobile/vendor_app` |
| Rider app | Flutter | `mobile/rider_app` |
| Shared mobile package | Dart | `mobile/packages/africart_core` |
| Admin + Super Admin dashboard | React, TypeScript, Vite | `admin/admin_dashboard` |
| API | Node.js, Express 5 | `backend` |
| Database | PostgreSQL 18 + PostGIS | `database` |

## Documentation

1. [Specification analysis](docs/00-specification-analysis.md): gaps, conflicts and decisions
2. [Architecture](docs/01-architecture.md)
3. [Database design](docs/02-database-design.md)
4. [API design](docs/03-api-design.md)
5. [Deployment](docs/04-deployment.md)
6. [VS Code setup and startup guide](docs/05-vscode-setup-guide.md) ← **start here**
7. Phase records: [docs/phases](docs/phases)

## Quick start (after the setup guide)

```powershell
# Terminal 1 - database (embedded; no PostgreSQL install needed during development)
cd backend
npm install
npm run dev:db          # stop with Ctrl+C or `npm run dev:db:stop`; never kill it

# Terminal 2 - API
cd backend
npm run dev

# Terminal 3 - Dashboard
cd admin/admin_dashboard
npm install
npm run dev          # http://localhost:5173 - sign in with the Super Admin from `npm run seed:super-admin`
```

Health check: <http://localhost:4000/api/v1/health/ready>
API documentation (Swagger UI, development only): <http://localhost:4000/api/docs>, generated into [docs/openapi.json](docs/openapi.json).

## Tests

```powershell
cd backend; npm test                    # API (add $env:TEST_DATABASE_URL='' to use the embedded database)
cd backend; npm run test:coverage       # with coverage limits
cd admin/admin_dashboard; npm test      # dashboard
```

GitHub Actions runs all of it on every push (`.github/workflows/ci.yml`). Section 44's checklist is traced to tests in [PHASE-17](docs/phases/PHASE-17.md).

## Deployment

Everything needed to run AfriCart on a server is in [`deploy/`](deploy): the Docker images, the stack (PostgreSQL + PostGIS with TLS, Redis, API, Caddy with automatic HTTPS, nightly backups) and the settings template. Follow the step-by-step go-live guide in [PHASE-18](docs/phases/PHASE-18.md).

## Build phases

| # | Phase | Status |
|---|---|---|
| 1 | Project architecture and setup | ✅ done |
| 2 | PostgreSQL database and migrations | ✅ done |
| 3 | Authentication and roles | ✅ done (backend) |
| — | Flutter: shared package + customer app | ✅ done ([MOBILE-1](docs/phases/MOBILE-1-CUSTOMER-APP.md)) |
| — | Flutter: vendor app | ✅ done ([MOBILE-2](docs/phases/MOBILE-2-VENDOR-APP.md)) |
| — | Flutter: rider app | ✅ done ([MOBILE-3](docs/phases/MOBILE-3-RIDER-APP.md)) |
| — | Customer home (hot products, recent searches), Categories tab, floating cart, Google sign-in, light/dark everywhere | ✅ done ([UPDATE-1](docs/phases/UPDATE-1-CUSTOMER-HOME-GOOGLE-THEMES.md)) |
| — | Support chat (apps ↔ admins), adverts by sub-county, shop category filters, AfriCart's own pictures | ✅ done ([UPDATE-2](docs/phases/UPDATE-2-SUPPORT-SUBCOUNTY-ADS-SHOP-CATEGORIES-ART.md)) |
| — | Financial management (versioned commission & delivery pricing, transactions, corrections with approval, audit, analytics), top performers with PDF export, vendor branches, more shop colours | ✅ done ([UPDATE-3](docs/phases/UPDATE-3-FINANCE-RANKINGS-BRANCHES-COLOURS.md)) |
| — | OpenStreetMap maps everywhere (admin Live map, shops map, delivery tracking, map pickers, rider trip map), demo pins; Google Maps removed | ✅ done ([UPDATE-4](docs/phases/UPDATE-4-OPENSTREETMAP.md)) |
| — | Card payments (Visa, Mastercard) through Flutterwave next to M-Pesa; card fee paid by AfriCart; refunds back to the card | ✅ done ([UPDATE-5](docs/phases/UPDATE-5-CARD-PAYMENTS.md)); needs a Flutterwave account and keys for real cards |
| — | Product options (size, weight, colour) with their own price and stock; low-stock alerts for vendors | ✅ done ([UPDATE-6](docs/phases/UPDATE-6-PRODUCT-OPTIONS-LOW-STOCK.md)) |
| — | Promo codes: AfriCart codes (AfriCart pays) and shop codes (the shop pays) | ✅ done ([UPDATE-7](docs/phases/UPDATE-7-PROMO-CODES.md)) |
| — | Scheduled delivery: one-hour slots up to 7 days ahead, inside every shop's opening hours | ✅ done ([UPDATE-8](docs/phases/UPDATE-8-SCHEDULED-DELIVERY.md)) |
| — | Favourites and order again; product reviews; rider ↔ customer chat and masked calls (no phone numbers shown) | ✅ done ([UPDATE-9–11](docs/phases/UPDATE-9-11-FAVOURITES-REVIEWS-CHAT.md)); real calls need an Africa's Talking Voice number |
| — | Admin dashboard design "Kikoi" (own identity, Super Admin area marked) | ✅ done ([DESIGN-1](docs/phases/DESIGN-1-ADMIN-KIKOI.md)) |
| — | Attack shield: DDoS and attack defence, live traffic, protection catalogue | ✅ done ([SECURITY-2](docs/phases/SECURITY-2-ATTACK-SHIELD.md)) |
| — | Shop colours in the seller app | ✅ done ([MOBILE-5](docs/phases/MOBILE-5-SHOP-COLOURS.md)) |
| — | Phone notifications (all apps) | ✅ built ([MOBILE-4](docs/phases/MOBILE-4-PUSH-NOTIFICATIONS.md)); needs the one-time Firebase setup in [mobile/README.md](mobile/README.md) |
| 4 | Customer system | ✅ done (backend) |
| 5 | Vendor system (incl. shop theming) | ✅ done (backend) |
| 6 | Rider system | ✅ done (backend) |
| 7 | Products, categories, cart | ✅ done (backend) |
| 8 | Multi-vendor checkout and orders | ✅ done (backend) |
| 9 | Rider assignment and delivery tracking | ✅ done (backend) |
| 10 | Payments (M-Pesa) and commissions | ✅ done (backend) |
| 11 | Ratings and reviews | ✅ done (backend) |
| 12 | Advertisements and county targeting | ✅ done (backend) |
| 13 | Admin dashboard | ✅ done (web + API) |
| 14 | Super Admin dashboard, Data & Intelligence | ✅ done (web + API + warehouse) |
| 15 | Notifications and real-time | ✅ done (API + dashboard) |
| 16 | Security hardening and Security Center | ✅ done (API + dashboard) |
| 17 | Testing | ✅ done (407 API + 22 dashboard tests, OpenAPI docs, CI) |
| 18 | Production deployment | ✅ done (Docker stack in `deploy/`, go-live guide) |

## Security

Never commit `.env` files, keystores or Firebase service-account files (see `.gitignore`). Report vulnerabilities privately to the maintainers.

