# PHASE 9 — Rider Assignment and Delivery Tracking (backend)

| | |
|---|---|
| **Current phase** | 9 of 18 |
| **Goal** | One rider collects from every shop and delivers to the customer. Riders are found automatically; admins can assign or reassign (audited). Collection and hand-over are proven with codes. Customers track their rider live, only during their own delivery. |
| **Database changes** | Migration `0016_delivery_handover_codes.sql`: encrypted pickup codes and delivery PIN with attempt counters, dispatch indexes, **one open offer per rider**, `order_status_history.scope` (so customers see order steps only), assignment status `ORDER_CANCELLED`. New settings: `delivery.no_rider_alert_minutes` (10), `delivery.code_max_attempts` (5), `delivery.average_speed_kmh` (20). New workflow steps: a shop may decline after accepting or while preparing (but not once ready); a rider may hand a delivery back before the first shop. |
| **API changes** | See the table below. |
| **Flutter changes** | None yet. These are the endpoints for the rider app's offer, current delivery and navigation screens, the customer's tracking screen, and the vendor's "rider coming" panel. |

## Endpoints

| Method | Path | Who | Purpose |
|---|---|---|---|
| GET | `/deliveries/offer` | rider | The open offer: shops, drop-off **area only**, route, earning, expiry |
| POST | `/deliveries/offers/:id/accept` · `/decline` | rider | Take it, or pass (it goes to the next rider) |
| GET | `/deliveries/current` | rider | Stops in order: shop name, address, phone, items, "shop ready?". The customer's address and phone appear **only after every pickup** |
| POST | `/deliveries/:id/start` | rider | Heading to the first shop |
| POST | `/deliveries/:id/stops/:stopId/arrived` | rider | At a shop (the vendor is notified) or at the customer |
| POST | `/deliveries/:id/stops/:stopId/picked-up` | rider | `{pickupCode}`: the 4-digit code shown in the **vendor's** app |
| POST | `/deliveries/:id/depart` | rider | Everything collected; heading to the customer |
| POST | `/deliveries/:id/complete` | rider | `{pin}`: the 4-digit PIN shown in the **customer's** app |
| POST | `/deliveries/:id/fail` · `/withdraw` | rider | `{reason}`. Fail: could not hand over. Withdraw: hand back before the first shop; it is re-offered |
| GET | `/deliveries/history` | rider | Completed deliveries and earnings |
| GET | `/orders/:id/tracking` | customer | Rider, live position, ETA (**labelled an estimate**), delivery PIN, stop progress |
| GET | `/admin/deliveries?status=` · `/admin/deliveries/:id` | `orders.view` | Active deliveries; detail with every offer/assignment, the rider's position and code attempts |
| GET | `/admin/deliveries/:id/candidate-riders` | `deliveries.reassign` | Best available riders near the next stop |
| POST | `/admin/deliveries/:id/assign` | `deliveries.reassign` | `{riderId, reason}`: assign or **reassign** (rules 6-7, audited) |

The vendor's order view (`/vendors/me/orders/:id`) now also shows the assigned rider (name, photo, vehicle, plate, phone) and the **pickup code**.

## How dispatch works

1. When a shop accepts a paid order, the delivery is **offered** to the best-ranked rider near the first pickup (Phase 6 ranking: distance 60%, rating 25%, acceptance 15%). The rider must be verified, online, not busy, with a fresh location, and not considering another offer.
2. The rider has **30 seconds** (`delivery.rider_offer_timeout_seconds`). A decline or timeout passes the offer to the next rider, **never back** to one who said no.
3. Accepting makes that rider the **one rider for the whole delivery** (rule 5). The database allows only one active assignment per delivery. The rider becomes `ON_DELIVERY`, and pickup codes and the customer's PIN are created.
4. Background jobs every 10 seconds expire unanswered offers and dispatch waiting deliveries. If no rider is found for 10 minutes, admins with `deliveries.reassign` are alerted.
5. **Admin assign/reassign:** allowed at any stage before completion, only to a verified, online, free rider, and a **reason is required**. The audit record names the admin, the previous rider, the new rider and the reason (**rule 7**). Both riders and the customer are notified. Mid-route, the delivery carries on with the new rider, and codes and the PIN stay the same.

## The delivery

```text
ASSIGNED -> start -> EN_ROUTE_TO_PICKUP -> arrived -> PICKING_UP -> picked-up (vendor code)
   -> next shop ... -> ALL_COLLECTED -> depart -> OUT_FOR_DELIVERY -> complete (customer PIN) -> DELIVERED
Customer sees: RIDER_ASSIGNED > RIDER_GOING_TO_VENDOR > PICKING_UP > (repeat per shop) > ALL_ITEMS_COLLECTED > OUT_FOR_DELIVERY > DELIVERED
```

- **Pickup code** (shown in the vendor app, typed by the rider): proves the rider was physically at the shop. The vendor must have marked the part ready.
- **Delivery PIN** (shown in the customer app, typed by the rider): proves the hand-over.
- **Five wrong attempts** lock that code. Admins are notified and a `DELIVERY_CODE_LOCKED` Security Center event is recorded. Codes are stored encrypted and compared in constant time.
- **A shop declining after assignment:** its pickup is skipped. If the rider has already collected everything else, they move straight on to the customer. If no shop is left, the order and delivery are cancelled and the rider is freed.

## Privacy (Section 32)

| Who | Sees | When |
|---|---|---|
| Rider (offer) | Shop names, drop-off **area** | Before accepting |
| Rider (delivery) | Customer's first name, phone, exact address, instructions | **Only after collecting everything** |
| Customer | Rider's name, photo, vehicle, plate, phone, **live position**, ETA | **Only while their delivery is active** (nothing before or after) |
| Vendor | Rider's name, photo, vehicle, plate, phone | After assignment |

## Known limits

- **Live updates** are by polling (the app refreshes tracking). WebSocket push of rider positions and status changes arrives in Phase 15.
- **The ETA** is a straight-line estimate (× road factor ÷ average speed) and is labelled as such. Real map directions come in with the maps provider.
- **Rider earnings** are recorded in cents (e.g. KES 198.40). M-Pesa payouts must be whole shillings, so rounding happens at withdrawal (Phase 10).
- **Riders who never answer** are skipped for that delivery only. Tracking acceptance rates (already part of ranking) reduces how often they are chosen.

## Tests

`tests/delivery.test.js` has **10 tests**:
- Dispatch goes to the nearest rider, without revealing the address.
- Declined or expired offers pass on, never back to the same rider.
- Admins are alerted when no rider is found.
- The **full end-to-end delivery**: codes, PIN, tracking, privacy reveal and complete timeline.
- A code locks after 5 wrong attempts and alerts the Security Center.
- A rider hands a delivery back and it is re-offered.
- Riders are kept to their own deliveries.
- Every shop declining after assignment cancels and frees the rider.
- Audited mid-route reassignment.
- Manual assignment only to an available rider.

The full suite has **210 tests, all passing**. A live run against the development database also succeeded: offer → accept → both pickups with vendor codes → depart → PIN → DELIVERED.
