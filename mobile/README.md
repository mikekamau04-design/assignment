# AfriCart Mobile Apps (Flutter)

| Folder | App ID | State |
|---|---|---|
| `packages/africart_core` | shared package | ✅ API client and session, models, live updates, theme, widgets, shared sign-in/account/earnings/ratings screens, pickers, fake API for tests (11 tests) |
| `customer_app` | `com.africart.customer` | ✅ every screen in spec Section 39 (6 widget tests, checked end to end in Edge) |
| `vendor_app` | `com.africart.vendor` ("AfriCart Seller") | ✅ every vendor screen in spec Section 39 (5 widget tests, checked end to end in Edge) |
| `rider_app` | `com.africart.rider` ("AfriCart Rider") | ✅ every rider screen in spec Section 39 (7 widget tests, checked end to end in Edge) |

## Rules for all three apps

- **No secrets in Dart code.** The API address comes from `--dart-define=API_BASE_URL=...`. Maps use OpenStreetMap, which needs no key.
- Refresh tokens are kept only in `flutter_secure_storage` (Android Keystore / iOS Keychain). Access tokens stay in memory.
- Location is requested only when a feature needs it, after an explanation screen that comes **before** the operating system's prompt.
- Shared widgets, theme and API code live in `africart_core`. They are never copy-pasted between apps.
- Form checks mirror the API's rules exactly. The API still checks everything.

## Run an app

Start the API first (see the main README). Then, in the app's folder (`customer_app`, `vendor_app`, `rider_app`):

```powershell
cd mobile\customer_app
flutter pub get

# Android emulator (reaches your computer's localhost as 10.0.2.2, which is the default)
flutter run

# A real phone on the same Wi-Fi: use your computer's address (ipconfig shows it)
flutter run --dart-define=API_BASE_URL=http://192.168.1.20:4000

# In a browser (for a quick look). Add http://localhost:8090 to CORS_ORIGINS in backend/.env first.
flutter run -d edge --web-port 8090

# A web build to serve yourself. --no-web-resources-cdn bundles Flutter's engine,
# so the page doesn't stay blank on a slow connection.
flutter build web --no-web-resources-cdn --dart-define=API_BASE_URL=http://localhost:4000
```

- **Vendor app:** sign in as `demo.vendor1@africart.test` / `Demo2026pass` (Mama Njeri Groceries), or register a new shop. A new shop waits for an admin to approve it in the dashboard. Use port 8091 for its web build, and add it to `CORS_ORIGINS` too.
- **Rider app:** sign in as `demo.rider@africart.test` / `Demo2026pass` (verified, Nairobi) and go online near the demo shops (Nairobi CBD). When a shop accepts a paid order, the request appears within seconds. A new rider waits for an admin to verify them. Use port 8092 for its web build (add it to `CORS_ORIGINS`). In a browser, location comes from the browser (or Edge DevTools → Sensors).
- **Location on real phones (rider app):** shared only while online. Android shows a permanent "You are online" notification while sharing; there is no "allow all the time" permission.
- **Maps:** OpenStreetMap everywhere (`flutter_map`), no API key. The customer app shows shops on a map and a live delivery map; the seller app pins a shop or branch on a map; the rider app shows the trip on a map and opens directions in the phone's own maps app. OpenStreetMap's public tiles suit development and light use only: for a busy release, set a tile provider with `--dart-define=MAP_TILE_URL=https://.../{z}/{x}/{y}.png` (see [UPDATE-4](../docs/phases/UPDATE-4-OPENSTREETMAP.md)).
- **Paying in development:** the API uses the simulated M-Pesa. After you tap *Pay*, the payment confirms by itself within about 30 seconds, just as if the customer had entered their PIN. The last four digits of the paying phone number choose other outcomes: `0001` the customer cancels, `0002` not enough balance, `0003` no answer, `0009` never answered.
- **Paying by card in development:** choose *Card* on the payment screen. A marked **test card page** opens (no card form): *Pay with test Visa •••• 4242*, *Test card is declined* or *Cancel*. The app then updates by itself. Real cards need Flutterwave keys on the API (see [UPDATE-5](../docs/phases/UPDATE-5-CARD-PAYMENTS.md)); the apps never hold a card key.
- **Verification codes in development:** emails are printed in the API's terminal (`EMAIL_PROVIDER=log`).

## Sign in with Google (customer app, one-time setup)

The customer app has **Continue with Google**. It shows only in builds that have a Google client ID, so nothing appears until this is done. Sellers, riders and admins keep email and password.

