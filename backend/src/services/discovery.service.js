'use strict';

/**
 * Finding shops a customer may buy from (business rule 2: the shopping radius).
 *
 * The radius is enforced HERE, on the server, for every listing and every shop
 * page; the apps only display what this returns. Checkout (Phase 8) re-checks
 * every shop in the cart with assertShopsWithinRadius().
 *
 * Ranking (Section 21) is a weighted score, never a hard-coded order:
 *   distance     1 at the customer's door, 0 at the edge of the radius
 *   rating       Bayesian average (a new shop with one 5-star review does not
 *                outrank an established 4.7-star shop): (C*m + avg*n) / (C + n) / 5
 *   relevance    text match of the search term on the shop name/description or on a product it
 *                sells in stock (1 when there is no search term)
 *   availability 1 if accepting orders right now, else 0
 * Weights come from the `ranking.vendor_weights` setting (Super Admin).
 */

const db = require('../config/database');
const settings = require('./settings.service');
const AppError = require('../utils/AppError');
const { publicUrl } = require('../utils/media');

// Safety net independent of settings: a mistyped setting can never open the whole country.
const HARD_MAX_RADIUS_KM = 200;
const RATING_PRIOR_MEAN = 3.5;
const RATING_PRIOR_WEIGHT = 5;

async function radiusMetres(q = db) {
  const km = Number(await settings.get('shopping.max_radius_km', q));
  return Math.min(km, HARD_MAX_RADIUS_KM) * 1000;
}

async function rankingWeights(q = db) {
  const raw = await settings.get('ranking.vendor_weights', q);
  const w = {
    distance: Math.max(0, Number(raw.distance) || 0),
    rating: Math.max(0, Number(raw.rating) || 0),
    relevance: Math.max(0, Number(raw.relevance) || 0),
    availability: Math.max(0, Number(raw.availability) || 0),
  };
  const total = w.distance + w.rating + w.relevance + w.availability;
  if (total === 0) return { distance: 1, rating: 0, relevance: 0, availability: 0 };
  return Object.fromEntries(Object.entries(w).map(([k, v]) => [k, v / total]));
}

function escapeLike(text) {
  return text.replace(/[\\%_]/g, '\\$&');
}

function toShopCard(r) {
  return {
    id: r.id,
    name: r.name,
    slug: r.slug,
    description: r.description,
    category: { id: r.primary_category_id, name: r.category_name },
    logoUrl: publicUrl(r.logo_key),
    bannerUrl: publicUrl(r.banner_key),
    rating: { average: r.rating_avg, count: r.rating_count },
    distanceKm: Math.round(r.distance_m / 100) / 10,
    openNow: r.open_now,
    county: { id: r.county_id, name: r.county_name },
    // Shops are public businesses: their pin is shown on maps.
    location: r.lat === undefined || r.lat === null ? null : { lat: r.lat, lng: r.lng },
  };
}

// A shop matches a search if it sells an in-stock, visible product matching the term ("charger").
const SELLS_MATCHING_PRODUCT = `
  SELECT 1 FROM products p
   WHERE p.shop_id = s.id AND p.deleted_at IS NULL AND p.status = 'ACTIVE' AND p.stock_qty > p.reserved_qty
     AND (p.search_vector @@ websearch_to_tsquery('simple', $4) OR p.name ILIKE '%' || $5 || '%')`;

const SHOP_COLUMNS = `
  s.id, s.name::text AS name, s.slug, s.description, s.primary_category_id, cat.name::text AS category_name,
  s.logo_key, s.banner_key, s.rating_avg, s.rating_count, s.county_id, co.name AS county_name,
  s.address_text, ST_Y(s.location::geometry) AS lat, ST_X(s.location::geometry) AS lng`;

/**
 * Shops within the radius of `origin`, best first.
 * @param {{lat:number,lng:number}} origin
 */
