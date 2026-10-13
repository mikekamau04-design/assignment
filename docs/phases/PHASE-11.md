# PHASE 11 — Ratings and Reviews (backend)

| | |
|---|---|
| **Current phase** | 11 of 18 |
| **Goal** | Customers rate each shop (overall rating + review) and the rider (delivery rating + review) of a delivered order. Ratings are permanent, linked to the order, and given **once per order**. Averages come from the real ratings. Reviews can be reported and moderated (audited). |
| **Database changes** | Migration `0018_review_moderation.sql` adds review flag columns (`flag_reason`, `flagged_by`, `flagged_at`) and indexes. The `ratings` and `reviews` tables and the database trigger that keeps shop and rider averages up to date already existed (migration 0010). New settings: `ratings.window_days` (30) and `reviews.auto_flag_contacts` (on). |
| **API changes** | See the table below. |
| **Flutter changes** | None yet. These endpoints back the customer's "Rate your order" screen and shop reviews tab, and the vendor's and rider's "My ratings" screens. |

## Endpoints

| Method | Path | Who | Purpose |
|---|---|---|---|
| GET | `/orders/:id/ratings` | customer | What can be rated: the shops that delivered, the rider, what is already rated, and the deadline |
| POST | `/orders/:id/ratings` | customer | `{shops: [{shopId, stars, review?}], rider?: {stars, review?}}` rates in one call. Stars are 1–5; reviews are optional, up to 1000 characters |
| GET | `/vendors/:slug/reviews?stars=` | customer | A shop's average, star breakdown, and **visible** reviews. Reviewers appear as "Wanjiru K.", with a "verified order" mark |
| GET | `/vendors/me/reviews?stars=` | vendor | Every rating the shop received, with the review status |
| POST | `/vendors/me/reviews/:id/flag` | vendor | `{reason}` reports a review to the moderators |
| GET | `/riders/me/ratings?stars=` | rider | The rider's average, breakdown and ratings |
| POST | `/riders/me/reviews/:id/flag` | rider | `{reason}` reports a review |
| GET | `/admin/ratings?status&target&stars&shopId&riderId&withReview` | `reviews.moderate` | All ratings; flagged reviews first |
| POST | `/admin/reviews/:id/hide` · `/restore` | `reviews.moderate` | `{reason}`. **Audited**; the customer is told when their review is hidden |

## The rules

- **Only delivered orders can be rated**, only by the customer who placed them, and only for:
  - each shop whose items were actually collected (a shop that declined cannot be rated)
  - the rider who completed the delivery
- **Once per order, per shop and per rider.** This is enforced by the database. A request that repeats any rating saves nothing (all or nothing) and names what was already rated. Two simultaneous submissions cannot both succeed.
- **Ratings are permanent.** They cannot be edited or deleted, not even directly in the database (append-only trigger).
- **Averages are calculated from the real ratings.** A trigger recalculates the shop's or rider's average and count on every new rating. Search ranking and rider matching already use these averages, through a Bayesian average so that one early 5-star rating doesn't put a new shop at the top.
- **Rating window:** **30 days** after delivery (`ratings.window_days`, changeable by the Super Admin). **Confirmed by the owner (Phase 15).** The spec does not set a time limit; 30 days stops very old orders being rated long after anyone remembers them.

## Moderation

- **Automatic hold:** a review containing a phone number, email address or link is saved as `FLAGGED` and shown publicly only after a moderator restores it. This protects people's contact details and stops shops being advertised in other shops' reviews. The customer is told the review will appear after a check. Turn this off with `reviews.auto_flag_contacts`.
- **Reports:** the shop or rider a review is about can report it once. It leaves public view until a moderator decides.
- **Hide or restore** (admins with `reviews.moderate`): a reason is required and the action is written to the audit log. Hiding removes only the **text**; the stars still count, because they are a genuine rating of a real delivered order. Vendors and riders see that a review was hidden, but not its text.
- Review text is cleaned (control characters removed, runs of blank lines collapsed) and is always returned as data, never as HTML.

## Privacy

- Public reviews show the first name and last initial only.
- Riders and vendors never see a customer's contact details through ratings.
- Admin callback views and exports are unchanged.

## Tests

`tests/ratings.test.js` adds 13 tests:

- rating before delivery is refused
- one call rates both shops and the rider, the averages update, and the shops and rider are notified
- ratings can be given in parts, but a request repeating a rating saves nothing
- two simultaneous submissions: only one succeeds
- stars, duplicate shops and ownership are validated
- a shop that declined cannot be rated
- the rating window
- ratings cannot be changed or deleted even in the database
- the public average and breakdown match the real ratings
- a held review is released by a moderator (audited)
- a vendor reports a review, it is hidden (audited, the customer is notified, the stars still count), then restored
- the rider's view and report
- moderation is limited to permitted admins

The order and delivery steps the tests need are now shared helpers (`tests/helpers/flow.js`). **Total: 246 passing.**

## Try it

`backend/requests/ratings.http`
