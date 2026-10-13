# PHASE 10 — Payments (M-Pesa) and Commissions (backend)

| | |
|---|---|
| **Current phase** | 10 of 18 |
| **Goal** | Customers pay with M-Pesa STK Push. A payment is **verified server-side** before an order is marked paid (rule 20). The money is held in escrow until delivery, then split between vendors, the rider and AfriCart using the rates **frozen at checkout** (rule 13). Refunds are automatic, wallets show earnings, and withdrawals go to M-Pesa. Every admin money action is audited. |
| **Database changes** | Migration `0017_payments_escrow_and_refunds.sql`: new system account `ORDER_ESCROW`, `orders.settled_at`, a refund `kind` (`PART` / `FEES` / `MANUAL`) with uniqueness so an automatic refund can never be created twice, a refund phone, and B2C conversation IDs on refunds and withdrawals. New setting: `payments.prompt_window_seconds` (180). |
| **API changes** | See the table below. |
| **Flutter changes** | None yet. These endpoints back the customer's "Pay with M-Pesa" screen and the vendor and rider wallet screens. |

## Endpoints

| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/payments/mpesa/stk-push` | customer, **Idempotency-Key** | `{orderId, phone?}` sends the PIN prompt. `phone` lets someone else's M-Pesa pay; it defaults to the account phone |
| GET | `/payments/:id` | customer | Status. The app polls this while the prompt is open; it also asks M-Pesa directly when the callback is slow |
| POST | `/payments/mpesa/callback/:token` | Safaricom | STK result. Public, but the **secret token** in the URL (and an optional IP allow-list) is required. A wrong token returns 404 and records a HIGH security event |
| POST | `/payments/mpesa/b2c-result/:token` · `/b2c-timeout/:token` | Safaricom | Payout results for refunds and withdrawals |
| GET | `/wallets/me` | vendor, rider | Balance, the amount already being withdrawn, the available amount, earnings (today, 7 days, all time) and ledger entries |
| GET | `/wallets/me/withdrawals` | vendor, rider | Withdrawal history |
| POST | `/wallets/me/withdrawals` | vendor, rider, **Idempotency-Key** | `{amountCents}` is paid to the account's **own registered phone** only |
| GET | `/admin/finance/summary?from&to` | `transactions.view` | Income by kind, what is owed to vendors and riders, system account balances, and items needing attention |
| GET | `/admin/finance/transactions` | `transactions.view` | The ledger. Filters: type, wallet type, owner, order number or reference, dates |
| GET | `/admin/finance/transactions/export` | `transactions.view` + `reports.export` | The same as CSV (up to 50,000 rows; **audited**; protected against spreadsheet formula injection) |
| GET | `/admin/finance/payments` · `/payments/:id` | `transactions.view` | Payments; the detail view shows callback outcomes (the payer's number stays masked) and refunds |
| POST | `/admin/finance/payments/:id/reconcile` | `transactions.view` | Asks M-Pesa for the latest state now |
| GET | `/admin/finance/refunds` | `transactions.view` | Refund queue |
| POST | `/admin/finance/refunds` | `refunds.issue` | `{paymentId, amountCents, reason}` creates a manual refund (**audited**) |
| POST | `/admin/finance/refunds/:id/retry` | `refunds.issue` | Re-sends a failed refund payout (**audited**) |
| GET | `/admin/finance/withdrawals?status=` | `transactions.view` | Withdrawals; those awaiting approval are listed first |
| POST | `/admin/finance/withdrawals/:id/approve` · `/reject` | `withdrawals.approve` | `{note?}` / `{reason}` (**audited**; the owner is notified) |
| POST | `/dev/orders/:id/simulate-payment` | **development only** | Now runs the real flow (STK push, callback, verification and ledger) against the simulated M-Pesa |

## How a payment is confirmed

1. **STK push.** The order must be `PENDING_PAYMENT` and inside its payment window. Only one prompt can be in flight per order; this is enforced by the database. The payment window is extended to at least 3 minutes so the customer has time to enter their PIN.
2. **Callback.** Safaricom posts the result to our secret URL, and the raw body is stored as evidence before anything else happens.
   - **Failure** (cancelled, insufficient balance, timeout): the payment is FAILED and the order keeps waiting, so the customer can try again.
   - **Success**: the amount must match the order exactly. A mismatch records a HIGH security event and confirms nothing.
3. **Verification.** We then ask M-Pesa directly (STK Query). The order is marked paid only if M-Pesa's own record says success. A forged "success" body therefore cannot pay for an order (a test checks this).
4. **Lost callbacks.** A job every 15 seconds queries payments that are still waiting. A prompt nobody answered is failed 2 minutes after the window closes.
5. **Late money.** If the money arrives after the order expired or was cancelled, it is still recorded and a full refund is created automatically.

## Where the money goes (double-entry ledger)

Every movement is one balanced journal, checked both in code and by the database at commit. All amounts are integer cents.

| Event | Debit | Credit |
|---|---|---|
| Customer pays | PAYMENT_CLEARING | **ORDER_ESCROW** |
| Order delivered (settlement, in the same transaction as the delivery) | ORDER_ESCROW | each vendor's wallet (items − commission), PLATFORM_REVENUE (commission), the rider's wallet (rider share of the delivery fee), PLATFORM_REVENUE (rest of the delivery fee + service fee) |
| Refund owed | ORDER_ESCROW (or PLATFORM_REVENUE after settlement) | CUSTOMER_REFUNDS |
| Refund paid to M-Pesa | CUSTOMER_REFUNDS | PAYMENT_CLEARING |
| Withdrawal paid | vendor/rider wallet | PAYMENT_CLEARING |

- Settlement uses the commission rate, rider share and fees **stored on the order at checkout**. Changing a setting later never changes past orders (a test changes the commission mid-delivery to prove it).
- Every amount earned also gets an immutable `commissions` row: VENDOR_COMMISSION per shop, RIDER_SHARE, PLATFORM_DELIVERY_SHARE and SERVICE_FEE. Each row links to the settings version that produced it, when one exists.
- Settling is idempotent (`orders.settled_at`).

## Refunds

- **A shop declines or times out** after payment: its items are refunded (`PART`). The rest of the order goes ahead.
- **The whole paid order is cancelled**: every shop part is refunded, plus the delivery and service fees (`FEES`). Once everything is paid back, the order becomes `REFUNDED`.
- **Manual** (admin): only for orders that are no longer in progress; while in progress, the order or the shop part is cancelled instead and the refund then happens automatically.
  - The refund can never exceed what is left of the payment.
  - Before settlement it comes out of the order's escrow.
  - After settlement **AfriCart pays it from its revenue**. Vendor and rider earnings already credited are **not** clawed back automatically. Recovering money from a vendor is a dispute decision. **Confirmed by the owner (Phase 15).**
- Jobs every 30 seconds create the refunds that are due and pay them to the M-Pesa number that paid. A failed payout alerts finance admins, who can retry it.

## Withdrawals

- Whole shillings only, at least `withdrawals.min_cents` (KES 100), and never more than the available balance (balance minus withdrawals already in progress). A row lock stops two requests spending the same money.
- Up to `withdrawals.auto_approve_max_cents` (KES 5,000) is approved automatically. Larger amounts wait for an admin with `withdrawals.approve`.
- **Paid only to the account's own registered phone.** A stolen session cannot redirect earnings; a request body containing a phone number is rejected.
- **Decided (by the owner, Phase 13):** a suspended vendor or rider **can still withdraw** what they have already earned. Suspension stops new orders or deliveries, not access to earned money. (A whole-account suspension blocks sign-in completely, which also pauses withdrawals; it is meant for fraud investigations.)
- A B2C "queue timeout" does **not** fail the withdrawal, because the money may still arrive. Finance is alerted to check the M-Pesa portal first.

## Simulated M-Pesa (development and tests)

`PAYMENT_PROVIDER=simulated` (the default). The outcome depends on the **last four digits** of the paying phone:

| Ends in | Result |
|---|---|
| `0001` | Customer cancels (1032) |
| `0002` | Insufficient balance (1); payouts to this number also fail |
| `0003` | Prompt times out (1037) |
| `0009` | Never answered (stays pending until reconciliation gives up) |
| anything else | Success |

No callback is sent in development. The app's status poll (or the 15-second job) asks the simulator and confirms the payment, which exercises the lost-callback path.

## Going live with real M-Pesa (later, Phase 18)

1. Create an app on the [Safaricom Daraja portal](https://developer.safaricom.co.ke), then fill the `MPESA_*` values in `backend/.env` (never commit them).
2. Set `PUBLIC_API_BASE_URL` to the public HTTPS address of the API, and `MPESA_CALLBACK_TOKEN` to a long random value (already generated in your `.env`).
3. Optionally list Safaricom's callback IPs in `MPESA_CALLBACK_IPS`.
4. Set `PAYMENT_PROVIDER=mpesa`.

## Tests

`tests/payments.test.js` adds 23 tests:

- verified confirmation, the escrow amounts and idempotent retries
- the three failure codes, followed by a successful retry
- forged-token callbacks and callbacks claiming a success M-Pesa never confirmed
- an amount mismatch, a lost callback and an unanswered prompt
- late payment refunded
- settlement amounts with a commission change mid-order
- part, full and failed/retried refunds
- withdrawal rules, auto-approval, own-phone-only payouts, admin approve/reject with audit, and B2C results and timeouts
- ledger and CSV export (audited, formula-safe), and manual refund funding
- the whole ledger staying balanced

The delivery tests now pay through the real payment flow too. **Total: 233 passing.**

```powershell
cd backend
npm test
```

## Try it

`backend/requests/payments.http` covers paying an order and reading the wallet as a vendor.
