# Mobile 4: phone notifications (push)

| | |
|---|---|
| **Goal** | New orders reach sellers and delivery requests reach riders with the app closed (spec Section 33). Customers hear about their orders. |
| **Apps** | All three, through `africart_core` (`src/push/`). |
| **API changes** | No new endpoints. The push sender now picks an Android channel by urgency, gives delivery requests a time-to-live, and skips requests that expired before sending. A delivery request's notification data now includes `expiresAt`. |
| **Business rules** | Unchanged. |
| **Setup needed** | A Firebase project: see **"Turn on phone notifications"** in [mobile/README.md](../../mobile/README.md). Until then everything works as before, with notifications arriving only while the app is open. |
| **Tests** | Backend 417 (2 new). Rider 13 (6 new), vendor 6 (1 new), customer 7 (1 new), shared package 11. |

## How it works

1. **The ask.** The phone is registered only after the person agrees:
   - Each app's home screen shows a short card saying what they would miss. *Turn on* shows the phone's own prompt; *Not now* hides the card.
   - Nothing is asked at sign-in. A phone that already allows notifications registers silently.
   - If the person said no, the card says how to change it in the phone settings.
2. **Registration.** The phone's Firebase token goes to the existing `POST /users/me/device-tokens`, for this app only, and again whenever Firebase rotates it. A seller's notifications never reach the same person's customer app.
3. **Sending (API).** Notifications already queue in the database. A job sends them every 5 seconds, retries failures, and deletes tokens of uninstalled apps. New:
   - **Urgent channel** for `DELIVERY_OFFER`, `DELIVERY_ASSIGNED`, `DELIVERY_REASSIGNED`, `PICKUP_REMINDER` and `NEW_ORDER`: sound and heads-up banner on Android, time-sensitive on iPhone. Named per app: *Delivery requests*, *New orders*, *Important updates*. Everything else goes to *Updates*.
   - **Expiry:** a delivery request carries `expiresAt`. If the queue reaches it late, it is skipped (recorded as `SKIPPED: Expired before sending`). Otherwise Firebase is told to drop it if the phone cannot be reached in time (`android.ttl`, `apns-expiration`). A rider never rings for a request that has gone to someone else.
4. **App open.** Phones show nothing by themselves for a message that arrives while the app is open. The live connection already updates the screens, so only urgent messages are shown, so they still ring.
5. **Tapping a notification** opens the right screen:
   - **Rider:** a request opens the dashboard; anything with a delivery opens the delivery; payouts open earnings.
   - **Seller:** an order opens that order; payouts open earnings.
   - **Customer:** opens the order.

   This works whether the app was in the background or closed. A tap that starts the app waits until the session is restored.
6. **Signing out** first removes this phone from the account (`DELETE /users/me/device-tokens`), so the next person using the phone does not receive the previous account's notifications.

## Keys stay out of the code

- **Phone config files:** `google-services.json` and `GoogleService-Info.plist` are git-ignored.
  - Android applies the Google services plugin **only when the file exists**, so builds without it still work, with push off.
  - Web builds never start Firebase. They are only for testing.
- **The API's sending key** is a service-account file outside the repository: `FIREBASE_SERVICE_ACCOUNT_PATH`, or a Docker secret in production. It was already handled this way.

## Bug found and fixed

| Bug | Effect | Fix |
|---|---|---|
| Sign-out called the push service, which itself watches the sign-in state: a circular dependency | Signing out would have thrown in every app once push was added (caught by the new sign-out test) | Sign-in now accepts "before sign-out" steps that other parts register. Push registers its own, so sign-in does not depend on push |

## Checked

- **Backend:**
  - Urgent versus normal channel.
  - A request's time-to-live is at most the offer's remaining time.
  - An expired request is not sent.
  - A real delivery request carries the same expiry as the offer.
- **Apps (widget tests, with a fake phone notification system):**
  - The card comes before the phone's prompt, and the phone registers after "Turn on".
  - A phone that already allows notifications registers without asking.
  - No card in a build without Firebase.
  - With the app open, a request rings but an earnings update does not.
  - Tapping opens the delivery, the seller's order, or the customer's order.
  - Sign-out removes the phone **before** ending the session.

## Not verified yet

- **Real delivery through Firebase to a phone.** That needs the Firebase project and a phone, so try step 5 of the setup guide.
- **iPhone.** That needs a Mac, an Apple Developer account and an APNs key.
