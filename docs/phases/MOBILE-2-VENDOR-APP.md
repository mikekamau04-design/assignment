# Mobile 2 — The vendor app

| | |
|---|---|
| **Goal** | Spec Section 39 (vendor): login, register, verification, dashboard, active/inactive, shop profile, products (add, edit), orders and order details, earnings, transactions, notifications, profile. |
| **App** | `mobile/vendor_app`, ID `com.africart.vendor`, shown as "AfriCart Seller". |
| **API changes** | None. |
| **Business rules** | Unchanged. The app only shows what the API allows (e.g. a pending vendor cannot open the shop; the location is locked after approval). |
| **Tests** | 5 widget tests. Also checked end to end in Edge against the local API (below). Shared package: 11, customer app: 6, all still passing. |

## Screens

| Spec | Where |
|---|---|
| Login, verification | Shared screens from `africart_core` (also used by the customer app) |
| Register | `features/auth/register_screen.dart`, in three steps: **you** (name, email, M-Pesa phone, password, National ID, KRA PIN), **your shop** (name, checked for availability; category; description; location pinned with the phone **inside the shop**, after an explanation; address), **documents** (both sides of the ID, permit and logo optional, Terms) |
| Dashboard, active/inactive | `features/home/dashboard_screen.dart`: approval banner (pending / not approved with the reason / suspended), the **open switch** (only once approved; explains when outside opening hours), new orders, earned today, rating, orders waiting for a decision |
| Orders, order details | `features/orders/*`: tabs by stage, a countdown to the acceptance deadline, accept or decline (the reason is shown to the customer), preparing, ready. The rider's name, vehicle and phone, and the **pickup code** to give the rider. Items with AfriCart's commission and "you receive". The customer's exact address is never shown |
| Products, add, edit | `features/products/*`: status filters (on sale, waiting for review, hidden, out of stock, suspended), search, AfriCart's moderation reason. Price in **whole shillings**, stock, category and subcategory, SKU. Photos from camera or gallery. Hide/show, delete |
| Earnings, transactions | `features/earnings/earnings_screen.dart`: available balance, today / 7 days / all time, **withdraw to the registered M-Pesa number** (minimum and balance checked), transactions and withdrawals |
| Shop profile | `features/account/shop_screen.dart`: logo and banner, description, phone, **opening hours** (Nairobi time, past midnight allowed), location update before approval or a **move request** after it |
| Notifications, profile | Shared inbox (a new-order notification opens the order), reviews (report a review), application and documents (resubmit after a rejection), change password, sign out |

## Shared package additions

The pieces every app needs moved into `africart_core`, so the rider app reuses them as-is:
- sign-in, email verification, forgot password and change password screens
- the account actions (codes, passwords, profile, deleting the account)
- form widgets
- location handling (explanation sheet, GPS, counties, "is this in Kenya")
- the notification inbox
- the logo and splash screen
- a testing library: a fake API that answers like the real one, including refusing pages over 50 items, as the API does

## How it was checked

- **Widget tests:**
  - the dashboard
  - a pending application cannot open the shop
  - accepting an order shows the pickup code
  - declining needs a reason
  - a new product is sent in cents, whole shillings only
- **End to end in Microsoft Edge** (web build, real API, demo data):
  - Sign in as the demo grocer.
  - A customer orders and pays through the API, and the order appears on the dashboard **by itself** with its countdown.
  - Open it and accept (KES 240 − 10% = KES 216).
  - Mark it ready.
  - Add a product, upload its photo through the browser's file picker, and see it in the list as "Waiting for review".
  - Look at the earnings and shop profile screens.
- **Registration end to end:** all three steps, the location pinned from the (emulated) phone position, both ID photos uploaded. The account lands on "Your application is being reviewed" with the shop switch locked.

## Bugs found and fixed

| Bug | Effect | Fix |
|---|---|---|
| The products list asked for 100 items a page; the API allows 50 | A real vendor would have seen an error instead of their products. The widget test missed it because its fake API had no limits | 50 per page. The shared fake API now refuses more than 50, like the server, so any app that asks for too much fails its tests |
| A status chip and a long countdown on one row | The order card overflowed on narrow phones | They wrap onto two lines; long waits read "1 h 5 min" |
| No word about the pickup code after accepting | The vendor could wonder where the code was | "Finding a rider: the pickup code appears when a rider takes the delivery" (the API creates it at assignment) |
| Suggested opening hours looked like saved ones | A shop with no saved hours seemed to have 08:00–18:00 | A note says no hours are saved, so the shop takes orders whenever the switch is on |
| The web build loaded Flutter's engine from Google's servers | On a slow connection the app sometimes stayed blank | Web builds use `--no-web-resources-cdn` (the engine is served from the build itself) |

## Known and accepted

- **Same as the customer app:**
  - The harmless Flutter web focus message (web only).
  - Phone push notifications need the Firebase project. New-order alerts already arrive live while the app is open.
- **Shop themes:** added later in [MOBILE-5](MOBILE-5-SHOP-COLOURS.md).
- **Android emulator run:** still needs the Android SDK Command-line Tools and `flutter doctor --android-licenses` (see MOBILE-1).

## Later change

The earnings screen, wallet, ratings screen and pickers later moved into `africart_core`, to be shared with the rider app ([MOBILE-3](MOBILE-3-RIDER-APP.md)). The vendor app's behaviour is unchanged and its tests still pass.

## Next (done in MOBILE-3)

The rider app:
- online and offline, live location (every 15 s on a delivery, every 60 s when idle)
- delivery offers
- several pickups, with a code at each shop
- navigation, the customer's PIN at hand-over
- delivery history and earnings
