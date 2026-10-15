'use strict';

/**
 * The multi-vendor cart (Section 12): one cart holding products from several
 * shops, shown grouped by shop.
 *
 * The cart never trusts what it stored earlier: every read re-checks each item
 * against the live product (price, stock, status), the shop (open, approved)
 * and - when a delivery address is given - the shopping radius. Problems are
 * reported per item so the app can show exactly what to fix; checkout (Phase 8)
 * refuses to proceed while any remain.
 */

const db = require('../config/database');
const settings = require('./settings.service');
const discovery = require('./discovery.service');
const AppError = require('../utils/AppError');
const { publicUrl } = require('../utils/media');

async function cartId(q, customerId) {
  const { rows } = await q.query(
    `INSERT INTO cart (customer_id) VALUES ($1)
     ON CONFLICT (customer_id) DO UPDATE SET updated_at = now()
     RETURNING id`,
    [customerId],
  );
  return rows[0].id;
}

/**
 * A product customers can currently buy (approved shop, visible product), with the stock
 * left for the chosen option (UPDATE-6). A product with options must be bought as one of them.
 */
async function purchasableProduct(q, productId, optionId = null) {
  const { rows } = await q.query(
    `SELECT p.id, p.shop_id, p.status, p.deleted_at, s.name::text AS shop_name,
            EXISTS (SELECT 1 FROM product_options x WHERE x.product_id = p.id AND x.deleted_at IS NULL) AS has_options,
            o.id AS option_id, o.deleted_at AS option_deleted_at,
            CASE WHEN o.id IS NULL THEN p.stock_qty - p.reserved_qty ELSE o.stock_qty - o.reserved_qty END AS available
       FROM products p
       JOIN shops s ON s.id = p.shop_id AND s.deleted_at IS NULL
       JOIN vendors v ON v.user_id = s.vendor_id AND v.account_status = 'ACTIVE' AND s.approval_status = 'APPROVED'
       LEFT JOIN product_options o ON o.id = $2 AND o.product_id = p.id
      WHERE p.id = $1`,
    [productId, optionId],
  );
  const p = rows[0];
  if (!p || p.deleted_at || p.status !== 'ACTIVE') throw new AppError('PRODUCT_UNAVAILABLE');
  if (optionId && (!p.option_id || p.option_deleted_at)) {
    throw new AppError('PRODUCT_UNAVAILABLE', 'That option is no longer available.');
  }
  if (!optionId && p.has_options) throw new AppError('OPTION_REQUIRED', 'Choose an option (for example a size) first.');
  return p;
}

/**
 * Full cart with live validation.
 * @param origin optional {lat, lng} of the delivery address, to check the radius
 */
