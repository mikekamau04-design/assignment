'use strict';

/**
 * What customers can browse: products from approved shops within their radius.
 * The radius is enforced here for every list and product page (business rule 2).
 *
 * Product search ranking (sort=relevance):
 *   60% text relevance (full-text match on name/description, typo-tolerant name match)
 *   25% distance of the shop (1 at the customer, 0 at the radius edge)
 *   15% shop open right now
 * In-stock products always come before out-of-stock ones.
 *
 * sort=popular ("Hot right now" on the customer's home screen): units sold in the last
 * 30 days on paid orders that were not declined or cancelled, within the customer's radius.
 */

const db = require('../config/database');
const products = require('../models/product.model');
const discovery = require('./discovery.service');
const AppError = require('../utils/AppError');
const { publicUrl } = require('../utils/media');

const VISIBLE_STATUSES = "('ACTIVE', 'OUT_OF_STOCK')";

function escapeLike(text) {
  return text.replace(/[\\%_]/g, '\\$&');
}

function shopCard(r) {
  return {
    id: r.shop_id,
    name: r.shop_name,
    slug: r.shop_slug,
    logoUrl: publicUrl(r.shop_logo_key),
    distanceKm: Math.round(r.distance_m / 100) / 10,
    openNow: r.open_now,
    rating: { average: r.shop_rating_avg, count: r.shop_rating_count },
  };
}

// Applied to the finished rows, so it uses column names, not table aliases.
const ORDER_BY = {
  relevance: 'in_stock DESC, (0.6 * relevance + 0.25 * (1 - distance_m / $3::float8) + 0.15 * open_now::int) DESC, id',
  price_asc: 'in_stock DESC, unit_price_cents ASC, id',
  price_desc: 'in_stock DESC, unit_price_cents DESC, id',
  distance: 'in_stock DESC, distance_m ASC, id',
  newest: 'in_stock DESC, created_at DESC, id',
  popular: 'in_stock DESC, sold_recently DESC, relevance DESC, id',
};

/**
 * @param origin {lat, lng}
 * @param filters {q, categoryId, subcategoryId, shopId, sort, page, limit}
 */
async function search(origin, { q, categoryId, subcategoryId, shopId, sort = 'relevance', page = 1, limit = 20 }) {
  const radius = await discovery.radiusMetres();
  const term = q ? q.trim() : null;
  const { rows } = await db.query(
    `WITH o AS (SELECT ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography AS g),
     shops_in_range AS (
       SELECT s.id, s.name::text AS name, s.slug, s.logo_key, s.rating_avg, s.rating_count,
              ST_Distance(s.location, o.g) AS distance_m, shop_is_accepting_orders(s.id) AS open_now
         FROM shops s
         JOIN vendors v ON v.user_id = s.vendor_id AND v.account_status = 'ACTIVE' AND s.approval_status = 'APPROVED'
         CROSS JOIN o
        WHERE s.deleted_at IS NULL AND ST_DWithin(s.location, o.g, $3::float8)
          AND ($8::uuid IS NULL OR s.id = $8)
     )
     SELECT * FROM (
     SELECT ${products.PRODUCT_SELECT},
            si.id AS shop_id, si.name AS shop_name, si.slug AS shop_slug, si.logo_key AS shop_logo_key,
            si.rating_avg AS shop_rating_avg, si.rating_count AS shop_rating_count, si.distance_m, si.open_now,
            (p.status = 'ACTIVE' AND p.stock_qty > p.reserved_qty) AS in_stock,
            CASE WHEN $4::text IS NULL THEN 1.0
                 ELSE greatest(
                   least(1.0, ts_rank_cd(p.search_vector, websearch_to_tsquery('simple', $4)) * 5),
                   similarity(p.name, $4),
                   CASE WHEN p.name ILIKE '%' || $5 || '%' THEN 0.8 ELSE 0 END)
            END::float8 AS relevance,
            (SELECT coalesce(sum(oi.quantity), 0)::int
               FROM order_items oi
               JOIN order_vendors ov ON ov.id = oi.order_vendor_id
               JOIN orders ord ON ord.id = ov.order_id
              WHERE oi.product_id = p.id
                AND oi.created_at > now() - interval '30 days'
                AND ord.payment_status IN ('SUCCESSFUL', 'PARTIALLY_REFUNDED')
                AND ov.status NOT IN ('REJECTED', 'CANCELLED')) AS sold_recently
       ${products.PRODUCT_FROM}
       JOIN shops_in_range si ON si.id = p.shop_id
      WHERE p.deleted_at IS NULL AND p.status IN ${VISIBLE_STATUSES}
        AND ($6::int IS NULL OR p.category_id = $6)
        AND ($7::int IS NULL OR p.subcategory_id = $7)
        AND ($4::text IS NULL
             OR p.search_vector @@ websearch_to_tsquery('simple', $4)
             OR p.name % $4
             OR p.name ILIKE '%' || $5 || '%')
     ) ranked
      ORDER BY ${ORDER_BY[sort] || ORDER_BY.relevance}
      LIMIT $9 OFFSET $10`,
    [
      origin.lat,
      origin.lng,
      radius,
      term,
      term ? escapeLike(term) : null,
      categoryId ?? null,
      subcategoryId ?? null,
      shopId ?? null,
      limit + 1,
      (page - 1) * limit,
    ],
  );
  const hasMore = rows.length > limit;
  return {
    items: rows
      .slice(0, limit)
      .map((r) => ({ ...products.toApi(r), soldLast30Days: r.sold_recently, shop: shopCard(r) })),
    meta: { page, limit, hasMore, radiusKm: radius / 1000 },
  };
}

/** Products of one shop (the shop page). Refuses shops outside the radius. */
async function shopProducts(slug, origin, filters) {
  const shop = await discovery.shopDetail(slug, origin); // throws NOT_FOUND / VENDOR_OUTSIDE_RADIUS
  return search(origin, { ...filters, shopId: shop.id, sort: filters.sort || 'newest' });
}

/** One product page. Counts an anonymous view (county only) for analytics. */
async function productDetail(productId, origin, { countyId = null } = {}) {
  const radius = await discovery.radiusMetres();
  const { rows } = await db.query(
    `SELECT ${products.PRODUCT_SELECT},
            s.id AS shop_id, s.name::text AS shop_name, s.slug AS shop_slug, s.logo_key AS shop_logo_key,
            s.rating_avg AS shop_rating_avg, s.rating_count AS shop_rating_count,
            ST_Distance(s.location, ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography) AS distance_m,
            shop_is_accepting_orders(s.id) AS open_now
       ${products.PRODUCT_FROM}
       JOIN shops s ON s.id = p.shop_id AND s.deleted_at IS NULL
       JOIN vendors v ON v.user_id = s.vendor_id AND v.account_status = 'ACTIVE' AND s.approval_status = 'APPROVED'
      WHERE p.id = $1 AND p.deleted_at IS NULL AND p.status IN ${VISIBLE_STATUSES}`,
    [productId, origin.lat, origin.lng],
  );
  const r = rows[0];
  if (!r) throw new AppError('NOT_FOUND', 'Product not found.');
  if (r.distance_m > radius) {
    throw new AppError(
      'VENDOR_OUTSIDE_RADIUS',
      `This product's shop is ${Math.round(r.distance_m / 1000)} km away, outside your delivery area.`,
    );
  }
  await db.query('INSERT INTO product_views (product_id, county_id) VALUES ($1, $2)', [productId, countyId]);
  return { ...products.toApi(r), shop: shopCard(r) };
}

module.exports = { search, shopProducts, productDetail };
