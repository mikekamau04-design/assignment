# Update 1: customer home, Google sign-in, light/dark everywhere, Security Center placement

| | |
|---|---|
| **Asked for** | Hot-selling products and previous searches on the customer home; light and dark mode for all; a Categories tab in the bottom bar; a floating cart button; Sign in with Google; the Security Center in the Super Admin section. |
| **Decisions (2026-10-09)** | Google sign-in is for **customers only**. A new Google account is created without a phone, and the phone is asked for **before the first checkout**. The Security Center **moves** into the Super Admin menu section; who may open it is unchanged. |
| **Tests** | API 450 (16 new), dashboard 26 (1 new), customer 19 (11 new), seller 10, rider 13, shared 14. Checked in Edge against the live API. |

## Customer app

- **Hot right now** (Home): what sold most in the last 30 days among shops near the delivery address, with an "N sold" badge.
  - Only paid orders count, and declined or cancelled parts do not.
  - The section hides until something has sold.
  - It comes from a new API ordering, `GET /products/search?sort=popular`, which is also offered in Search as "Most bought".
- **Recent searches** (Home, and Search with an empty box):
  - Up to 8, newest first, counted once whatever the letter case.
  - Each can be removed, or all cleared.
  - A search is remembered when submitted, or after the person stays on it for 2 seconds (not every keystroke).
  - Kept **on the phone only**, never sent to AfriCart.
- **Bottom bar:** Home · **Categories** · Search · Orders · Account. Categories lists every category with its icon and subcategories.
- **Floating cart button** on Home, Categories and Search, and on shop, product and category pages.
  - It shows the item count and subtotal, and opens the cart.
  - The cart is no longer a tab, which keeps five tabs (the most a phone shows comfortably).
- **Continue with Google** (sign-in and welcome screens):
  - The first time, the person accepts the Terms in a dialog.
  - The account takes their Google name and verified email.
  - Home and checkout then ask for the phone number, and orders cannot be placed until it is added. That happens on the new "Your phone number" screen.
  - The button is hidden in builds without a Google client ID, and on the web.

## All three apps and the dashboard: Light / Dark / System

- **Apps:** Account → *Appearance* (Light, Dark, System), remembered on the phone.
- **Admin dashboard:** a switch in the top bar and on the sign-in page.
  - It is remembered in the browser and applied before the page draws, so there is no flash of the wrong colours.
  - "System" follows the computer, as before.

## Admin dashboard

- **Security Center** is now listed first in the Super Admin section of the menu, and its pages show the "Super Admin area" marker.
- Access is unchanged: holders of `security.view`, which the Admin role has by default, still open it, now from that section.

## API

- **`POST /auth/google`** `{ idToken, app: 'CUSTOMER', acceptTerms? }`.
  - **Verifying the token:** the API checks it itself against Google's published keys: signature (RS256), issuer, audience (one of `GOOGLE_CLIENT_IDS`), expiry and verified email.
  - **What happens next:**
    - A Google account already linked signs in.
    - A customer account with the same email is linked, then signs in.
    - Seller, rider or staff emails are refused (`GOOGLE_NOT_ALLOWED`).
    - A new account needs `acceptTerms` (`TERMS_REQUIRED`).
  - **Same protections as password sign-in:** suspended accounts are refused, and every attempt is recorded.
- **`POST /users/me/phone`** `{ phone }`: sets the phone once, for accounts that have none (`PHONE_ALREADY_SET`, `PHONE_TAKEN`).
- **Checkout** refuses accounts without a phone (`PHONE_REQUIRED`). Phone verification by SMS asks for a phone first.
- **Deleting an account without a password** (Google-only): typing DELETE confirms. The Google link is removed with the account.
- **Database** (migration `0022`):
  - The phone and password may be empty.
  - New `google_sub` column (Google's stable account ID, never the email), unique among live accounts.
  - A constraint guarantees every account keeps at least one way to sign in.
- **Settings:** `GOOGLE_CLIENT_IDS` (public client IDs; empty switches Google sign-in off). Setup is in [mobile/README.md](../../mobile/README.md), "Sign in with Google".
- The public endpoint list (`tests/openapi.test.js`) now includes `POST /auth/google`. The docs list 239 endpoints.

## Found and fixed along the way

| Problem | Fix |
|---|---|
| Google accounts would have had no way to delete themselves (deletion required the password) | Typing DELETE confirms for accounts without a password |
| The Google button kept spinning behind the Terms dialog | It spins only while the app is working |
| Some dashboard tests failed on a busy computer (API and apps running alongside) because they allowed only 1 second for a page to appear | 5 seconds everywhere; 3 runs in a row passed |
| Two dashboard files had been re-formatted in a different code style | Restored to the project's style |

## Not verified here

- **Google sign-in on a real phone:** it needs your Google Cloud OAuth client IDs (see the README) and an Android phone or emulator. The server side is fully tested with signed test tokens.
