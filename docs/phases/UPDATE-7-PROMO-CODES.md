# Update 7: promo codes

| | |
|---|---|
| **Asked for** | "Promo codes and discounts." |
| **Decision (2026-10-15)** | **Both kinds.** **AfriCart codes**, made by admins, are paid by AfriCart from its revenue, and vendors are not affected. **Shop codes**, made by a vendor for its own shop, come off that shop's earnings. |
| **Rules I set (change on request)** | Discounts are on items only, never on the delivery or service fee. They are in whole shillings. For a shop code, AfriCart's commission keeps the same rate, applied to the discounted price. An AfriCart code is spread over the shop parts in proportion to their size. |
| **Tests** | API: 8 new: AfriCart code end to end through settlement; a refund of a part with a code; shop code payout and commission; why a code doesn't apply; vendors manage only their own codes; once per customer, with a cancelled order giving the use back; use limits, first order only, start date and stopping a code; unique codes and permissions. Dashboard: the Promotions page. Customer app: applying a code at checkout. Seller app: making and stopping a code. |

## Using a code (customer)

1. **At checkout,** under **Promo code**, the customer types a code (any case) and taps **Apply**.
2. **The server checks it** through the price quote. If it doesn't apply, the reason is shown under the field, for example:
   - "That code has expired."
   - "You have already used that code."
   - "Spend at least KES 1,000 at Mama Njeri Groceries to use that code."
   - "That code is for your first order only."
   - "That code is only for Mama Njeri Groceries. Add something from there to use it."
3. **If it applies,** the summary shows **Promo LAUNCH10 −KES 50** and the lower total.
4. **The code is sent with the order** and checked again at that moment.
5. **The order page** shows the code and the discount.

## Making codes

| Who | Where | Pays |
|---|---|---|
| Admins with the new **promotions.manage** permission (Admin and Super Admin) | Dashboard → **Promotions** → **New AfriCart code**. The page lists every code (AfriCart and shops) with uses and discount given, and has **Stop / Restart**. | AfriCart |
| Vendors | Seller app → Account → **Promo codes** → **New code**. Switch a code off or on from the list. Codes belong to the current branch. | That shop |

**A code has:**
- either a **% off** (with an optional "most it can take off") or a **KES off**
- optional:
  - a minimum spend (on the shop's items, for a shop code)
  - a total number of uses
  - first order only
  - start and end dates
- uses per customer, which defaults to **once**

**Counting uses:**
- A use counts while the order is going or delivered.
- A **cancelled or failed order gives the use back.**
- Use limits are checked with the code locked, so two checkouts at once can't go over the limit.

**Codes are unique across AfriCart** (a customer types a name, so it must mean one thing). Every admin create or change is in the **audit log**.

## The money

Each shop part of an order now records:

| | |
|---|---|
| `shop_discount_cents` | The shop's own code. The shop's payout is lower by this, and the commission is on the lower price. Example: 10% commission on KES 350 instead of KES 400. |
| `platform_discount_cents` | The part's share of an AfriCart code. The shop's payout is **unchanged**. |

**How each case is settled:**
- **At settlement,** escrow gives what the customer actually paid. AfriCart's revenue covers its codes with a ledger line of the new type **`PROMO_DISCOUNT`**. Journals still balance, and escrow ends at zero.
- **A refunded shop part** (declined or cancelled) returns what the customer paid for it: the part's price minus both discounts. A fully discounted part has nothing to refund.
- **Finance (Super Admin):** shows **Promo codes paid by AfriCart** separately, instead of mixed into adjustments. It is also in the PDF/CSV export. The ledger can be filtered by `PROMO_DISCOUNT`.

## API

| Endpoint | Who |
|---|---|
| `POST /orders/quote` `{ addressId, promoCode? }` | Returns `discountCents` and `promo {code, summary, discountCents}`, or a 422 `PROMO_INVALID` with the reason |
| `POST /orders/checkout` `{ …, promoCode? }` | Checks the code again (locked) and records its use |
| `GET/POST /admin/promotions`, `PATCH /admin/promotions/:id` | Dashboard (`promotions.manage`) |
| `GET/POST /vendors/me/promo-codes`, `PATCH /vendors/me/promo-codes/:id` | Seller app (the current branch) |

**Changed responses:**
- **Order details:** now include `promo {code, fundedBy, discountCents}`.
- **The vendor's order view:** adds `shopDiscountCents`.

**Database** (migration `0029_promo_codes.sql`):
- `promo_codes` and `promo_redemptions`
- the two discount columns on `order_vendors`
- the payout rule is now payout = subtotal − shop discount − commission
- ledger type `PROMO_DISCOUNT`
- the `promotions.manage` permission

## Not included (ask if wanted)

- Codes that take money off the **delivery fee**, such as free delivery.
- Codes limited to a **category** or specific products.
- **Automatic** discounts with no code to type.
