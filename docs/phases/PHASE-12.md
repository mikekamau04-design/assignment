# PHASE 12 — Advertisements and County Targeting (backend)

| | |
|---|---|
| **Current phase** | 12 of 18 |
| **Goal** | Admins create **splash** and **in-app** advertisements, nationwide or for chosen counties, with start and end dates. The customer app gets the right ads for the customer's county. Expired ads stop by themselves. Statistics are anonymous, and every admin change is audited (rules 14–17). |
| **Database changes** | Migration `0019_advertisement_management.sql` adds `activated_at` and `archived_at`, a rule that in-app ads have no display time, and indexes for lists and statistics. The tables (`advertisements`, `advertisement_counties`, `advertisement_events`) date from 0010. New setting: `ads.in_app_max_results` (5); the existing `ads.splash_default_seconds` (5) and `ads.splash_max_seconds` (15) are now used. |
| **API changes** | See the table below. |
| **Flutter changes** | None yet. The customer app will call `GET /advertisements` on its splash screen and on the Home, Feed and Category screens. |

## Endpoints

| Method | Path | Who | Purpose |
|---|---|---|---|
| GET | `/advertisements?placement=SPLASH` | customer app; sign-in **optional** (the splash shows before sign-in) | At most one splash ad: image, title, `displaySeconds`, `isDismissible`, action |
| GET | `/advertisements?placement=IN_APP&slot=HOME\|FEED\|CATEGORY` | as above | Up to 5 ads for that slot; the app rotates them |
| | `&lat=&lng=` · `&addressId=` · `&countyId=` | | How the county is found (see below) |
| POST | `/advertisements/:id/events` | as above, rate-limited (60/min) | `{event: IMPRESSION\|CLICK\|DISMISS, countyId?}`, stored **anonymously** |
| GET | `/admin/advertisements?status&state&placement&countyId&q` | `ads.manage` | List with impressions and clicks; `state` = LIVE, SCHEDULED or EXPIRED |
| POST | `/admin/advertisements` | `ads.manage` | **multipart**: `image` plus the fields below. Saved as a **draft** |
| GET · PATCH · DELETE | `/admin/advertisements/:id` | `ads.manage` | View; edit (multipart, image optional, `reason` optional); delete (**only a draft that was never shown**) |
| POST | `/admin/advertisements/:id/activate` · `/deactivate` · `/archive` | `ads.manage` | `{reason?}` |
| GET | `/admin/advertisements/:id/stats?from&to` | `ads.manage` | Impressions, clicks, dismissals and click-through rate, broken down by county and by day |

**Fields:**

| Field | Values |
|---|---|
| `title` | 2–80 characters |
| `description` | up to 300 characters |
| `placement` | `SPLASH` or `IN_APP` |
| `inAppSlot` | `HOME`, `FEED` or `CATEGORY` (in-app ads only) |
| `targeting` | `NATIONWIDE` or `COUNTY` |
| `countyIds` | `"47,32"` |
| `startsAt`, `endsAt` | dates |
| `displaySeconds` | splash only; defaults to 5, maximum 15 (both are settings) |
| `isDismissible` | `true` or `false` |
| `priority` | −100 to 100 |
| `actionType` + `actionValue` | `NONE`; `URL` (https only); `SHOP`, `PRODUCT` or `CATEGORY` (an existing id) |

## How an ad is chosen

1. **Only `ACTIVE` ads between their start and end time** are served. Expiry needs no background job: the moment `endsAt` passes, the ad stops showing (rule 16). An ad that has ended cannot be re-activated without new dates.
2. **County targeting.** The county comes from, in order:
   1. the device location sent with the request
   2. a saved address of the signed-in customer
   3. a county the customer picked
   4. the county on their profile

   With none of these, only nationwide ads are shown. A location outside Kenya also gets nationwide ads only. **The location is used for this lookup and is not stored.**
3. **Order:** higher `priority` first; at equal priority, an ad for the customer's own county comes before a nationwide one. Remaining ties rotate randomly, so equal ads share the space.
4. Link actions are resolved for the app: a `SHOP` link includes the shop's slug. A link to a shop or product that has since been closed becomes `NONE` rather than a dead link.

## Not interrupting critical actions

- There is **no ad slot** for checkout, payment, order tracking or any rider screen. The API rejects any other slot name, so ads cannot be placed there.
- Riders, vendors and admins are refused ads (403). The rider app never shows them.
- A splash ad can be dismissible, and its display time is capped by a setting.

## Statuses and audit

`DRAFT → ACTIVE ⇄ INACTIVE → ARCHIVED` (archived ads cannot be edited or re-activated). The admin list also shows each ad's live state: `LIVE`, `SCHEDULED` or `EXPIRED`.

Every create, edit, activate, deactivate, archive and delete is in the audit log, naming the admin. Edits record **only the fields that changed**, with previous and new values, plus the optional reason (Section 27, "Editing advertisement").

## Images

Uploaded images are checked like every other upload (file signature, not just the extension):
- JPEG, PNG or WebP only, up to 5 MB
- re-encoded to WebP with metadata stripped
- resized: up to 1080×1920 for splash, 1600×800 for in-app

An SVG or script disguised as an image is refused. Replacing an image deletes the old file after the change is saved.

## Statistics and privacy

Events store only the ad, the event type, the county and the time. **No user ID is stored**, so the statistics are aggregated counts that cannot be traced to people (Section 54.3: raw vs aggregated). The event endpoint is rate-limited, so the numbers are hard to inflate.

## Development database: stopping it safely

While testing this phase, the embedded development database was damaged by being force-stopped. It only held demo data, which has been rebuilt; the damaged folder was kept as `backend/.devdb-damaged-20261001` and can be deleted.
- Stop it with **Ctrl+C**, or `npm run dev:db:stop` from another terminal. It now also stops cleanly when its terminal window is closed.
- If it ever fails to start with "Aborted", it says how to start fresh.

## Tests

`tests/advertisements.test.js` adds 26 tests:

- draft → activate → served, with audit
- nine validation refusals, each for the right reason: dates, county rules, splash length, slot, http and `javascript:` links, missing shop, unknown county
- image checks
- action links
- county targeting by device location, saved address, chosen county and profile; outside Kenya; another customer's address ignored
- splash choice and priority; slots
- scheduled and expired ads
- deactivate, reactivate and archive; deleting drafts only
- edit audit with only the changed fields
- anonymous statistics and click-through rate; events for drafts and bad input refused; rate limit
- no ads for riders and vendors; admin permission; no checkout or payment slots

**Total: 272 passing.**

## Try it

`backend/requests/advertisements.http`