1. In [Google Cloud Console](https://console.cloud.google.com) (the Firebase project works), open *APIs & Services → OAuth consent screen* and set it up: app name AfriCart, your support email, and the privacy policy link.
2. In *Credentials → Create credentials → OAuth client ID*, create:
   - a **Web application** client. Its ID is the *server client ID*.
   - an **Android** client for `com.africart.customer`, with your signing key's SHA-1 (`keytool -list -v -keystore <your upload key>`; for debug builds, the debug keystore's SHA-1).
   - later, an **iOS** client for the iPhone app.
3. Give the API every client ID, in `backend/.env` (and `deploy/.env` on the server):
   ```
   GOOGLE_CLIENT_IDS=1234-web.apps.googleusercontent.com,1234-android.apps.googleusercontent.com
   ```
4. Build the app with the **web** client ID:
   ```powershell
   flutter build appbundle --dart-define=API_BASE_URL=https://api.africart.co.ke --dart-define=GOOGLE_SERVER_CLIENT_ID=1234-web.apps.googleusercontent.com
   ```

Client IDs are public identifiers, not secrets, and there is no Google secret anywhere in the app or the API. The API checks every Google token itself, against Google's published keys, before signing anyone in.

What customers see:
- **First time:** "Create your AfriCart account". They accept the Terms, and the account uses their Google name and verified email.
- **Phone number:** Home and checkout then ask for it. The rider calls it and M-Pesa uses it, so orders wait until it's added.
- **Existing customers:** an account with the same email gets linked to Google.
- **Seller, rider or staff emails:** refused with "sign in with your email and password".
- **Web builds** don't show the Google button. They're for testing only.

## Tests

```powershell
cd mobile\packages\africart_core; flutter test
cd mobile\customer_app; flutter analyze; flutter test
cd mobile\vendor_app; flutter analyze; flutter test
```

## Release (when publishing)

- **Android:** create an upload key (outside git) and point to it in `android/key.properties` (`storeFile`, `storePassword`, `keyAlias`, `keyPassword`). Then run `flutter build appbundle --dart-define=API_BASE_URL=https://api.africart.co.ke`.
- **iOS:** needs a Mac (or Codemagic) and an Apple Developer account.
- **Push notifications:** built in (see below). They work once the Firebase files are in place.

## Turn on phone notifications (one-time Firebase setup)

The apps and the API are ready. Without these steps everything works, but notifications arrive only while the app is open (live updates and the inbox). The files below hold keys and are **never committed** (they are git-ignored).

1. **Create the project.** At <https://console.firebase.google.com>, *Add project* → name it `AfriCart`. Google Analytics is not needed.
2. **Android apps.** In *Project settings → Your apps → Add app → Android*, add all three package names: `com.africart.customer`, `com.africart.vendor`, `com.africart.rider`. Download each app's `google-services.json` and put it at:
   - `mobile/customer_app/android/app/google-services.json`
   - `mobile/vendor_app/android/app/google-services.json`
   - `mobile/rider_app/android/app/google-services.json`

   The build notices the file and switches Firebase on. Nothing to edit.
3. **The API's sending key.** In *Project settings → Service accounts → Generate new private key*, a JSON file downloads. Keep it **outside the project folder** (for example `C:\secrets\africart-firebase.json`). Then, in `backend/.env`:
   ```
   PUSH_PROVIDER=fcm
   FIREBASE_SERVICE_ACCOUNT_PATH=C:\secrets\africart-firebase.json
   ```
   On the server, put the same file at `deploy/secrets/firebase.json` (the Docker setup passes it in as a secret).
4. **iPhone apps (later, needs a Mac):**
   - Add the three iOS apps in Firebase with the same IDs, and add each `GoogleService-Info.plist` to `ios/Runner` in Xcode.
   - Turn on *Push Notifications* and *Background Modes → Remote notifications* (already declared in `Info.plist`).
   - Upload an APNs key (`.p8`, from the Apple Developer account) in Firebase *Cloud Messaging* settings.
5. **Try it.**
   - Run the rider app on a phone, sign in, tap *Turn on* on the dashboard card, then allow.
   - Go online and close the app.
   - Have a shop accept an order: the phone rings with *New delivery request*. Tapping it opens the app.

What people see:
- **The ask:** each app explains *why* in a card on its home screen before the phone asks. Riders read "Delivery requests ring…", sellers "New orders ring…", customers "Know when your order is…". Nothing is asked at sign-in, and "Not now" is respected.
- **Two Android channels**, which people can adjust in the phone's settings:
  - **Delivery requests / New orders**: urgent, with sound and a banner. Used for delivery requests, assignments, pickup reminders and new orders.
  - **Updates**: everything else.
- **With the app open,** urgent ones still ring, and the rest just update the screen.
- **Expiry:** a delivery request is never delivered after it has expired (it went to another rider).
- **Tapping** a notification opens the right screen: the delivery, the shop's order, or the customer's order.
- **Signing out** removes the phone first, so the next person to use it does not get the previous account's notifications.
