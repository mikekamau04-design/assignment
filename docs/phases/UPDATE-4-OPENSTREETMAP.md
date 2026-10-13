# Update 4: OpenStreetMap maps with demo pins

| | |
|---|---|
| **Asked for** | "For the maps use OpenStreetMap and pin demo locations." |
| **Result** | Every map in AfriCart now uses OpenStreetMap: the dashboard, the customer app, the seller app and the rider app. Google Maps is removed, so no map API key exists anywhere. The demo shops and the demo rider show as pins. |
| **Tests** | All pass: API 496 (new: shop map, tracking locations), dashboard 36 (2 new), shared 17 (3 new), customer 20, seller 13, rider 14. Every API endpoint has a passing recorded example (275). Checked in Edge: the Live map (all counties, then Nairobi), vendor detail, the customer's shops map, shop sheet, address picker and tracking, the seller's shop map and branch picker, and the rider's trip map on a real test delivery. |

## Where the maps are

| App | Screen | What is pinned |
|---|---|---|
| Dashboard | **Live map** (new, menu "Live map", needs `vendors.view`) | Every shop and branch, coloured by state (taking orders, closed, waiting for approval, suspended), plus the riders who are **online** (needs `riders.track`). There is a county filter. Shops refresh every 60 s and riders every 30 s. Clicking a shop opens its vendor. |
| Dashboard | Vendor detail | The shop, or every branch with its approval state |
| Dashboard | Rider detail | The last known position |
| Dashboard | Delivery detail | Numbered pickups (grey once collected), the drop-off, the rider (live) and the route still to go |
| Customer | Home → the **map button** in the top bar (also "Map" beside "Shops near you") | You, and the shops near you (grey when closed). Tap a shop to see its card and open it. |
| Customer | Track your order | Numbered shops to collect from, your address, the rider, and the route |
| Customer | New address | **Choose on the map**, as an alternative to "Use my location", plus a preview of the pin |
| Seller | Branches → New branch | **Choose it on the map**, plus a preview |
| Seller | Shop → Location | A map of the shop; "Update location" / "Request a move" can also **choose on the map** |
| Rider | Delivery (below the stop cards) | Numbered pickups (grey once collected), the drop-off, you, and the route. Tapping a pin opens directions. |

**Directions (rider):**
- On a phone, a `geo:` link opens the rider's own maps app (OsmAnd, Organic Maps, or whichever is installed).
- On the web, OpenStreetMap's directions page opens, set for car or bicycle.

**The map sits below the stop cards** so the next step's button stays on screen first.

## Privacy (unchanged rules)

- **Customers' addresses never appear on the admin Live map.**
  - On a delivery's own page, an admin sees the drop-off, as before (they could already see its address there).
- **Riders appear only while online** (`/admin/riders/map` already excluded offline riders).
- **The customer's tracking map** shows the shops (public businesses), their own address and their rider.
- **The rider sees the drop-off pin** only after the delivery's pickups unlock it (the existing rule).
- **Choosing on the map** asks for nothing. "My location" still shows the explanation before the phone's permission prompt.

## API changes

| Change | Detail |
|---|---|
| `GET /admin/vendors/map` (new, `vendors.view`) | Every shop and branch: `{id, name, slug, vendorId, category, county, address, location, state}`. `state` is `LIVE`, `CLOSED`, `PENDING` or `SUSPENDED`. Optional `countyId`. |
| Shop cards (`/vendors/nearby`, shop page) | Add `location: {lat, lng}` |
| Customer tracking (`/orders/:id/tracking`) | Each stop has `location`; the new top-level `dropoff` is the customer's own address |
| Seller `listShops` / branch view | Add `location` |

## Demo pins

- **Already pinned:** the demo shops (they had coordinates from the seed).
- **Added to `npm run seed:demo`:** a recent position for `demo.rider@africart.test` at Westlands.
  - It is shown on the Live map **only while the demo rider is online.**
  - To see it: sign in to the rider app (port 8092) and go online.

## Map tiles: OpenStreetMap's usage policy

- **For development and light use:** the apps load tiles from `tile.openstreetmap.org`. This is allowed with:
  - the visible credit "© OpenStreetMap contributors" (shown on every map)
  - an identifying app name (`africart.app`)
- **For a busy public release, use a tile provider.** OpenStreetMap's servers are run by volunteers and are **not** meant for heavy app traffic (policy: https://operations.osmfoundation.org/policies/tiles). Options:
  - a paid provider (e.g. MapTiler, Stadia Maps, Thunderforest)
  - your own tile server
- **How to switch:**
  - **Apps:** build with `--dart-define=MAP_TILE_URL=https://provider.example/{z}/{x}/{y}.png?key=...`. Such keys are public, domain- or app-restricted keys, not secrets.
  - **Dashboard:** change the URL in `src/components/MapView.tsx`.

## Removed

| What | Where it was |
|---|---|
| `google_maps_flutter` | the customer app |
| The Android `com.google.android.geo.API_KEY` meta-data and the `mapsApiKey` placeholder | the customer app's Android setup |
| `MAPS_ENABLED` / `MAPS_API_KEY` | the build instructions |
| The rider app's link to Google Maps directions | the rider app |

## Code

**Shared (`africart_core`):**
- `lib/src/maps/maps.dart`:
  - `OsmMap`: pins, a dashed route, tap to choose
  - `MapPin` / `PinKind`
  - `MapPickerScreen`
  - `mapTileUrl`
  - `osmTilesEnabled`: tests turn it off, since there is no network
- `GeoPoint location` on `Shop`, `DeliveryStop` and `Tracking.dropoff`

**Dashboard:**
- `components/MapView.tsx`: Leaflet with CSS pins and a legend
- `pages/LiveMapPage.tsx`

**API:**
- `vendorAdmin.service.mapShops`
- the tracking stop locations in `delivery.service`
- `discovery.service.toShopCard`

**Tests:**
- `backend/tests/vendor.test.js`: the shop map pins, the county filter, and admins only
- `backend/tests/delivery.test.js`: tracking locations
- `admin_dashboard/src/pages/LiveMapPage.test.tsx`
- `africart_core/test/maps_test.dart`
