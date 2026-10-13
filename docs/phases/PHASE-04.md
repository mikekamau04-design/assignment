# PHASE 4 — Customer System (backend)

| | |
|---|---|
| **Current phase** | 4 of 18 |
| **Goal** | Everything a customer needs before products and checkout: saved delivery addresses inside Kenya, county detection from GPS, shops within the shopping radius ranked fairly, and the customer's own account rights. |
| **Database changes** | Migration `0012_shop_availability.sql`: `shop_is_accepting_orders()` (one definition of "open now" for search, the shop page and checkout) and an index for nearest-county lookups. |
| **API changes** | See the table below. |
| **Flutter changes** | None yet. These endpoints are what the customer app's address, home and shop screens will call. |

## Endpoints

| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/locations/resolve` | public | `{lat,lng}` → in Kenya? which county? The coordinates are not stored |
| GET · POST | `/customers/me/addresses` | customer | List / save a delivery address (the pin must be in Kenya) |
| GET · PATCH · DELETE | `/customers/me/addresses/:id` | customer | Own addresses only; the first address becomes the default |
| GET | `/vendors/nearby?addressId=…` (or `lat`/`lng`) `&q=&categoryId=&openNow=&page=&limit=` | customer | Shops within the radius, ranked |
| GET | `/vendors/:slug?addressId=…` | customer | Shop page (theme, hours, open status). `VENDOR_OUTSIDE_RADIUS` if too far |
| GET · PATCH | `/users/me` | any | Profile; name and home county |
| POST · DELETE | `/users/me/device-tokens` | any | Register / remove a phone for push notifications |
| GET | `/users/me/export` | any | Download all my data (Data Protection Act) |
| DELETE | `/users/me` | customer | Delete my account (`{password, confirm: "DELETE"}`) |
| GET | `/settings/public` | public | Radius, fees and minimum app versions for the apps to display |

## Key decisions

- **The radius is measured from the chosen delivery address** (analysis C2). GPS can also be used for browsing, but it must be in Kenya, and checkout will re-check every shop against the delivery address using `checkShopsForOrdering()`.
- **The radius comes from the `shopping.max_radius_km` setting**, with a hard 200 km cap in code as a safety net.
- **Ranking** = distance + rating + relevance + open now, using the `ranking.vendor_weights` setting. Ratings are smoothed with a Bayesian average: a new shop with one 5-star review does not outrank an established 4.8-star shop. No shop can be pinned to the top.
- **"Open now"** means the vendor is approved and not suspended, the shop's toggle is on, and the time is within its operating hours in **Africa/Nairobi** time, including hours that run past midnight.
- **County detection**:
  - It is **approximate** (Kenya bounding box + nearest county headquarters) until boundary polygons are imported. It is labelled `approximate: true`, and in that mode the customer's chosen county is kept.
  - It becomes **exact** after `npm run db:import-boundaries -- --counties <geojson>`, using the open OCHA/HDX Kenya boundaries.
- **Privacy**:
  - Customers' GPS positions are never stored. Only the addresses they save are kept.
  - Deleted addresses are removed completely, and orders keep their own snapshot.
  - Account deletion anonymises the person, signs them out everywhere and withdraws consents, but keeps financial records (legally required) without identifying them.
  - Vendor, rider and admin accounts are closed through support, because payouts must be settled first.

## Try it

```powershell
cd backend
npm run dev:db        # terminal 1
npm run seed:demo     # once: demo customer + 9 shops (2 deliberately outside the radius)
npm run dev           # terminal 2
```
Then open `backend/requests/customer.http`. Demo sign-in: `demo.customer@africart.test` / `Demo2026pass` (development only).

## Tests

`tests/customer.test.js` has 30 tests covering:
- Kenya-only resolution, including exact-boundary mode.
- Address rules, ownership and limits.
- The radius, and following the radius setting when it changes.
- Ranking fairness.
- Literal search text.
- Overnight hours and the Nairobi time zone.
- Profile, device tokens, data export and account deletion.
- App-level access.

The full suite has **104 tests, all passing**.
