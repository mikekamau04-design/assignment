# Mobile 3: the rider app

| | |
|---|---|
| **Goal** | Spec Section 39 (rider): login, register, verification, dashboard, online/offline, delivery requests, current delivery, pickup stops, navigation, customer delivery, delivery history, earnings, profile, notifications. |
| **App** | `mobile/rider_app`, ID `com.africart.rider`, shown as "AfriCart Rider". |
| **API changes** | One new field: the rider's current delivery now includes `orderId`, so the app can follow that order's live updates. Nothing else changed, including what the rider is allowed to see. Backend tests (415), OpenAPI and recorded examples are updated. |
| **Business rules** | Unchanged. The app only offers the next step the API allows. |
| **Tests** | 7 widget tests. Checked end to end in Edge against the local API (below). Shared package 11, customer 6, vendor 5: all still passing. |

## Screens

| Spec | Where |
|---|---|
| Login, verification | Shared screens from `africart_core` |
| Register | `features/auth/register_screen.dart`, in three steps. **You:** name, email, M-Pesa phone, password, National ID. **Vehicle and area:** motorbike, bicycle, tuk-tuk, car or van; number plate and driving licence, which bicycles skip; make and colour; the working county set from the GPS after an explanation. **Documents:** a photo of the face taken with the front camera, both sides of the ID, the licence, with logbook and insurance optional. Then two consents: location sharing while online, and the Terms |
| Dashboard, online/offline | `features/home/dashboard_screen.dart`. A verification banner: being checked, not approved with the reason, suspended (withdrawals still allowed), or inactive. The **online switch** works only once verified, and is locked during a delivery. Location sharing status ("every 60 s · last sent 12:28") or a warning if the location is off. Today's earnings and rating |
| Delivery requests | `OfferCard` on the dashboard. Shows the pay, trip length, distance to the first shop, every shop, and the **area only** (never the address), with a countdown. Accept or decline |
| Current delivery, pickup stops, navigation, customer delivery | `features/delivery/delivery_screen.dart`. The steps, in the order the API enforces: *Start → I have arrived → (wait for "Ready") → the shop's 4-digit pickup code*, for each shop. Then **the customer's address, note and phone appear**: *Start the delivery → I have arrived (the customer is told) → the customer's 4-digit PIN*. "Directions" opens the maps app (bicycle or driving route); "Call" dials the shop or customer. The ⋮ menu offers *Hand back* (only before the first shop, with a reason) or *Could not deliver* (on the way to the customer, with a reason) |
| Delivery history | `features/history/history_screen.dart`: delivered or not, date, distance, earnings, with totals |
| Earnings | The shared `EarningsScreen`: balance, today / 7 days / all time, withdraw to M-Pesa, transactions and withdrawals |
| Profile, notifications | Account (photo, vehicle, status), vehicle (make and colour editable; type, plate and licence are verified, so changes go through support), ratings (report a review), verification and documents (send new ones), change password. Signing out goes offline first. Shared inbox: a request notification opens the dashboard, delivery notifications open the delivery |

## Location: only while online, and visibly

`lib/data/location_reporter.dart`:
- **Offline:** the location is never read or sent.
- **Online:** a point every 60 s. **On a delivery:** every 15 s. The API sends the interval with every reply, and the app follows it.
- **Explanation first:** before going online, the app explains what it shares and why, and only then does the phone ask, and only if it has not been allowed already.
- **Android:** sharing runs as a foreground service with a permanent notification ("You are online: AfriCart Rider is sharing your location"). It keeps working with the phone in a pocket and the rider can always see it. The app does **not** ask for "allow all the time" access.
- **iPhone:** the blue location indicator shows while sharing.
- **Bad signal:** points that cannot be sent are kept (up to 20, the API's batch limit) and sent together later. Points older than 9 minutes are dropped, since the API refuses anything over 10 minutes old. Unknown heading or speed is left out rather than sent as −1.
- **Turned offline by the API** (an admin, or another phone): the app stops sharing and shows the real state.

## Shared package changes

Moved into `africart_core` so the vendor and rider apps use one copy:
- the wallet (models, providers, withdraw) and the earnings screen
- the ratings screen, with reporting
- the photo and document pickers

The vendor app now uses these and its tests still pass.

The shared location explanation sheet now fits its content and scrolls (see bugs).

## How it was checked

- **Widget tests:**
  - A rider being verified cannot go online.
  - Going online shows the explanation **before** the phone's prompt and sends the first point at once; nothing is sent while offline.
  - A request shows the pay and area but not the address, and can be accepted.
  - A wrong pickup code is refused; the right one is accepted.
  - An unready shop blocks collecting, and the page re-checks by itself.
  - After collecting, the address appears and the customer's PIN completes the delivery, then it goes home.
  - Handing back needs a reason of at least 5 characters.
- **End to end in Microsoft Edge** (web build, real API, demo data):
  1. Sign in as the demo rider.
  2. Go online: the explanation, then the browser's permission prompt; "Sharing your location every 60 s".
  3. A customer orders and the shop accepts (through the API). The request appears in the app **by itself**: KES 99.20, first shop 100 m away, area "Nairobi".
  4. Accept, start, arrive. "The shop has not marked the order ready yet".
  5. The shop marks it ready (API), and the page updates **by itself**.
  6. A wrong code is refused (422) and the right code is accepted.
  7. The address appears. Start, arrive, and the customer is told.
  8. The customer's tracking shows the rider's live position.
  9. Enter the PIN from the customer's tracking: "Delivered. Well done!" Back home, still online.
  10. History and earnings show the delivery.
  11. Go offline.
- **Registration end to end:** all three steps, the county pinned from the (emulated) phone position in Kisumu, a camera photo and three documents uploaded. The account lands on "Your documents are being checked".

## Bugs found and fixed

| Bug | Effect | Fix |
|---|---|---|
| The rider was never told when a shop marked its part ready: the API sends this on the order's live channel, but the rider's delivery view had no order ID to join it with | A rider waiting at the shop saw "not ready" until they refreshed by hand | The API includes `orderId`, and the app joins that order's live updates. While waiting at a shop, it also re-checks every 20 s in case the network dropped an update |
| After entering the customer's PIN, the success message's "Done" did nothing: completing removed the card that held the navigation | The rider was left on "No delivery in progress" | The navigation is captured before the call. The same fix applies to *Hand back* and *Could not deliver*, which have the same trap |
| The shared location explanation sheet overflowed with a longer message (a sheet is capped at about half the screen) | On a small phone the end of the text and the "Continue" button were cut off (customer, vendor and rider apps) | The sheet sizes to its content and scrolls |
| A message at the bottom covered the next step's button at the end of the delivery page | The rider had to wait for it to close | Extra space at the end of the page, so the button scrolls clear |
| "Delivered" was shown twice (dialog and bottom message), and the bottom message followed the rider to the next pages | Noise | The dialog alone |

## Known and accepted

- **Same as the other apps:**
  - The harmless Flutter web focus message (web only).
  - Phone push notifications need the Firebase project. Requests already arrive live while the app is open, and the app also checks every 15 s while online.
- **No sound or vibration for a new request yet.** It needs push notifications (above) to work with the app in the background. Until then, riders keep the app open while online, as the dashboard says.
- **Navigation opens Google Maps** (or the phone's maps app) rather than an in-app map, so no Maps key is needed in the rider app.
- **Android emulator run:** still needs the Android SDK Command-line Tools and `flutter doctor --android-licenses` (see MOBILE-1).

## All three apps are now built

What's left is release work:
- the Firebase project for phone push notifications (all three apps)
- store listings and signing keys
- running on real Android phones