async function view(customerId, origin = null) {
  const radius = await discovery.radiusMetres();
  const maxVendors = Number(await settings.get('delivery.max_vendors_per_order'));
  const { rows } = await db.query(
    `SELECT ci.id AS item_id, ci.quantity, ci.created_at AS added_at,
            p.id AS product_id, o.id AS option_id, o.label AS option_label,
            CASE WHEN o.id IS NULL THEN p.name::text ELSE p.name || ' · ' || o.label END AS name,
            coalesce(o.unit_price_cents, p.unit_price_cents) AS unit_price_cents,
            CASE WHEN o.id IS NULL THEN p.stock_qty - p.reserved_qty ELSE o.stock_qty - o.reserved_qty END AS available,
            p.status, coalesce(p.deleted_at, o.deleted_at) AS deleted_at,
            (o.id IS NULL AND EXISTS (SELECT 1 FROM product_options x WHERE x.product_id = p.id AND x.deleted_at IS NULL)) AS needs_option,
            (SELECT storage_key FROM product_images pi WHERE pi.product_id = p.id ORDER BY sort_order, created_at LIMIT 1) AS image_key,
            s.id AS shop_id, s.name::text AS shop_name, s.slug AS shop_slug, s.logo_key AS shop_logo_key,
            (v.account_status = 'ACTIVE' AND s.deleted_at IS NULL AND s.approval_status = 'APPROVED') AS shop_approved,
            shop_is_accepting_orders(s.id) AS accepting,
            CASE WHEN $2::float8 IS NULL THEN NULL
                 ELSE ST_Distance(s.location, ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography) END AS distance_m
       FROM cart c
       JOIN cart_items ci ON ci.cart_id = c.id
       JOIN products p ON p.id = ci.product_id
       LEFT JOIN product_options o ON o.id = ci.option_id
       JOIN shops s ON s.id = p.shop_id
       JOIN vendors v ON v.user_id = s.vendor_id
      WHERE c.customer_id = $1
      ORDER BY s.name, ci.created_at`,
    [customerId, origin ? origin.lat : null, origin ? origin.lng : null],
  );

  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.shop_id)) {
      const withinRadius = r.distance_m === null ? null : r.distance_m <= radius;
      const shopIssues = [];
      if (!r.shop_approved) shopIssues.push('SHOP_UNAVAILABLE');
      else if (!r.accepting) shopIssues.push('SHOP_CLOSED');
      if (withinRadius === false) shopIssues.push('OUTSIDE_RADIUS');
      groups.set(r.shop_id, {
        shop: {
          id: r.shop_id,
          name: r.shop_name,
          slug: r.shop_slug,
          logoUrl: publicUrl(r.shop_logo_key),
          acceptingOrders: r.accepting,
          distanceKm: r.distance_m === null ? null : Math.round(r.distance_m / 100) / 10,
          withinRadius,
        },
        issues: shopIssues,
        items: [],
        subtotalCents: 0,
      });
    }
    const g = groups.get(r.shop_id);
    const issues = [];
    if (r.deleted_at || !['ACTIVE', 'OUT_OF_STOCK'].includes(r.status)) issues.push('PRODUCT_UNAVAILABLE');
    else if (r.needs_option)
      issues.push('CHOOSE_OPTION'); // options were added after it went in the cart
    else if (r.available <= 0 || r.status === 'OUT_OF_STOCK') issues.push('OUT_OF_STOCK');
    else if (r.quantity > r.available) issues.push('INSUFFICIENT_STOCK');
    const lineTotal = r.unit_price_cents * r.quantity;
    g.items.push({
      id: r.item_id,
      productId: r.product_id,
      optionId: r.option_id,
      optionLabel: r.option_label,
      name: r.name,
      imageUrl: publicUrl(r.image_key),
      unitPrice: { amountCents: r.unit_price_cents, currency: 'KES' },
      quantity: r.quantity,
      availableQuantity: Math.max(0, r.available),
      lineTotalCents: lineTotal,
      issues,
    });
    if (!issues.length) g.subtotalCents += lineTotal;
  }

  const shops = [...groups.values()];
  const issueCount = shops.reduce((n, g) => n + g.issues.length + g.items.reduce((m, i) => m + i.issues.length, 0), 0);
  const vendorCount = shops.length;
  const cartIssues = [];
  if (vendorCount > maxVendors) cartIssues.push('TOO_MANY_VENDORS');
  return {
    shops,
    summary: {
      itemCount: rows.reduce((n, r) => n + r.quantity, 0),
      vendorCount,
      maxVendors,
      itemsSubtotalCents: shops.reduce((n, g) => n + (g.issues.length ? 0 : g.subtotalCents), 0),
      currency: 'KES',
      issues: cartIssues,
      canCheckout: rows.length > 0 && issueCount === 0 && cartIssues.length === 0 && origin !== null,
      // Only "closed right now" stands in the way: the order can still be scheduled for later (UPDATE-8).
      canSchedule:
        rows.length > 0 &&
        origin !== null &&
        cartIssues.length === 0 &&
        shops.every((g) => g.issues.every((i) => i === 'SHOP_CLOSED') && g.items.every((i) => i.issues.length === 0)),
      radiusChecked: origin !== null,
    },
  };
}

