'use strict';

/**
 * Favourites and "order again" (UPDATE-9).
 *   Favourites: a customer's saved products and shops (their hearts). The list shows them
 *   whatever the distance, with whether each can be ordered from the delivery address.
 *   Order again: the items of a past order go back into the cart, as far as they are still
 *   for sale (same option, quantity capped by stock); the rest is reported, not hidden.
 */

const db = require('../config/database');
const products = require('../models/product.model');
const cart = require('./cart.service');
const discovery = require('./discovery.service');
const AppError = require('../utils/AppError');
const { publicUrl } = require('../utils/media');

const LIVE_SHOP = `s.deleted_at IS NULL AND s.approval_status = 'APPROVED'
  AND EXISTS (SELECT 1 FROM vendors v WHERE v.user_id = s.vendor_id AND v.account_status = 'ACTIVE')`;

/** The ids only: the apps keep them to draw filled hearts everywhere without asking each time. */
async function ids(customerId) {
  const { rows } = await db.query(
    `SELECT 'PRODUCT' AS kind, product_id AS id FROM favourite_products WHERE customer_id = $1
     UNION ALL SELECT 'SHOP', shop_id FROM favourite_shops WHERE customer_id = $1`,
    [customerId],
  );
  return {
    products: rows.filter((r) => r.kind === 'PRODUCT').map((r) => r.id),
    shops: rows.filter((r) => r.kind === 'SHOP').map((r) => r.id),
  };
}

/**
 * The saved products and shops, newest first. With a delivery point, each says how far it is
 * and whether it can be ordered from there (within the shopping radius).
 */
async function list(customerId, origin = null) {
  const radius = await discovery.radiusMetres();
  const point = origin ? [origin.lat, origin.lng] : [null, null];
  const { rows: p } = await db.query(
    `SELECT ${products.PRODUCT_SELECT},
            s.id AS shop_id, s.name::text AS shop_name, s.slug AS shop_slug, s.logo_key AS shop_logo_key,
            s.rating_avg AS shop_rating_avg, s.rating_count AS shop_rating_count, shop_is_accepting_orders(s.id) AS open_now,
            CASE WHEN $2::float8 IS NULL THEN NULL
                 ELSE ST_Distance(s.location, ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography) END AS distance_m
       FROM favourite_products f
       JOIN products p ON p.id = f.product_id
       JOIN categories cat ON cat.id = p.category_id
       JOIN subcategories sub ON sub.id = p.subcategory_id
       JOIN shops s ON s.id = p.shop_id
      WHERE f.customer_id = $1 AND p.deleted_at IS NULL AND p.status IN ('ACTIVE', 'OUT_OF_STOCK') AND ${LIVE_SHOP}
      ORDER BY f.created_at DESC`,
    [customerId, ...point],
  );
  const { rows: s } = await db.query(
    `SELECT s.id, s.name::text AS name, s.slug, s.logo_key, s.banner_key, s.rating_avg, s.rating_count,
            cat.name::text AS category_name, s.primary_category_id, shop_is_accepting_orders(s.id) AS open_now,
            CASE WHEN $2::float8 IS NULL THEN NULL
                 ELSE ST_Distance(s.location, ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography) END AS distance_m
       FROM favourite_shops f
       JOIN shops s ON s.id = f.shop_id
       LEFT JOIN categories cat ON cat.id = s.primary_category_id
      WHERE f.customer_id = $1 AND ${LIVE_SHOP}
      ORDER BY f.created_at DESC`,
    [customerId, ...point],
  );
  const km = (m) => (m === null || m === undefined ? null : Math.round(m / 100) / 10);
  const reachable = (m) => (m === null || m === undefined ? null : m <= radius);
  return {
    products: p.map((r) => ({
      ...products.toApi(r),
      shop: {
        id: r.shop_id,
        name: r.shop_name,
        slug: r.shop_slug,
        logoUrl: publicUrl(r.shop_logo_key),
        distanceKm: km(r.distance_m),
        openNow: r.open_now,
        rating: { average: r.shop_rating_avg, count: r.shop_rating_count },
      },
      // Can it be ordered to this address? (Shops further than the radius cannot deliver.)
      deliversHere: reachable(r.distance_m),
    })),
    shops: s.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      category: { id: r.primary_category_id, name: r.category_name },
      logoUrl: publicUrl(r.logo_key),
      bannerUrl: publicUrl(r.banner_key),
      rating: { average: r.rating_avg, count: r.rating_count },
      distanceKm: km(r.distance_m),
      openNow: r.open_now,
      deliversHere: reachable(r.distance_m),
    })),
  };
}

