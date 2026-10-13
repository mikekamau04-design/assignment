# Mobile 1 — Shared core and the customer app

| | |
|---|---|
| **Goal** | Spec Section 39: the customer Flutter app with every listed screen, on a shared package the vendor and rider apps will reuse. Section 50: modern UI with loading, empty and error states, form validation and confirmation dialogs. Sections 7 and 32: registration and careful location handling. |
| **Built on** | Flutter 3.47.6 (Dart 3.13), Riverpod 3, go_router 18, Dio 5, flutter_secure_storage 11, socket_io_client 3, geolocator 14, google_maps_flutter. |
| **API changes** | None. The app uses the documented API (`docs/openapi.json`). |
| **Business rules** | Unchanged. The app enforces nothing on its own that the API does not. |
| **Tests** | `africart_core`: 11. `customer_app`: 6 widget tests. Also run end to end in Edge against the local API (below). |

## Folders

```text
mobile/
├── packages/africart_core/     shared by all three apps
│   └── lib/src/
│       ├── api/                ApiClient (envelope, errors, one shared token refresh), ApiException
│       ├── auth/               session (restore, sign in, sign out), secure token storage
│       ├── models/             typed models read from the real API responses
│       ├── realtime/           live connection (order status, rider position, notifications)
│       ├── theme/              AfriCart colours and Material 3 theme
│       ├── widgets/            status chips, product/shop cards, loading/empty/error views…
│       ├── format.dart         KES from cents, Nairobi time
│       └── validation.dart     the API's own rules (Kenyan phones, passwords, names)
└── customer_app/lib/
    ├── data/                   catalogue, cart, addresses, orders and payments, account
    └── features/               auth, home, catalog, cart, checkout, orders, account
```

## Screens (Section 39)

| Spec | Where |
|---|---|
| Splash, Login, Register, Email verification | `features/splash_screen.dart`, `features/auth/*`. Also: forgot or reset password |
| Home | `features/home/home_screen.dart`: delivery-location picker, county-targeted adverts, categories, shops within 50 km |
| Categories, Search | `features/catalog/search_screen.dart` (products and shops, sort), `category_screen.dart` (subcategory filters) |
| Vendor page | `features/catalog/shop_screen.dart`: the shop's own colours, products, opening hours, reviews |
| Product details | `features/catalog/product_screen.dart` |
| Cart | `features/cart/cart_screen.dart`: grouped by shop, live issues (closed, out of stock, too far) |
| Checkout, Payment | `features/checkout/*`: address, price breakdown, idempotent "Place order", M-Pesa STK Push |
| Order tracking, Rider tracking | `features/orders/order_screen.dart` (live status, progress, shops, timeline, cancel), `track_screen.dart` (rider, ETA, map, delivery PIN) |
| Order history | `features/orders/orders_screen.dart` |
| Profile, Addresses | `features/account/*`: edit profile, change password, addresses, delete account (Data Protection Act) |
| Notifications | `features/account/notifications_screen.dart`: inbox, live unread badge |
| Ratings/reviews | `features/orders/rate_order_screen.dart`: shops and rider, within the rating window |

## Security and privacy

- **No secrets in the app.** The API address comes from `--dart-define=API_BASE_URL`. The Maps key goes in git-ignored `android/local.properties`. Release signing uses git-ignored `android/key.properties`.
- **Tokens.** The refresh token is kept only in the Keystore/Keychain; the access token only in memory. Plain HTTP is allowed in debug builds only, so the app can reach your computer.
- **Location.** An explanation always comes before the phone's permission prompt. Location is used only to search near the customer and to place an address pin. The app warns that only the delivering rider sees the pin.
- **Payments.** The app never decides a payment succeeded. It waits for the server, which verifies with M-Pesa.

## How it was checked

- **Widget tests** (fake API):
  - sign-in errors, and no request while the form is invalid
  - registration validation matching the API
  - shops near the default address
  - cart problems blocking checkout
  - unverified email blocking checkout
  - checkout sending one `Idempotency-Key`, then opening the M-Pesa screen
- **End to end in Microsoft Edge** (web build, real local API, demo data, the phone location emulated in Nairobi CBD): register → verify the email with the emailed code → add an address with "Use my location" → shops 400 m to 13 km away → shop → product → cart → checkout (KES 60 + KES 114 delivery) → M-Pesa prompt → confirmed by the (simulated) M-Pesa → order shows **Paid**. The demo vendor then accepted the order through the API, and the open order screen changed to **Shops accepted your order** by itself over the live connection.

## Bugs found and fixed while testing

| Bug | Effect | Fix |
|---|---|---|
| A parameter named like the field (`accessToken = accessToken`) | After sign-in the app forgot its access token. Every first request failed and silently refreshed (an extra round trip and token rotation), and the live connection was refused, so **no live updates** | Assign the field. Lint `no_self_assignments` is now on, and a test checks the token is used straight after sign-in |
| The live connection gave up after one refused handshake | One bad moment left the app without live updates until restarted | It refreshes the token and retries, up to twice |
| Forms were lazily built lists | Fields scrolled out of view were not validated before sending | Forms build every field |
| The order screen after payment showed the cached "Waiting for payment" | The customer saw a stale state after paying | The order is reloaded when payment succeeds (and only once) |
| The email-code box and search boxes had a hint but no label | Screen readers could not say what they were for | Labels added |
| The README said to call the dev payment endpoint | That endpoint conflicts with a prompt the app already started | In development the simulated M-Pesa confirms by itself in about 30 s. The README now says so, with the test numbers for failures |

## Known and accepted

- **Flutter web only:** when the browser window's focus changes, Flutter logs "Null check operator used on a null value" from its own focus code (`FocusScopeNode.rect` → `getTransformTo`). It affects nothing on screen. Android and iOS, the real targets, have no browser focus events.
- **Not yet in the app:**
  - **Phone push notifications:** they need the Firebase project. Notifications already arrive live and in the inbox while the app is open.
  - **A map picker for addresses:** today the pin comes from the phone's location at the address.
  - **The map itself:** it needs a Google Maps key (`--dart-define=MAPS_ENABLED=true`). Without one, rider tracking shows a card with a link to open the position in Maps.
- **Android emulator run:** Flutter is installed, but `flutter doctor` still needs the Android SDK Command-line Tools (Android Studio → SDK Manager → SDK Tools) and `flutter doctor --android-licenses`.

## Next

The vendor app (dashboard, open/closed, products with photos, orders and pickup codes, earnings and withdrawals), then the rider app (online/offline, offers, multi-stop pickups, navigation, delivery PIN, earnings). Both reuse `africart_core`.
