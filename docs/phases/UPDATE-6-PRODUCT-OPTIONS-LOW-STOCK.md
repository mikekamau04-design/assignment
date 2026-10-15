# Update 6: product options (size, weight, colour) and low-stock alerts

| | |
|---|---|
| **Asked for** | "Product options such as size, colour or weight, plus low-stock alerts for vendors." |
| **Result** | Vendors can sell a product in options, such as Size S / M / L or Weight 1 kg / 2 kg, each with its own price and stock. Customers must choose one before adding it to the cart. Vendors are alerted when stock runs low. |
| **Tests** | API: 10 new (options, the cart, checkout, payment, a declined order restocking the option, sold out only when every option is, editing, low-stock alerts once / again after restocking / per option / off). Customer app: choosing an option. Seller app: the options editor and the "Running low" filter. |

## How options work

**Vendor:**
- Editing a product offers **"Sold in sizes, weights or colours? Add options"**.
- That opens **Sizes, weights or colours**:
  - what they are called ("Size", "Weight"...)
  - two or more options, each with a name, price and stock
- Saving sends the whole list at once: `PUT /vendors/me/products/:id/options`.
- Options keep their identity when renamed or repriced, so carts and past orders stay linked.
- A removed option is hidden, not deleted. It can't be removed while it is held for an unpaid order.
- **Remove all options** turns the product back into one price and one stock.

**Customer:**
- The product shows **"From KES 120"** when options are priced differently.
- Under the price there are chips such as **1 kg · KES 120**, **2 kg · KES 220** and **5 kg · sold out**.
- **Add** is disabled until an option is chosen. Then it shows that option's price and stock.
- Quick-add buttons on product cards open the product page for products with options.

**Behind the scenes:**
- Each option is its own cart line, with its own stock check.
- The order line is saved as **"Tomatoes · 2 kg"**, so every existing screen (shop orders, rider pickups, the customer's order) shows the option. The option's id and label are also stored separately.
- **Stock** lives on each option. A database trigger keeps the product's total stock, total held stock and lowest price up to date, so search, "in stock", reports and the dashboard keep working unchanged.
- **A product is sold out only when every option is.**
- **All stock moves go through one helper** (`stock.service`): holding stock at checkout, selling it on payment, releasing it when payment never comes, and returning it when a shop declines.

## Low-stock alerts

- **Each product has an alert level.** The default is **5**, and **0** turns alerts off. Vendors set it on the product form: "Alert me when stock falls to…".
- **When a sale brings stock to that level or below,** the vendor gets one notification:
  - "Tomatoes (2 kg) at Mama Njeri Groceries: only 3 left."
  - or "… is sold out".
- **For a product with options,** each option is checked on its own.
- **It's sent once per drop.** The alert re-arms when the vendor restocks above the level, or when a declined order puts stock back.
- **The vendor's product list:**
  - has a **Running low** filter (`GET /vendors/me/products?lowStock=true`)
  - shows a **Running low** badge on each product at or below its level

## API

| Change | Detail |
|---|---|
| Product responses | `optionName`, `options[]` (`id`, `label`, `price`, `inStock`, `availableQuantity`; vendors also see `stockQuantity`, `reservedQuantity` and `sku`). Vendors also get `lowStockThreshold` and `lowStock`. |
| `PUT /vendors/me/products/:id/options` | New: `{ optionName, options: [{id?, label, priceCents, stockQuantity, sku?}] }`. Send 0 options, or 2–50. With 0, also send `priceCents` and `stockQuantity`. |
| `PATCH /vendors/me/products/:id` | Takes `lowStockThreshold`. Price and stock of a product with options are refused (`USE_OPTIONS`). |
| `POST /cart/items` | Takes `optionId`, which is required for a product with options (`OPTION_REQUIRED`). Cart items show `optionId` and `optionLabel`. |
| Order items | `optionId` and `optionLabel` |

**Database** (migration `0028_product_options.sql`):
- `product_options`, with the totals trigger
- `products.option_name` and `low_stock_threshold`
- `option_id` on cart items, order items and stock holds
- `low_stock_alerts`, which makes sure each drop is reported only once

## Also fixed

- **Narrow phones:** the product page's shop row (rating · distance) no longer overflows.
- **Error codes:** codes that weren't registered used to become "internal error" 500s. These are now registered: `EMAIL_REQUIRED` and `PAYMENT_METHOD_UNAVAILABLE` (from UPDATE-5), and `OPTION_REQUIRED`, `USE_OPTIONS` and `PROMO_INVALID`.
- **The card start error** no longer says "M-Pesa".
