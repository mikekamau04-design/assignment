# PHASE 6 — Rider System (backend)

| | |
|---|---|
| **Current phase** | 6 of 18 |
| **Goal** | Riders register with documents and vehicle details, are verified by an admin, switch ONLINE/OFFLINE, and share live location only while online. Admins see a live rider map and can search for the best nearby riders (the base for Phase 9 assignment). |
| **Database changes** | Migration `0013_rider_vehicle_details.sql` (vehicle make and colour, location freshness index). New settings: `delivery.idle_location_ping_seconds` (60), `delivery.rider_location_stale_seconds` (300), `delivery.rider_search_radius_km` (15). |
| **API changes** | See the table below. |
| **Flutter changes** | None yet. These are the endpoints for the rider app's registration, verification status, online switch and location service. |

## Endpoints

| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/auth/register/rider` | public (multipart) | Details, National ID + photos, **profile photo**, vehicle (type, plate, licence, make, colour), county. Files: `nationalIdFront`, `nationalIdBack`, `profilePhoto`, `drivingLicence` (not for bicycles), optional `vehicleLogbook`, `insurance` |
| GET | `/riders/me` | rider | Status, availability, vehicle, rating, how often to report location |
| PATCH | `/riders/me/vehicle` | rider | Make / colour (plate and licence changes go through support, since they need re-verification) |
| POST | `/riders/me/online` | rider (verified) | **GO ONLINE** with the current position (in Kenya) |
| POST | `/riders/me/offline` | rider | **GO OFFLINE**: the stored position is deleted. Refused while carrying a delivery |
| POST | `/riders/me/location` | rider (online) | Batch of up to 20 GPS points; returns `reportEverySeconds` |
| POST | `/riders/me/documents` | rider (multipart) | Re-upload after rejection; returns the application to verification |
| GET | `/admin/riders?status=&availability=&q=&countyId=` | `riders.view` | Search riders (name, email, phone, plate) |
| GET | `/admin/riders/:id` · `/documents/:docId/file` | `riders.approve` | Application with decrypted ID and delivery history (**viewing is audited**) |
| POST | `/admin/riders/:id/approve` · `/reject` | `riders.approve` | Verify, or reject with a reason (the rider becomes INACTIVE and can resubmit) |
| POST | `/admin/riders/:id/suspend` · `/reactivate` | `users.suspend` | Suspension forces the rider offline and deletes their position. Refused while they carry a delivery |
| GET | `/admin/riders/map?countyId=` | `riders.track` | Riders sharing location right now, flagged `stale` if their last point is old |
| GET | `/admin/riders/nearest?lat=&lng=&radiusKm=` | `riders.track` | Best available riders, ranked |

## Rider states

- `account_status`: `PENDING_VERIFICATION → ACTIVE`, or `→ INACTIVE` (rejected, with a reason), or `→ SUSPENDED`.
- `availability`: `OFFLINE ⇄ ONLINE → ON_DELIVERY` (Phase 9).
- The database itself forbids a rider being ONLINE unless they are ACTIVE.

## Live location: privacy, battery and data

- A position is **only accepted while ONLINE or ON_DELIVERY**. **Going offline deletes it**, and suspension does too.
- The phone sends batches of points. The server keeps only the newest position; late-arriving older points never move the rider backwards.
- A breadcrumb trail is written **only during an active delivery** (from Phase 9), and is deleted after `delivery.location_retention_days`.
- The report interval is set by the server: **60 s when idle, 15 s on a delivery** (both are settings).
- Glitch points are dropped rather than failing the batch: future timestamps, points older than 10 minutes, and points outside Kenya.
- The go-online position uses the phone's fix time when sent, and otherwise is stamped slightly in the past. This means a phone with a slow clock can never "freeze" its own location.
- Location uploads are limited to 30 batches per minute per rider.

## Rider ranking (Section 21)

A rider is eligible when they are verified, ONLINE (not busy), not suspended, have a location fresher than 5 minutes, and are within the search radius. The score (weights in `ranking.rider_weights`) is:

- **distance**, 60%;
- **rating**, 25%, as a Bayesian average, so a new rider is neither punished nor over-promoted;
- **offer acceptance** in the last 30 days, 15%.

Distance dominates by design: within a 10 km search a much better-rated rider 4 km farther away still ranks lower, so customers are not kept waiting.

## Tests

`tests/rider.test.js` has **17 tests** covering:
- Registration rules: bicycle vs. motorbike, missing files, consent, plate normalisation and uniqueness, one National ID across vendors and riders, and Kenya-only.
- Online/offline gating and the location batch rules.
- Position deletion when going offline or being suspended.
- The on-delivery protections.
- Admin review with audit, rejection and resubmission.
- Suspend and reactivate.
- Ranking, and exclusion of stale and busy riders.
- The live map.

The full suite has **146 tests, all passing**. A live run against the development database also succeeded: register → approve → online → location → nearest → offline.
