# PHASE 8 — Multi-vendor Checkout and Orders (backend)

| | |
|---|---|
| **Current phase** | 8 of 18 |
| **Goal** | One checkout turns a multi-shop cart into one order with a part per shop. Stock is reserved, the pickup route planned, fees calculated and rates frozen. Duplicate submissions are impossible. Each shop accepts, prepares and marks its part ready; the customer follows every step. |
| **Database changes** | Migration `0015_order_payment_window.sql` (`orders.payment_due_at`). New setting: `delivery.road_factor` (1.3). |
| **API changes** | See the table below. |
| **Flutter changes** | None yet. These are the endpoints for the customer checkout, order history and tracking screens, and the vendor orders screens. |
| **Rule change** | **Product prices must be whole shillings** (`priceCents` a multiple of 100), because M-Pesa only moves whole shillings. |

## Endpoints

| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/orders/quote` | customer | `{addressId}`: the exact total checkout will charge (items, delivery fee, service fee, route distance) |
| POST | `/orders/checkout` | customer, **verified email**, not suspended, **`Idempotency-Key` header** | `{addressId, deliveryInstructions?}` places the order |
| GET | `/orders?status=` · `/orders/:id` | customer | History / detail: per-shop parts, pickup stops, totals and timeline |
| POST | `/orders/:id/cancel` | customer | Only before any shop accepts (setting `orders.customer_cancel_before_accept`) |
| GET | `/vendors/me/orders?status=` · `/vendors/me/orders/:id` | vendor | **Paid** orders only. Items, subtotal, commission, payout; customer's first name and area only |
| POST | `/vendors/me/orders/:id/accept · preparing · ready` | vendor | Workflow steps (checked against the configurable workflow table) |
| POST | `/vendors/me/orders/:id/reject` | vendor | `{reason}`: returns stock and skips that pickup |
| GET | `/admin/orders?status=&q=&countyId=&shopId=&from=&to=` · `/admin/orders/:id` | `orders.view` | Search; full detail including the frozen settings snapshot |
| POST | `/admin/orders/:id/cancel` | `orders.manage` | `{reason}`, audited |
| POST | `/dev/orders/:id/simulate-payment` | **development only** | Pays through the simulated M-Pesa (since Phase 10). Not mounted in test or production (a test checks this) |

## What checkout does (one transaction)

1. Locks the cart's products in id order, so two simultaneous checkouts cannot deadlock.
2. Re-checks every item and shop: approved, open now, in stock (minus other customers' holds), and within the radius of the chosen address. Any problem gives `CART_NOT_READY` with a list of what to fix.
3. **Plans the pickup route.** For up to 7 shops every order is tried, giving the true shortest route: the rider visits every shop, then the customer.
4. **Prices the order** from settings:
   - delivery fee = base + per-km × route km + per-extra-stop × (shops − 1), clamped to min/max and rounded to whole shillings;
   - service fee;
   - commission per item (category override or default), frozen on each shop part;
   - rider share of the delivery fee, frozen on the delivery.

   The order stores a snapshot of every rate used, with its settings version (**rule 13**).
5. Creates the order, one part per shop, items with name and price snapshots, one delivery with numbered pickup stops plus the drop-off, and the first history entry.
6. **Reserves stock** for `orders.stock_reservation_minutes` (10) and empties the cart.

**Duplicate protection:** the app sends a unique `Idempotency-Key` per checkout and re-sends the same key when retrying. A retry returns the same order (`Idempotent-Replayed: true`). The key is also stored on the order itself, so even if the server crashed before replying, the retry finds the existing order. The same key with a different body is refused.

## Order lifecycle (before a rider is involved)

```text
PENDING_PAYMENT --paid--> PAYMENT_CONFIRMED --a shop accepts--> ORDER_CONFIRMED
    --a shop preparing--> VENDOR_PREPARING --every remaining shop ready--> READY_FOR_PICKUP  (Phase 9 continues)
PENDING_PAYMENT --payment window passes--> FAILED (stock released)
any shop declines / does not answer in 10 min --> that part REJECTED, stock returned, pickup skipped
every shop declines --> CANCELLED (delivery cancelled too)
```

- The customer status is **derived** from the shop parts. Every intermediate step is recorded, so the timeline is complete.
- Every status change is checked against `order_status_transitions`: who may make it, and from which status to which.
- **Background jobs** (every minute, safe with several servers) expire unpaid orders and unanswered shop parts.

## Stock accounting

| Event | Effect |
|---|---|
| Checkout | `reserved_qty += qty` (held; others can't buy it) |
| Payment confirmed | `stock_qty -= qty`, `reserved_qty -= qty` (sold). Sold-out products become OUT_OF_STOCK |
| Unpaid order expires or is cancelled | `reserved_qty -= qty` (released) |
| Paid part rejected or cancelled | `stock_qty += qty` (back on the shelf) |

## Decisions to confirm

1. **Verified email required to check out** (anti-fraud before money moves). Customers can browse and fill the cart without it.
2. **Delivery fee on partial rejection:** if one shop declines, the delivery fee is **not** reduced; only that shop's items are refunded. The fee is refunded in full only if the whole order is cancelled.
3. **Refunds** for rejected or cancelled *paid* parts are issued by the payments phase (Phase 10), from the statuses recorded here. Until then the customer is told a refund will follow.

## Tests

`tests/checkout.test.js` has **23 tests** covering:
- Distance and route optimality.
- Idempotency key required, verified email required, empty cart.
- A full two-shop checkout (fees, frozen commission, planned stops, reserved stock, quote = charge).
- A double tap giving one order, and a reused key with a different body.
- An out-of-range shop, and a stock race.
- **Commission changes not affecting existing orders**, and per-item category commission.
- The route length limit.
- Unpaid orders hidden from vendors.
- Payment converting stock (plus duplicate-payment safety).
- The full accept → preparing → ready timeline, and the workflow enforcement.
- Partial and total rejection.
- Customer cancellation rules, payment-window expiry, and the vendor timeout.
- Order privacy, admin cancellation with audit, and the dev endpoint being absent outside development.

The full suite has **200 tests, all passing**. A live run against the development database also succeeded: quote → checkout → double tap → simulated payment → both vendors accept and mark ready → READY_FOR_PICKUP.
