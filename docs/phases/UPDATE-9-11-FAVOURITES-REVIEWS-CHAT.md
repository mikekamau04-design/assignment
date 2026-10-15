# Updates 9–11: favourites and order again, product reviews, rider ↔ customer chat and masked calls

| | |
|---|---|
| **Asked for** | "Favourites and 'order again'." "Product reviews." "Customer ↔ rider chat or masked calls (the rider sees the customer's real phone number)." |
| **Decision (2026-10-15)** | Chat in the apps **plus** masked calls through an Africa's Talking virtual number. |
| **Tests** | API: favourites and order again 4 new; product reviews 3 new; chat and calls 5 new. The existing delivery and rating tests were updated: no phone numbers; products can still be reviewed after the shops are rated. Customer app: favourites, order again, reviewing a product, chat. Rider app: masked call instead of the phone number. |

## Update 9: favourites and order again

**Favourites (customer app):**
- **A heart** on every product page and shop page saves it. Tap it again to remove it.
- **Account → Favourites** has two tabs, **Products** and **Shops**, newest first.
- **Saved things too far from the current delivery address** show **"Too far to deliver"**, and their quick-add button is off.
- **Only the customer sees them.** They're removed with the account.

**Order again:**
- **Every past order** (anything after payment) has an **Order again** button.
- **It puts the items back in the cart:**
  - the same size, weight or colour that was chosen
  - the same quantity, or what's left when there's less now
- **Anything that couldn't be added is listed with the reason**, for example "Only 1 of 3 left", "No longer for sale", "Now sold in options: choose one on the product page", "The shop is too far from your delivery address". Then the cart opens.

| API | |
|---|---|
| `GET /customers/me/favourites?addressId` | Saved products and shops, each with `deliversHere` |
| `GET /customers/me/favourites/ids` | Just the ids, used to draw the hearts |
| `PUT` / `DELETE /customers/me/favourites/products/:id` and `/shops/:id` | Save or remove |
| `POST /orders/:id/reorder { addressId? }` | Returns `{ added, skipped, cart }` |

Migration `0031_favourites.sql`: `favourite_products`, `favourite_shops`.

## Update 10: product reviews

**Customer:**
- **After delivery, "Rate your order"** also lists **the products received**. Each can get stars and an optional review, alongside the shops and the rider.
- **The usual rules apply:**
  - only items from shop parts that were delivered
  - within the **30-day** rating window
  - once per order and product
  - reviews with phone numbers or links are held for moderation automatically
- **The product page** shows its stars ("from 12 buyers") and the latest reviews. Reviewers' names are shortened, e.g. "Wanjiku K.".

**Shop:**
- Reviews of its products appear in the seller app's reviews list, marked **"About <product>"**.
- It can report one, as with shop reviews.

**Admin:**
- **Ratings & reviews** has a **Products** filter. Product reviews are hidden or restored with the existing audited moderation.
- **A hidden review's stars still count.**

| API | |
|---|---|
| `POST /orders/:id/ratings` | Takes `products: [{productId, stars, review?}]` |
| `GET /orders/:id/ratings` | Lists the `products` to review |
| `GET /products/:id/reviews` | New: rating summary and visible reviews |
| Product responses | `rating: { average, count }` |
| Admin `GET /admin/ratings` | `target=PRODUCT` |

Migration `0032_product_reviews.sql`:
- `ratings.product_id`; a rating is about exactly one shop, rider or product
- `products.rating_avg` and `rating_count`, kept up to date by the same trigger as shops and riders

## Update 11: rider ↔ customer chat and masked calls

**Phone numbers are no longer shown either way:**
- The rider's delivery screen no longer has the customer's number.
- The customer's tracking screen no longer has the rider's number.
- Admins still see numbers (they need them).
- Shops still see the rider's number for pickups, as before.

**Chat:**
- **Customer:** tracking → **Message**.
- **Rider:** the drop-off card → **Message**.
- **Messages arrive live** on the chat screen, and as a phone notification ("Message from your rider…"). Tapping the notification opens the chat. Read receipts show **"Read"**.
- **When it's open:** while a rider is assigned, and for **one hour after delivery**. It is closed for cancelled or failed deliveries.

**Masked calls:**
1. The customer taps **Call the rider**, or the rider taps **Call the customer**. The screen says *"We are calling your phone now. Answer, and we will connect you to Juma."*
2. AfriCart asks Africa's Talking to ring **the caller's own phone** from the **virtual number**.
3. When they answer, Africa's Talking asks AfriCart's voice callback what to do. AfriCart answers: connect to the other person.
4. **The other person also sees only the virtual number.**

**Limits and checks:**
- At most **5 call requests per person per delivery in 10 minutes**.
- Calls only connect while the delivery is open.
- The callback needs a secret token in its URL. A forged one gets a 404.
- Every call is recorded (who called, how long, completed or not), but never the phone numbers in the app responses.

**Setting up real calls:**
1. In Africa's Talking, buy a **Voice virtual number**.
2. Set its callback URL to `https://<api>/api/v1/voice/callback/<VOICE_CALLBACK_TOKEN>`.
3. On the API server, set:
   ```
   VOICE_PROVIDER=africastalking
   AT_VOICE_NUMBER=+2547...         # the virtual number
   VOICE_CALLBACK_TOKEN=...         # random, 32+ characters
   ```
   It also uses the existing `AT_USERNAME` and `AT_API_KEY`.

**Production safety:**
- The API refuses to start in production with `VOICE_PROVIDER=simulated`.
- `VOICE_PROVIDER=none` keeps chat only, and the apps hide **Call**.
- **Calls cost a few shillings per minute.** AfriCart pays, as decided.

| API | |
|---|---|
| `GET` / `POST /orders/:id/messages`, `POST /orders/:id/call` | Customer app |
| `GET` / `POST /deliveries/:id/messages`, `POST /deliveries/:id/call` | Rider app |
| `POST /voice/callback/:token` | Africa's Talking (public, secret token; answers in XML) |

Migration `0033_delivery_chat_calls.sql`: `delivery_messages`, `call_sessions`.

**Not checked against the real service:** the Africa's Talking call flow follows their Voice API documentation and is tested with a simulator. Try it with the sandbox before launch.