async function nearby(origin, { q: search, categoryId, openNow, page = 1, limit = 20 } = {}) {
  const [radius, w] = [await radiusMetres(), await rankingWeights()];
  const term = search ? search.trim() : null;
  const offset = (page - 1) * limit;

  const { rows } = await db.query(
    `WITH origin AS (SELECT ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography AS g),
     candidates AS (
       SELECT ${SHOP_COLUMNS},
              ST_Distance(s.location, o.g) AS distance_m,
              shop_is_accepting_orders(s.id) AS open_now,
              CASE WHEN $4::text IS NULL THEN 1.0
                   ELSE greatest(similarity(s.name::text, $4),
                                 CASE WHEN s.name ILIKE '%' || $5 || '%' THEN 0.9 ELSE 0 END,
                                 CASE WHEN s.description ILIKE '%' || $5 || '%' THEN 0.5 ELSE 0 END,
                                 CASE WHEN EXISTS (${SELLS_MATCHING_PRODUCT}) THEN 0.7 ELSE 0 END)
              END AS relevance
         FROM shops s
         JOIN vendors v ON v.user_id = s.vendor_id AND v.account_status = 'ACTIVE' AND s.approval_status = 'APPROVED'
         JOIN categories cat ON cat.id = s.primary_category_id
         JOIN counties co ON co.id = s.county_id
         CROSS JOIN origin o
        WHERE s.deleted_at IS NULL
          AND ST_DWithin(s.location, o.g, $3::float8)
          -- A shop is in a category if that is its main one OR it sells something in it
          -- (a supermarket shows up under Groceries, Household, Electronics...).
          AND ($6::int IS NULL OR s.primary_category_id = $6
               OR EXISTS (SELECT 1 FROM products p
                           WHERE p.shop_id = s.id AND p.category_id = $6 AND p.deleted_at IS NULL
                             AND p.status IN ('ACTIVE', 'OUT_OF_STOCK')))
          AND ($4::text IS NULL OR s.name::text % $4 OR s.name ILIKE '%' || $5 || '%'
               OR s.description ILIKE '%' || $5 || '%' OR EXISTS (${SELLS_MATCHING_PRODUCT}))
     )
     SELECT *,
            $7::float8 * (1 - distance_m / $3::float8)
          + $8::float8 * ((${RATING_PRIOR_WEIGHT} * ${RATING_PRIOR_MEAN} + rating_avg * rating_count)
                  / (${RATING_PRIOR_WEIGHT} + rating_count) / 5)::float8
          + $9::float8 * relevance::float8
          + $10::float8 * (CASE WHEN open_now THEN 1 ELSE 0 END) AS score
       FROM candidates
      WHERE ($11::boolean IS NOT TRUE OR open_now)
      ORDER BY score DESC, distance_m ASC, id
      LIMIT $12 OFFSET $13`,
    [
      origin.lat,
      origin.lng,
      radius,
      term,
      term ? escapeLike(term) : null,
      categoryId ?? null,
      w.distance,
      w.rating,
      w.relevance,
      w.availability,
      openNow ?? null,
      limit + 1,
      offset,
    ],
  );

  const hasMore = rows.length > limit;
  return {
    items: rows.slice(0, limit).map((r) => ({ ...toShopCard(r), score: Math.round(r.score * 1000) / 1000 })),
    meta: { page, limit, hasMore, radiusKm: radius / 1000 },
  };
}

async function shopTheme(q, shopId) {
  const { rows } = await q.query(
    `SELECT primary_color, secondary_color, accent_color, button_color, text_color, background_color, false AS is_default
       FROM vendor_themes WHERE shop_id = $1 AND NOT is_disabled
     UNION ALL
     SELECT primary_color, secondary_color, accent_color, button_color, text_color, background_color, true
       FROM theme_presets WHERE is_default
     ORDER BY is_default   -- the vendor's own theme (false) before the platform default (true)
     LIMIT 1`,
    [shopId],
  );
  const t = rows[0];
  if (!t) return null;
  return {
    primaryColor: t.primary_color,
    secondaryColor: t.secondary_color,
    accentColor: t.accent_color,
    buttonColor: t.button_color,
    textColor: t.text_color,
    backgroundColor: t.background_color,
    isPlatformDefault: t.is_default,
  };
}

