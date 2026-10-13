# PHASE 15 — Notifications and Real-time

| | |
|---|---|
| **Current phase** | 15 of 18 |
| **Goal** | Push notifications (Section 33), an in-app inbox for every app, and live updates (Section 36): order status, rider assignment, vendor order updates, delivery updates and the rider's position, without wasting battery or data. |
| **Database changes** | Migration `0020_push_and_realtime.sql` adds to `notifications`: `app` (which app it belongs to), `push_status`, `push_attempts` and `push_error` (the push outbox). It also adds once-only markers for "rider approaching", "rider nearby" and "pickup reminder". New settings: `delivery.arriving_alert_meters` (500), `delivery.pickup_reminder_minutes` (10), `notifications.push_max_attempts` (5). |
| **New configuration** | `PUSH_PROVIDER` (`log` in development, `fcm` in production), `FIREBASE_SERVICE_ACCOUNT_PATH`, `REDIS_URL` (optional; needed only with more than one API server). Dashboard: `VITE_REALTIME_URL` (production only). |
| **Dashboard** | Notification bell with unread count, pop-ups for new notifications, a "live" indicator, and pages that update by themselves. The delivery page follows the rider's position live. |
| **Owner decisions recorded** | Refunds after delivery are paid by AfriCart (Phase 10); the 30-day rating window stays (Phase 11). |

## How a notification travels

```text
Something happens (e.g. a shop accepts)            same database transaction
   └─ notification row written  ─────────────────────────────┘
         │ after COMMIT (never for a change that was rolled back)
         ├─► open apps: live "notification:new" (instant)
         ├─► in-app inbox: GET /notifications
         └─► push job (every 5 s): Firebase Cloud Messaging → phones
                   outcome stored: SENT / NO_DEVICE / FAILED (retried up to 5 times)
                   phones Firebase reports as uninstalled are forgotten
```

- **Right app:** a notification can target one app, so a vendor's "New order" never shows in the same person's customer app, and its push goes only to phones signed in to the vendor app.
- **Admins:** alerts go to every admin holding the relevant permission (e.g. `vendors.approve` for a new registration).

## Notifications (Section 33)

| Who | Notifications |
|---|---|
| Customer | Payment received, order confirmed, a shop declined (refund), rider assigned, rider arrived at a shop, order collected / everything collected, out for delivery, **rider nearby** *(new)*, rider arrived, delivered (rate it), refunds |
| Vendor | **New order**, order cancelled, **rider approaching** *(new)*, rider arrived, order delivered, earnings added, withdrawals, ratings, approval / suspension |
| Rider | **New delivery offer**, assigned or reassigned, **pickup reminder** *(new: a shop has been ready 10+ minutes)*, **customer location** *(new: the drop-off address is now in the app)*, delivery cancelled, earnings, withdrawals |
| Admin | New vendor / rider registration, shop move requests, no rider available, refund failed, payout timeout, withdrawals to approve, reviews to moderate |

"Rider approaching" (to each shop) and "Rider nearby" (to the customer) are sent **once each**, when the rider's reported position comes within 500 m (a setting).

## Live updates (Section 36)

Clients connect to `/socket.io` with their access token. The token is checked exactly like an API request. Every 60 seconds each live connection's session is re-checked, so signing out, a suspension or a deactivated admin also ends the live connection.

| Room | Who | Events |
|---|---|---|
| `user:{id}` / `user:{id}:{app}` | that person | `notification:new` |
| `order:{id}` | the customer, the order's rider, admins with `orders.view` | `order:status` (order, each shop, delivery), `rider:location` |
| `order:{id}:shops` + `part:{orderVendorId}` | the order's shops | order and delivery status, their **own** part's status, `rider:location` |
| `admin:ops` | admins with `orders.monitor` | `ops:order` (every status change) |

- **Who may watch an order is decided by the server.** A client asks with `subscribe {orderId}`; strangers are refused.
- **Privacy:** a shop never sees another shop's part of a multi-shop order, and customers' addresses are never sent in live events.
- **Battery and data:** riders report their position every 15 s on a delivery and every 60 s when idle (settings from Phase 6), in batches, rate-limited. The server sends only the latest point. Apps receive events only for the orders they are viewing.
- **More than one server:** set `REDIS_URL`, and events reach clients connected to any API server.

## API

| Method | Path | Who |
|---|---|---|
| GET | `/notifications?unreadOnly=&page&limit` | any signed-in app (its own notifications + unread count) |
| POST | `/notifications/read` `{ids}` · `/notifications/read-all` | any signed-in app |
| POST · DELETE | `/users/me/device-tokens` `{token, platform}` (Phase 4) | apps registering a phone for push |
| WS | `/socket.io` (`auth: {token}`), messages `subscribe` / `unsubscribe` `{orderId}` | any signed-in app |

## Going live with push (Phase 18)

1. Create a Firebase project and add the Android and iOS apps (the Flutter apps register their FCM token at sign-in).
2. Firebase console → Project settings → Service accounts → "Generate new private key". Save the JSON **outside the project folder**; never commit it.
3. In `backend/.env`: `PUSH_PROVIDER=fcm` and `FIREBASE_SERVICE_ACCOUNT_PATH=C:\secrets\africart-firebase.json`.

## Tests

`tests/realtime.test.js` adds 11 tests:
- a valid token is required; signing out ends the live connection
- only the people involved can watch an order; status changes stream live; a shop never sees another shop's part; admins get the operations feed
- a rolled-back change is never announced
- the rider's position is shared, and the shop and customer are told **once** when the rider is close
- pickup reminders are sent once
- each app's inbox and unread count; marking as read; someone else's notification cannot be marked
- pushes go to the right phones; people without phones are recorded; uninstalled phones are forgotten; a vendor push never reaches the same person's customer-app phone

**Total: 331 passing.** Also checked in Microsoft Edge: with an order page open, a shop accepting the order updated the page and timeline by itself, and a shop's move request appeared as a pop-up and in the bell, all without reloading.