async function addItem(customerId, { productId, optionId = null, quantity }, origin = null) {
  await db.withTransaction(async (c) => {
    const id = await cartId(c, customerId);
    await c.query('SELECT id FROM cart WHERE id = $1 FOR UPDATE', [id]); // serialise concurrent adds

    const p = await purchasableProduct(c, productId, optionId);

    if (origin) {
      const problems = await discovery.checkShopsForOrdering(c, [p.shop_id], origin);
      if (problems.some((x) => x.reason === 'OUTSIDE_RADIUS')) throw new AppError('VENDOR_OUTSIDE_RADIUS');
    }

    const { rows: existing } = await c.query(
      'SELECT id, quantity FROM cart_items WHERE cart_id = $1 AND product_id = $2 AND option_id IS NOT DISTINCT FROM $3',
      [id, productId, optionId],
    );
    const newQty = (existing[0] ? existing[0].quantity : 0) + quantity;
    if (newQty > p.available) {
      throw new AppError('INSUFFICIENT_STOCK', `Only ${Math.max(0, p.available)} available.`, {
        details: { availableQuantity: Math.max(0, p.available) },
      });
    }
    if (newQty > 999) throw new AppError('VALIDATION_ERROR', 'Maximum quantity per product is 999.');

    if (!existing[0]) {
      const { rows: counts } = await c.query(
        `SELECT count(*) AS items,
                count(DISTINCT p.shop_id) FILTER (WHERE p.shop_id <> $2) AS other_shops,
                bool_or(p.shop_id = $2) AS has_shop
           FROM cart_items ci JOIN products p ON p.id = ci.product_id WHERE ci.cart_id = $1`,
        [id, p.shop_id],
      );
      const maxItems = Number(await settings.get('cart.max_items', c));
      const maxVendors = Number(await settings.get('delivery.max_vendors_per_order', c));
      if (counts[0].items >= maxItems) throw new AppError('CART_LIMIT_REACHED');
      if (!counts[0].has_shop && counts[0].other_shops >= maxVendors) {
        throw new AppError('TOO_MANY_VENDORS', `One order can include up to ${maxVendors} shops.`);
      }
    }

    // The cart row is locked above, so this check-then-write cannot race.
    if (existing[0]) await c.query('UPDATE cart_items SET quantity = $2 WHERE id = $1', [existing[0].id, newQty]);
    else {
      await c.query('INSERT INTO cart_items (cart_id, product_id, option_id, quantity) VALUES ($1, $2, $3, $4)', [
        id,
        productId,
        optionId,
        newQty,
      ]);
    }
  });
  return view(customerId, origin);
}

async function updateItem(customerId, itemId, quantity, origin = null) {
  await db.withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT ci.id, ci.product_id, ci.option_id FROM cart_items ci JOIN cart ON cart.id = ci.cart_id
        WHERE ci.id = $1 AND cart.customer_id = $2 FOR UPDATE OF ci`,
      [itemId, customerId],
    );
    if (!rows.length) throw new AppError('NOT_FOUND', 'Cart item not found.');
    const p = await purchasableProduct(c, rows[0].product_id, rows[0].option_id);
    if (quantity > p.available) {
      throw new AppError('INSUFFICIENT_STOCK', `Only ${Math.max(0, p.available)} available.`, {
        details: { availableQuantity: Math.max(0, p.available) },
      });
    }
    await c.query('UPDATE cart_items SET quantity = $2 WHERE id = $1', [itemId, quantity]);
  });
  return view(customerId, origin);
}

async function removeItem(customerId, itemId) {
  const { rowCount } = await db.query(
    `DELETE FROM cart_items ci USING cart WHERE ci.cart_id = cart.id AND ci.id = $1 AND cart.customer_id = $2`,
    [itemId, customerId],
  );
  if (!rowCount) throw new AppError('NOT_FOUND', 'Cart item not found.');
  return view(customerId);
}

async function clear(customerId) {
  await db.query('DELETE FROM cart_items ci USING cart WHERE ci.cart_id = cart.id AND cart.customer_id = $1', [
    customerId,
  ]);
  return view(customerId);
}

module.exports = { view, addItem, updateItem, removeItem, clear };