/** A shop's page. Refuses shops outside the customer's radius. */
async function shopDetail(slug, origin) {
  const radius = await radiusMetres();
  const { rows } = await db.query(
    `SELECT ${SHOP_COLUMNS},
            ST_Distance(s.location, ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography) AS distance_m,
            shop_is_accepting_orders(s.id) AS open_now, s.is_open
       FROM shops s
       JOIN vendors v ON v.user_id = s.vendor_id AND v.account_status = 'ACTIVE' AND s.approval_status = 'APPROVED'
       JOIN categories cat ON cat.id = s.primary_category_id
       JOIN counties co ON co.id = s.county_id
      WHERE s.slug = $1 AND s.deleted_at IS NULL`,
    [slug, origin.lat, origin.lng],
  );
  const shop = rows[0];
  if (!shop) throw new AppError('NOT_FOUND', 'Shop not found.');
  if (shop.distance_m > radius) {
    throw new AppError(
      'VENDOR_OUTSIDE_RADIUS',
      `This shop is ${Math.round(shop.distance_m / 1000)} km away, outside your ${radius / 1000} km delivery area.`,
    );
  }

  const { rows: hours } = await db.query(
    `SELECT day_of_week, to_char(opens_at, 'HH24:MI') AS opens, to_char(closes_at, 'HH24:MI') AS closes, is_closed
       FROM shop_operating_hours WHERE shop_id = $1 ORDER BY day_of_week`,
    [shop.id],
  );

  // What this shop sells: only categories with products customers can see (for the shop
  // page's category filter), most products first.
  const { rows: categories } = await db.query(
    `SELECT c.id, c.name::text AS name, c.slug, count(*)::int AS product_count
       FROM products p JOIN categories c ON c.id = p.category_id
      WHERE p.shop_id = $1 AND p.deleted_at IS NULL AND p.status IN ('ACTIVE', 'OUT_OF_STOCK')
      GROUP BY c.id, c.name, c.slug
      ORDER BY count(*) DESC, c.name`,
    [shop.id],
  );

  return {
    ...toShopCard(shop),
    categories: categories.map((c) => ({ id: c.id, name: c.name, slug: c.slug, productCount: c.product_count })),
    acceptingOrders: shop.open_now,
    status: shop.open_now ? 'OPEN' : shop.is_open ? 'CLOSED_NOW' : 'UNAVAILABLE',
    address: shop.address_text,
    location: { lat: shop.lat, lng: shop.lng },
    operatingHours: hours.map((h) => ({
      dayOfWeek: h.day_of_week,
      opens: h.opens,
      closes: h.closes,
      closed: h.is_closed,
    })),
    theme: await shopTheme(db, shop.id),
  };
}

/**
 * Checkout guard: returns the shops (of `shopIds`) that are outside the radius
 * of `origin` or not accepting orders. An empty array means all are fine.
 */
async function checkShopsForOrdering(q, shopIds, origin) {
  const radius = await radiusMetres(q);
  const { rows } = await q.query(
    `SELECT s.id, s.name::text AS name,
            ST_DWithin(s.location, ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography, $4) AS within_radius,
            shop_is_accepting_orders(s.id) AS accepting
       FROM shops s WHERE s.id = ANY($1::uuid[])`,
    [shopIds, origin.lat, origin.lng, radius],
  );
  const found = new Set(rows.map((r) => r.id));
  const problems = rows
    .filter((r) => !r.within_radius || !r.accepting)
    .map((r) => ({ shopId: r.id, name: r.name, reason: !r.within_radius ? 'OUTSIDE_RADIUS' : 'NOT_ACCEPTING_ORDERS' }));
  for (const id of shopIds) if (!found.has(id)) problems.push({ shopId: id, name: null, reason: 'NOT_FOUND' });
  return problems;
}

module.exports = { nearby, shopDetail, checkShopsForOrdering, radiusMetres, rankingWeights, HARD_MAX_RADIUS_KM };
