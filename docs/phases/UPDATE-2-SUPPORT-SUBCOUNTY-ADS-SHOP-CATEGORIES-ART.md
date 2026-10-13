# Update 2: support chat, sub-county adverts, shop category filters, AfriCart's own pictures

| | |
|---|---|
| **Asked for** | Support that people can use to talk to admins; adverts that can be targeted by sub-county; shops that sell many kinds of things (like a supermarket) get a filter of only the categories they sell; a nicer-looking frontend, with pictures made for it. |
| **Decisions (2026-10-10)** | Support is a chat between one person (customer, seller or rider, in that app) and the AfriCart team. A new permission, **`support.manage`**, is given to Admin and Super Admin. The pictures are **original drawings** made for AfriCart (vector art rendered to images), not downloaded stock photos, so they can be used anywhere without licence questions. |
| **Tests** | All pass: API 461 (11 new), dashboard 29 (3 new), customer 20 (1 new), seller 11 (1 new), rider 14 (1 new), shared 14. Checked in Edge against the live API. |

## Support chat

People write to AfriCart from **Account → Help & support** in each app.

- **Starting a conversation**
  - The person picks what it is about. The topics suit each app:
    - Customers: an order, delivery, payment or refund, account
    - Sellers: shop, payouts and fees
    - Riders: a delivery, earnings
  - Then they add a short title and their message.
  - The screen reminds them never to share a password or M-Pesa PIN.
- **The chat**
  - The person's own messages appear on the right. Support's replies appear on the left, signed with the agent's **first name only**.
  - Writing again to a resolved conversation reopens it.
- **When support replies**
  - The reply arrives **live** if the app is open.
  - It is also a **notification**, both in the inbox and as a phone push. Tapping it opens the conversation.
  - "Help & support" shows a badge with the number of unread replies.
- **Limits**
  - A person can have up to **5 open conversations** per app.
  - Writing is rate-limited (20 messages a minute).
  - Each app only ever sees its own conversations. A seller's shop questions never appear in the same person's customer app.

**Dashboard → Support** (for admins with `support.manage`):

- **Finding conversations**
  - Tabs: Open, Mine, Resolved.
  - Search by name, email or subject, and filter by app.
  - A count shows how many conversations are waiting for an answer.
- **Handling a conversation**
  - The thread shows the person's name, app, email and phone.
  - Admins can **Take it**, reply (Ctrl+Enter sends), **Mark resolved** and **Reopen**.
  - Answering takes the conversation, unless a colleague already has it.
- **Live updates**
  - New messages and status changes refresh the inbox and the open thread at once.
  - A new conversation, or one reopened by the person, notifies the support team.
- **Audit**
  - Resolving and reopening are recorded in the audit log.
  - Message text is not audited; it stays in the conversation.

API (OpenAPI regenerated):

| App side, `/support` | Dashboard side, `/admin/support` (`support.manage`) |
|---|---|
| `GET /conversations` | `GET /conversations?status&app&mine&q&page&limit` (meta has `waiting`) |
| `POST /conversations` `{topic, subject, message}` | `GET /conversations/:id` (marks the person's messages read) |
| `GET /conversations/:id` (marks replies read) | `POST /conversations/:id/messages` `{body}` |
| `POST /conversations/:id/messages` `{body}` | `POST /conversations/:id/status` `{status?, assignToMe?}` |

Live events (Socket.IO):
- `support:message` `{conversationId, status, message}` and `support:status` `{conversationId, status}`.
- They go to the person's app room and to the new `admin:support` room, which only admins holding `support.manage` join.

Database: migration `0024_support_chat.sql` adds the tables `support_conversations` and `support_messages`, and the `support.manage` permission. On an existing database, the migration grants that permission to Admin and Super Admin once, so a Super Admin can still remove it later. New error: `SUPPORT_LIMIT` (409).

## Adverts targeted by sub-county

- **Audience** now has three choices: All of Kenya, Selected counties, and **Selected sub-counties**.
  - For sub-counties, the admin picks a county, ticks its sub-counties, and can add more from other counties.
  - The chosen ones appear as removable chips.
- **Who sees which advert**
  - The customer's sub-county comes from their delivery address, their location (where sub-county boundaries are imported), a `subCountyId` the app sends, or their profile.
  - Only customers in a chosen sub-county see a sub-county advert. The rest of the county does not.
  - At equal priority, the **most local advert comes first**: sub-county, then county, then nationwide.
- **Statistics and listing**
  - Impression and click counts record the sub-county as well. They stay anonymous.
  - The admin list's county filter includes sub-county adverts in that county.
- **Rules**
  - A sub-county advert needs at least one valid, active sub-county.
  - An advert targets either counties or sub-counties, never both, and a nationwide advert lists neither.
  - Changing the audience is audited, including the sub-counties.
- **Database:** migration `0023_ad_sub_county_targeting.sql` adds `SUB_COUNTY` to `ad_targeting`, the table `advertisement_sub_counties`, and `advertisement_events.sub_county_id`.

## Shops that sell many kinds of things

- A shop page now lists **only the categories that shop actually sells**: products on sale or out of stock, with how many in each, most first.
- When there is more than one category, a row of filter chips appears: **All**, then each category with its picture and count. Choosing one shows only those products.
- A shop that sells in a category now also appears when customers browse **shops near you** in that category. For example, a grocer that also sells chargers shows up under Electronics.

## Pictures made for AfriCart

All drawn in code (`backend/scripts/lib/art.js`), in AfriCart's colours with the kikoi stripe:

- **Category art** (14 categories): shown on Home, the Categories tab and the shop filter chips. A category added later without a picture falls back to its icon.
- **Empty-screen pictures:** empty cart, no orders, no shops nearby, nothing found, no addresses, support, and the seller and rider empty lists.
  - These and the category art are bundled in the shared app package.
  - `npm run art:app` redraws them (`mobile/packages/africart_core/assets/art`, 136 KB in total).
- **Demo data:** `npm run seed:demo` now draws pictures for every demo product, each shop's logo (its initials) and banner (a soft pattern of what it sells), and two live demo adverts:
  - "Fresh to your door", nationwide
  - "Westlands deals", **Westlands sub-county only**

  Ruiru Supermarket now sells groceries, electronics, pharmacy and hardware, to show the category filter. Re-running the seed only adds what is missing.
- **Product cards:** the picture now fills the card, so there is no empty band under the price.

## Files

- **Backend**
  - `src/services/support.service.js`, `src/routes/support.routes.js`, `src/realtime/index.js` (`admin:support`)
  - `src/services/advertisement.service.js` (area = counties + sub-counties), `src/validators/advertisement.validators.js`, `src/services/discovery.service.js`
  - `scripts/lib/art.js`, `scripts/make-app-art.js`, `scripts/seed-demo.js`
  - Tests: `tests/support.test.js`, `tests/adSubCounties.test.js`, `tests/shopCategories.test.js`
- **Dashboard**
  - `src/pages/SupportPage.tsx` with its test; Support in the menu
  - `src/pages/AdvertisementsPage.tsx` (sub-county picker) with its test
- **Apps**
  - Core: `lib/src/support/support.dart` (screens, models, live updates), `SupportEvent` in the live client, `CategoryArt`, `SpotArt`, and `EmptyView(art:)`
  - Each app: `/support` and `/support/:id` routes, the Account menu item, and notification handling for support replies
