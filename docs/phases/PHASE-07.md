# PHASE 7 — Products, Categories and Cart (backend)

| | |
|---|---|
| **Current phase** | 7 of 18 |
| **Goal** | Vendors list products with photos, prices and stock; admins moderate products and manage categories; customers search products within their radius and fill a multi-vendor cart that is re-checked live. |
| **Database changes** | Migration `0014_product_moderation.sql` (`approved_at`, `approved_by`, moderation-queue index). New settings: `products.require_approval` (true), `products.max_images` (8), `cart.max_items` (50). |
| **API changes** | See the table below. |
| **Flutter changes** | None yet. These are the endpoints for the vendor product screens and the customer home, category, search, product, shop and cart screens. |

## Endpoints

| Method | Path | Who | Purpose |
|---|---|---|---|
| GET | `/categories` | public | Active categories with subcategories |
| GET · POST | `/vendors/me/products` | vendor | List (filter by status/text) / create |
| GET · PATCH · DELETE | `/vendors/me/products/:id` | vendor | View / edit (price, stock, text, category, ACTIVE↔INACTIVE) / soft-delete |
| POST · DELETE | `/vendors/me/products/:id/images[/:imageId]` | vendor (multipart `images`, up to 5 per upload) | Add / remove photos |
| PUT | `/vendors/me/products/:id/images/order` | vendor | Photo order (the first photo is the card photo) |
| GET | `/products/search?addressId=&q=&categoryId=&subcategoryId=&sort=` | customer | Products from shops **within the radius**. `sort` = relevance, price_asc, price_desc, distance or newest |
| GET | `/products/:id?addressId=` | customer | Product page (refused if the shop is out of range); counts an anonymous view |
| GET | `/vendors/:slug/products?addressId=` | customer | A shop's products |
| GET · DELETE | `/cart` | customer | The cart grouped by shop, re-validated; `?addressId=` also checks the radius / empty the cart |
| POST · PATCH · DELETE | `/cart/items[/:id]` | customer | Add (quantities add up) / change quantity / remove |
| POST | `/cart/validate` | customer | `{addressId}`: full pre-checkout check; `canCheckout` true or false |
| GET | `/admin/products?status=PENDING_APPROVAL` | `products.view` | Moderation queue (oldest first) |
| POST | `/admin/products/:id/approve · reject · suspend · reinstate` | `products.moderate` | A reason is required for reject, suspend and reinstate. Audited; the vendor is notified |
| PATCH | `/admin/products/:id` | `products.moderate` | Correct name, description or category (reason required, audited before/after) |
| GET · POST · PATCH · DELETE | `/admin/categories[/:id]`, `/admin/categories/:id/subcategories`, `/admin/subcategories/:id` | `categories.manage` | Manage categories. **Delete only when unused**, otherwise disable. Commission overrides need `commissions.edit` (Super Admin). All audited |

Prices are **integers in cents** everywhere: KES 180.00 = `18000`.

## Product rules

| Situation | Result |
|---|---|
| New product (approval on) | `PENDING_APPROVAL`, invisible to customers |
| Admin approves | `ACTIVE` (or `OUT_OF_STOCK` with no stock) |
| Vendor changes name, description, category or photos | Back to `PENDING_APPROVAL` for re-checking |
| Vendor changes price or stock | No re-approval |
| Stock reaches 0 / restocked | `OUT_OF_STOCK` / `ACTIVE`, automatically |
| Admin rejects | `INACTIVE` with a reason; the vendor must edit (resubmit), and cannot simply re-activate |
| Admin suspends | `SUSPENDED`, removed from every cart; only an admin can reinstate |
| Stock below the quantity held for unpaid orders | Refused |
| Vendor deletes | Soft delete (past orders keep their reference) |

Setting `products.require_approval` to false publishes products immediately. Admins can still suspend them.

## Cart rules (Section 12)

- One cart, many shops, grouped by shop with subtotals. There are at most `delivery.max_vendors_per_order` shops (default 5) and `cart.max_items` products.
- **Every read re-checks** each item against the live product, shop and address:
  - `PRODUCT_UNAVAILABLE`, `OUT_OF_STOCK` or `INSUFFICIENT_STOCK` (the available quantity is shown)
  - the current price, since vendors may have changed it
  - `SHOP_CLOSED` / `SHOP_UNAVAILABLE`
  - `OUTSIDE_RADIUS` for the chosen delivery address
- Items with problems are excluded from the totals, and `canCheckout` stays false until they are fixed. Checkout (Phase 8) repeats all of these checks inside its transaction.

## Search

- **Product search** ranks results by text relevance (60%), shop distance (25%) and shop open now (15%). In-stock items come first, and misspellings are tolerated (`samsng chargr` finds the Samsung charger).
- **Shop search** (`/vendors/nearby?q=`) now also finds shops **by what they sell in stock**: "kitenge" finds a kiosk selling kitenge fabric.
- **Known limitation:** matching uses word forms as typed, which works for both English and Swahili names. "charger" does not match "charging cable". If needed, a later improvement is a synonyms list maintained by admins.

## Demo data

`npm run seed:demo` now also stocks the demo shops with 20 realistic products (e.g. sukuma wiki KES 30, unga 2kg KES 220, Samsung charger KES 1,500). One item is out of stock, for testing. It is safe to re-run.

## Tests

- **`tests/catalog.test.js` (22 tests):** the moderation lifecycle, validation, automatic stock status, re-approval on content change, reject/suspend/reinstate, admin edits with audit, photos (WebP, order, limit), vendor isolation, reserved stock, approval turned off, soft delete, radius-limited search, typo tolerance, sorting, product pages with anonymous views, shop-by-product search, category management, safe deletion, and the commission permission.
- **`tests/cart.test.js` (9 tests):** the multi-vendor grouping, stock limits, the vendor limit, unavailable products, the radius, live re-validation (price, stock, closed shop, out of range), a ready-to-checkout cart, isolation between customers, and app-only access.

The full suite has **177 tests, all passing**. A live run against the development database also worked: search → multi-shop cart → validation that flags the Nakuru item.
