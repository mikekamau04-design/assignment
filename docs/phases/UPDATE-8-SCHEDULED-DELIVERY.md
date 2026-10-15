# Update 8: scheduled delivery ("deliver tomorrow at 10")

| | |
|---|---|
| **Asked for** | "Scheduled delivery, e.g. 'deliver tomorrow at 10'." |
| **Rules I set (all settings, or ask to change)** | One-hour slots. The earliest slot is 90 minutes ahead and the latest 7 days ahead. A slot is offered only when every shop in the order is open for the whole hour. The customer pays when ordering, as now. A shop can accept until 15 minutes before the slot. A rider is offered the delivery 45 minutes before the slot. |
| **Tests** | API: 5 new. Slots stay inside opening hours and 90 minutes to 7 days ahead. A shop without opening hours takes orders only for now. A scheduled order: the shop can accept until just before the slot, and no rider is asked early (no "no rider found" alarm either), then a rider is asked once the slot is near. A shop closed right now can still take a later order. Times that aren't free slots are refused. Customer app: scheduling while a shop is closed. |

## For customers

- **Checkout has a When? choice:** **As soon as possible** or **Schedule**.
- **Schedule** shows days (Today, Tomorrow, Thu 17 Oct…) and the free one-hour times that day (10:00–11:00, 11:00–12:00…). The button becomes **Place order for Thu 17 Oct, 10:00–11:00**.
- **If a shop in the cart is closed right now,** the cart doesn't block the order. It says *"A shop is closed right now. You can schedule delivery for when it is open"* and shows **Schedule for later**. In checkout, "As soon as possible" is then unavailable.
- **The order page** shows **Delivery Thu 17 Oct, 10:00–11:00**.

## For shops and riders

- **The shop's new-order notification** names the slot and the accept-by time: *"…to deliver Thu 17 Oct, 10:00–11:00. Accept by 09:45."*
- **The order list and order page** show **Deliver Thu 17 Oct, 10:00–11:00**.
- **An order placed tonight for tomorrow morning** is not declined while the shop is closed. Its accept deadline is 15 minutes before the slot, and never earlier than the usual acceptance time.
- **Riders are asked only from 45 minutes before the slot,** by the usual dispatch. The "no rider found" alarm for admins counts from then, not from when the order was paid.

## How slots are decided

- **Opening hours come from each shop's weekly hours.** The shop's "open now" switch is about now only. Hours past midnight count.
- **A slot is offered only if every shop is open at its start and at its last minute.** For example, with hours of 08:00–20:00 the last slot is 19:00–20:00.
- **Shops that haven't set opening hours** only take orders for now. Scheduling then says so: *"X only takes orders for now."*
- **The chosen slot is checked again at checkout,** inside the order's transaction.

## Settings

| Key | Default | Meaning |
|---|---|---|
| `delivery.schedule_max_days` | 7 | Latest day that can be chosen |
| `delivery.schedule_min_lead_minutes` | 90 | The earliest slot starts at least this far ahead |
| `delivery.scheduled_dispatch_lead_minutes` | 45 | When riders start being asked |

## API

| Change | Detail |
|---|---|
| `GET /orders/delivery-slots?addressId=` | New: `{ days: [{date, slots: [{start, end}]}], shopsWithoutHours, maxDays, minLeadMinutes }` for the current cart |
| `POST /orders/quote`, `POST /orders/checkout` | Take `deliverAt`, the slot start. The quote returns `scheduledFor`. A time that isn't a free slot is refused with `SLOT_UNAVAILABLE`. |
| Cart | `summary.canSchedule`: only "closed right now" is in the way |
| Order detail; the vendor's order list and order | `scheduledFor` |

**Database** (migration `0030_scheduled_delivery.sql`):
- `orders.scheduled_for`
- the functions `shop_hours_cover` (opening hours only) and `shop_open_for_slot`
- the three settings above
