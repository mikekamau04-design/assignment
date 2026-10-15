# Update 5: card payments (Visa, Mastercard) next to M-Pesa

| | |
|---|---|
| **Asked for** | "Now make for payments: there will be Visa and M-Pesa." |
| **Decisions (2026-10-13)** | **Card company:** Flutterwave. **Card fee:** paid by AfriCart, so the customer pays the same total by card or M-Pesa. **Card refunds:** go back to the same card. |
| **Result** | Customers choose **M-Pesa** or **Card (Visa, Mastercard)** when paying. M-Pesa works exactly as before. |
| **Tests** | All pass: API 510 (10 new card-payment tests, plus production configuration checks), dashboard 37 (1 new), customer 21 (1 new), shared 17, seller 13, rider 14. Every API endpoint (279) has a passing recorded example. Checked in Edge: choose Card, the card page opens, pay with the test card, the return page confirms it, and the app shows the order paid with "Visa •••• 4242". |

## How a card payment works

1. **The customer picks "Card"** and taps *Pay KES … by card*.
   - The app calls `POST /payments/card`, which needs an Idempotency-Key, like M-Pesa.
   - The API returns a link to **Flutterwave's secure card page**.
2. **The card page opens.**
   - On a phone it opens in a secure in-app browser that shows the real web address. On the web it opens in a new tab.
   - The customer types the card there and confirms with their bank (3-D Secure).
   - **AfriCart never sees or stores the card number.** Only the brand and last four digits are kept, for "Visa •••• 4242".
3. **Flutterwave tells AfriCart in two ways:**
   - It sends the customer back to `GET /payments/card/return`, a small page with no scripts.
   - It calls the webhook `POST /payments/card/webhook` with the secret hash in the `verif-hash` header. A webhook without the hash gets a 404 and is recorded as a security event.
4. **The server never trusts either message** (business rule 20).
   - It asks Flutterwave directly for the true status.
   - It accepts the payment only if the reference is ours, the currency is KES and the amount is exactly the order total.
   - A mismatch is refused and recorded as a security event.
5. **The app sees the confirmed payment by itself,** by polling and through the live order update, and opens the order.

**Other cases:**
- **Neither message arrives:** the reconciliation job asks Flutterwave.
- **The card page is never finished:** the payment closes after the payment window.
- **The window:** the order is held **10 minutes**. This is the new setting `payments.card_window_seconds`; for comparison, M-Pesa's window is 3 minutes.

## Switching method, and paying twice

- **Switching from card to M-Pesa.** The customer can leave an open card page and tap *Pay with M-Pesa instead*.
  - The card payment is checked first, because it may already have been paid. If it wasn't, it is closed.
- **The old card page is paid anyway.** If that happens later, the money is still accounted for:
  - The payment becomes **DUPLICATE**, a new status.
  - It is refunded in full to the card automatically.
  - The customer is told: "Order … was paid twice. The second payment will be returned to your card."

## Money (ledger)

| Event | Journal |
|---|---|
| Card payment of X confirmed | `PAYMENT_CLEARING → ORDER_ESCROW` X (exactly as M-Pesa) |
| Flutterwave keeps its fee F | `PAYMENT_FEES → PAYMENT_CLEARING` F (**AfriCart's expense**) |
| Refund to card | `CUSTOMER_REFUNDS → PAYMENT_CLEARING` (as M-Pesa) |

**Vendors and riders are paid exactly as for M-Pesa;** the fee never touches their share.

**Where the fee shows:**
- **Payments & finance:**
  - a new **Card fees** total
  - customer payments split into M-Pesa and card
  - for each payment: what it was paid with ("Visa •••• 4242" or "M-Pesa · 0711•••344"), the card fee and the card company's receipt
- **Financial management (Super Admin):**
  - **Card fees paid by AfriCart** and **Net after card fees**, next to net revenue
  - the same lines in the PDF/CSV summary export
  - the `method` filter accepts `CARD`

## Refunds back to the card

**Every refund now records where it goes:** `refunds.method` is `MPESA` or `CARD`. A database trigger copies it from the original payment, so automatic, admin and correction refunds can never be sent the wrong way.

**How a card refund is processed:**
1. It is sent through Flutterwave's refund API.
2. Banks take days, so the new job `check-card-refunds` (every 5 minutes) asks Flutterwave how each open card refund is going, then completes or fails it.
3. A failed card refund is reported to finance and can be retried, like an M-Pesa one.

**What the customer is told:** "…sent back to your Visa •••• 4242. Banks usually show it within 5 to 10 working days."

## Setting it up (production)

1. **Create a Flutterwave business account** for AfriCart and finish its verification (KYC).
2. **In Flutterwave → Settings → Webhooks:**
   - Set the URL to `https://<api>/api/v1/payments/card/webhook`.
   - Set a random **secret hash** of 32 or more characters.
3. **On the API server** (in its `.env`, **never in git or in the apps**):
   ```
   CARD_PROVIDER=flutterwave
   FLUTTERWAVE_SECRET_KEY=FLWSECK-...   # live key; test keys (FLWSECK_TEST-) are refused in production
   FLUTTERWAVE_SECRET_HASH=...          # the same secret hash as in step 2
   CUSTOMER_APP_URL=https://shop.africart.co.ke   # optional: "Back to AfriCart" button after paying
   ```
4. **Production safety:**
   - The API refuses to start in production with `CARD_PROVIDER=simulated`, a test key, a missing key or hash, or a non-https `PUBLIC_API_BASE_URL`.
   - `CARD_PROVIDER=none` switches cards off. The app then shows only M-Pesa.

## Development

- **The simulator:** `CARD_PROVIDER=simulated` (the default) opens a clearly marked **test card page** with three buttons:
  - *Pay with test Visa •••• 4242*
  - *Test card is declined*
  - *Cancel*
- **No card form at all.** The page exists only in development (`/api/v1/dev/card-checkout/:txRef`).
- **The test card fee is illustrative:** 3.8%. The real fee comes from Flutterwave for each payment.

## API changes

| Endpoint | Who | What |
|---|---|---|
| `GET /payments/methods` | customer app | `{ mpesa: {enabled}, card: {enabled, brands} }` |
| `POST /payments/card` | customer app | Starts a card payment and returns the payment with `checkoutUrl` |
| `POST /payments/card/webhook` | Flutterwave | Public; needs the secret hash |
| `GET /payments/card/return` | the customer's browser | Public HTML; re-checks with Flutterwave |

**Changed responses:**
- **Payment views:** now include `method`, `card` and `checkoutUrl` (only while unpaid). `phone` is null for cards.
- **Order details:** now include `paidWith: { method, label }`.
- **Admin payment views:** add `feeCents`.
- **Admin refund views:** add `method`.

**Database** (migration `0027_card_payments.sql`):
- new values: provider `FLUTTERWAVE`, payment status `DUPLICATE`
- new payment columns: `provider_transaction_id`, `checkout_url`, `card_brand`, `card_last4`, `fee_cents`
- the payment phone is now optional (card payments have none)
- `refunds.method`, with the trigger described above
- the setting `payments.card_window_seconds`

## Also fixed

- **Status chips:** long text such as "Visa •••• 4242: Successful" in a narrow card now shortens with "…" instead of overflowing.
