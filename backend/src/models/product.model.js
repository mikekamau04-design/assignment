'use strict';

/** SQL for products and their images. */

const { publicUrl } = require('../utils/media');

/** Images as a JSON array, in display order. */
const IMAGES_JSON = `
  (SELECT coalesce(json_agg(json_build_object('id', pi.id, 'key', pi.storage_key, 'width', pi.width, 'height', pi.height)
                            ORDER BY pi.sort_order, pi.created_at), '[]'::json)
     FROM product_images pi WHERE pi.product_id = p.id) AS images`;

/** Options (size, weight, colour...) as a JSON array, in display order (UPDATE-6). */
const OPTIONS_JSON = `
  (SELECT coalesce(json_agg(json_build_object('id', o.id, 'label', o.label, 'price', o.unit_price_cents,
                                              'stock', o.stock_qty, 'reserved', o.reserved_qty, 'sku', o.sku)
                            ORDER BY o.sort_order, o.created_at), '[]'::json)
     FROM product_options o WHERE o.product_id = p.id AND o.deleted_at IS NULL) AS options`;

const PRODUCT_SELECT = `
  p.id, p.shop_id, p.name, p.description, p.unit_price_cents, p.stock_qty, p.reserved_qty, p.sku, p.status,
  p.moderation_reason, p.approved_at, p.created_at, p.updated_at, p.deleted_at,
  p.category_id, cat.name::text AS category_name, p.subcategory_id, sub.name::text AS subcategory_name,
  p.option_name, p.low_stock_threshold, p.rating_avg, p.rating_count,
  ${IMAGES_JSON},
  ${OPTIONS_JSON}`;

const PRODUCT_FROM = `
  FROM products p
  JOIN categories cat ON cat.id = p.category_id
  JOIN subcategories sub ON sub.id = p.subcategory_id`;

/** The product as every API returns it. */
function toApi(r, { forVendor = false } = {}) {
  const available = Math.max(0, r.stock_qty - r.reserved_qty);
  const product = {
    id: r.id,
    name: r.name,
    description: r.description,
    price: { amountCents: r.unit_price_cents, currency: 'KES' },
    category: { id: r.category_id, name: r.category_name },
    subcategory: { id: r.subcategory_id, name: r.subcategory_name },
    images: (r.images || []).map((i) => ({ id: i.id, url: publicUrl(i.key), width: i.width, height: i.height })),
    inStock: r.status === 'ACTIVE' && available > 0,
    availableQuantity: available,
    status: r.status,
    // With options, `price` is the lowest option price ("from KES ...") and each option has its own.
    // Verified buyers' stars (UPDATE-10).
    rating: { average: Number(r.rating_avg ?? 0), count: r.rating_count ?? 0 },
    optionName: r.option_name ?? null,
    options: (r.options || []).map((o) => {
      const left = Math.max(0, o.stock - o.reserved);
      return {
        id: o.id,
        label: o.label,
        price: { amountCents: o.price, currency: 'KES' },
        inStock: r.status === 'ACTIVE' && left > 0,
        availableQuantity: left,
        ...(forVendor ? { stockQuantity: o.stock, reservedQuantity: o.reserved, sku: o.sku } : {}),
      };
    }),
  };
  if (forVendor) {
    const low = r.low_stock_threshold;
    const lowLines = (r.options || []).length
      ? r.options.filter((o) => o.stock - o.reserved <= low).length
      : available <= low
        ? 1
        : 0;
    Object.assign(product, {
      lowStockThreshold: low,
      // Something is at or below its low-stock level (the vendor's "running low" list).
      lowStock: low > 0 && lowLines > 0,
      sku: r.sku,
      stockQuantity: r.stock_qty,
      reservedQuantity: r.reserved_qty,
      approved: Boolean(r.approved_at),
      moderationReason: r.moderation_reason,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    });
  }
  return product;
}

async function findOwned(q, shopId, productId, { forUpdate = false } = {}) {
  const { rows } = await q.query(
    `SELECT ${PRODUCT_SELECT} ${PRODUCT_FROM}
      WHERE p.id = $2 AND p.shop_id = $1 AND p.deleted_at IS NULL ${forUpdate ? 'FOR UPDATE OF p' : ''}`,
    [shopId, productId],
  );
  return rows[0] || null;
}

async function findById(q, productId, { forUpdate = false } = {}) {
  const { rows } = await q.query(
    `SELECT ${PRODUCT_SELECT} ${PRODUCT_FROM} WHERE p.id = $1 ${forUpdate ? 'FOR UPDATE OF p' : ''}`,
    [productId],
  );
  return rows[0] || null;
}

/** True if the subcategory is active and belongs to the (active) category. */
async function categoryPairValid(q, categoryId, subcategoryId) {
  const { rows } = await q.query(
    `SELECT 1 FROM subcategories s JOIN categories c ON c.id = s.category_id
      WHERE s.id = $2 AND c.id = $1 AND s.is_active AND c.is_active`,
    [categoryId, subcategoryId],
  );
  return rows.length > 0;
}

async function imageCount(q, productId) {
  const { rows } = await q.query('SELECT count(*) AS n FROM product_images WHERE product_id = $1', [productId]);
  return rows[0].n;
}

module.exports = {
  PRODUCT_SELECT,
  PRODUCT_FROM,
  IMAGES_JSON,
  toApi,
  findOwned,
  findById,
  categoryPairValid,
  imageCount,
};