async function addProduct(customerId, productId) {
  const { rows } = await db.query(`SELECT 1 FROM products WHERE id = $1 AND deleted_at IS NULL`, [productId]);
  if (!rows.length) throw new AppError('NOT_FOUND', 'Product not found.');
  await db.query(`INSERT INTO favourite_products (customer_id, product_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [
    customerId,
    productId,
  ]);
}

async function addShop(customerId, shopId) {
  const { rows } = await db.query(`SELECT 1 FROM shops s WHERE s.id = $1 AND ${LIVE_SHOP}`, [shopId]);
  if (!rows.length) throw new AppError('NOT_FOUND', 'Shop not found.');
  await db.query(`INSERT INTO favourite_shops (customer_id, shop_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [
    customerId,
    shopId,
  ]);
}

async function removeProduct(customerId, productId) {
  await db.query('DELETE FROM favourite_products WHERE customer_id = $1 AND product_id = $2', [customerId, productId]);
}

async function removeShop(customerId, shopId) {
  await db.query('DELETE FROM favourite_shops WHERE customer_id = $1 AND shop_id = $2', [customerId, shopId]);
}

/**
 * Order again: puts a past order's items back in the cart. Each line is added on its own;
 * a line that cannot be added is reported with the reason, and the others still go in.
 */
async function reorder(customerId, orderId, origin = null) {
  const { rows: order } = await db.query('SELECT id FROM orders WHERE id = $1 AND customer_id = $2', [
    orderId,
    customerId,
  ]);
  if (!order.length) throw new AppError('NOT_FOUND', 'Order not found.');
  const { rows: lines } = await db.query(
    `SELECT oi.product_id, oi.option_id, oi.product_name, oi.quantity
       FROM order_items oi JOIN order_vendors ov ON ov.id = oi.order_vendor_id
      WHERE ov.order_id = $1 ORDER BY oi.created_at`,
    [orderId],
  );
  const added = [];
  const skipped = [];
  const REASONS = {
    PRODUCT_UNAVAILABLE: 'No longer for sale',
    OPTION_REQUIRED: 'Now sold in options: choose one on the product page',
    VENDOR_OUTSIDE_RADIUS: 'The shop is too far from your delivery address',
    TOO_MANY_VENDORS: 'Your cart already has the most shops one order can take',
    CART_LIMIT_REACHED: 'Your cart is full',
  };
  for (const l of lines) {
    try {
      await cart.addItem(customerId, { productId: l.product_id, optionId: l.option_id, quantity: l.quantity }, origin);
      added.push({ name: l.product_name, quantity: l.quantity });
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      // Not enough left: take what there is.
      const left = err.errorCode === 'INSUFFICIENT_STOCK' ? Number(err.details?.availableQuantity ?? 0) : 0;
      if (left > 0) {
        try {
          await cart.addItem(customerId, { productId: l.product_id, optionId: l.option_id, quantity: left }, origin);
          added.push({ name: l.product_name, quantity: left });
          skipped.push({ name: l.product_name, reason: `Only ${left} of ${l.quantity} left` });
          continue;
        } catch (again) {
          if (!(again instanceof AppError)) throw again;
        }
      }
      skipped.push({
        name: l.product_name,
        reason:
          err.errorCode === 'INSUFFICIENT_STOCK'
            ? 'Sold out'
            : REASONS[err.errorCode] || err.message || 'Could not be added',
      });
    }
  }
  return { added, skipped, cart: await cart.view(customerId, origin) };
}

module.exports = { ids, list, addProduct, addShop, removeProduct, removeShop, reorder };
