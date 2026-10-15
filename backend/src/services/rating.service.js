'use strict';

/**
 * Ratings and reviews (Section 20).
 *
 *   - After delivery the customer rates each shop that delivered (overall rating
 *     + optional review) and the rider (delivery rating + optional review).
 *   - Ratings are permanent and linked to the order; each shop and the rider can
 *     be rated ONCE per order (database-enforced). There is no edit or delete.
 *   - Shop and rider averages are recalculated by the database from the real
 *     ratings on every new rating (migration 0010), and ranking uses a Bayesian
 *     average of them (Phases 4 and 6).
 *   - A review's text can be flagged (by the shop or rider it is about, or
 *     automatically when it contains contact details or a link) and hidden or
 *     restored by an admin (audited). The stars always count.
 */

const db = require('../config/database');
const settings = require('./settings.service');
const notifications = require('./notification.service');
const audit = require('./audit.service');
const AppError = require('../utils/AppError');
const { publicUrl } = require('../utils/media');

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

/** "Wanjiru Kamau" -> "Wanjiru K." (reviews never show a customer's full name). */
function shortName(fullName) {
  const parts = String(fullName || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return 'Customer';
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
}

// Kenyan phone numbers (07.., 01.., +2547.., 2541..), emails and links.
const CONTACT_PATTERNS = [
  /(?:\+?254|\b0)[\s-]*[17](?:[\s-]*\d){8}\b/,
  /[^\s@]+@[^\s@]+\.[a-z]{2,}/i,
  /\b(?:https?:\/\/|www\.)\S+/i,
  /\b[a-z0-9-]+\.(?:com|co\.ke|ke|net|org|info|biz|io|me)\b/i,
];
const containsContactDetails = (text) => CONTACT_PATTERNS.some((re) => re.test(text));

/** Normalises review text: no control characters, collapsed blank lines. */
function cleanText(text) {
  if (text === undefined || text === null) return null;
  const s = String(text)
    // Control characters except tab and newlines (\p{Cc} would also strip those).
    .replace(/[^\P{Cc}\t\n\r]/gu, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s.length ? s : null;
}

async function windowDays(q = db) {
  return Number(await settings.get('ratings.window_days', q));
}

function summaryOf(rows) {
  const distribution = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  let total = 0;
  let sum = 0;
  for (const r of rows) {
    distribution[r.stars] = r.n;
    total += r.n;
    sum += r.stars * r.n;
  }
  return { average: total ? Math.round((sum / total) * 100) / 100 : 0, count: total, distribution };
}

async function distribution(q, column, id) {
  const { rows } = await q.query(`SELECT stars, count(*)::int AS n FROM ratings WHERE ${column} = $1 GROUP BY stars`, [
    id,
  ]);
  return summaryOf(rows);
}

// -----------------------------------------------------------------------------
// Customer: what can be rated on an order, and rating it
// -----------------------------------------------------------------------------

async function loadOrder(q, customerId, orderId, { forUpdate = false } = {}) {
  const { rows } = await q.query(
    `SELECT o.id, o.order_number, o.status, o.delivered_at, d.current_rider_id, d.status AS delivery_status
       FROM orders o LEFT JOIN deliveries d ON d.order_id = o.id
      WHERE o.id = $1 AND o.customer_id = $2 ${forUpdate ? 'FOR UPDATE OF o' : ''}`,
    [orderId, customerId],
  );
  if (!rows.length) throw new AppError('NOT_FOUND', 'Order not found.');
  return rows[0];
}

async function ratableView(q, order) {
  const days = await windowDays(q);
  const until = order.delivered_at ? new Date(new Date(order.delivered_at).getTime() + days * 86_400_000) : null;
  const { rows: shops } = await q.query(
    `SELECT s.id, s.name::text AS name, s.slug, s.logo_key, ra.stars, ra.created_at AS rated_at,
            rv.body, rv.status AS review_status
       FROM order_vendors ov
       JOIN shops s ON s.id = ov.shop_id
       LEFT JOIN ratings ra ON ra.order_id = ov.order_id AND ra.shop_id = s.id
       LEFT JOIN reviews rv ON rv.rating_id = ra.id
      WHERE ov.order_id = $1 AND ov.status = 'PICKED_UP'
      ORDER BY s.name`,
    [order.id],
  );
  // Each product received (UPDATE-10): from the shop parts that were delivered.
  const { rows: items } = await q.query(
    `SELECT DISTINCT ON (p.id) p.id, p.name, ra.stars, ra.created_at AS rated_at, rv.body, rv.status AS review_status,
            (SELECT storage_key FROM product_images pi WHERE pi.product_id = p.id ORDER BY sort_order, created_at LIMIT 1) AS image_key
       FROM order_vendors ov
       JOIN order_items oi ON oi.order_vendor_id = ov.id
       JOIN products p ON p.id = oi.product_id
       LEFT JOIN ratings ra ON ra.order_id = ov.order_id AND ra.product_id = p.id
       LEFT JOIN reviews rv ON rv.rating_id = ra.id
      WHERE ov.order_id = $1 AND ov.status = 'PICKED_UP'
      ORDER BY p.id`,
    [order.id],
  );
  let rider = null;
  if (order.current_rider_id && order.delivery_status === 'DELIVERED') {
    const { rows } = await q.query(
      `SELECT u.full_name, u.profile_photo_key, ra.stars, ra.created_at AS rated_at, rv.body, rv.status AS review_status
         FROM users u
         LEFT JOIN ratings ra ON ra.order_id = $1 AND ra.rider_id = u.id
         LEFT JOIN reviews rv ON rv.rating_id = ra.id
        WHERE u.id = $2`,
      [order.id, order.current_rider_id],
    );
    rider = rows[0];
  }
  const given = (r) =>
    r.stars
      ? { stars: r.stars, review: r.body ?? null, reviewStatus: r.review_status ?? null, ratedAt: r.rated_at }
      : null;
  const open = Boolean(until && until > new Date());
  const all = [
    ...shops.map((s) => ({ ...s, given: given(s) })),
    ...items.map((p) => ({ given: given(p) })),
    ...(rider ? [{ given: given(rider) }] : []),
  ];
  return {
    orderId: order.id,
    orderNumber: order.order_number,
    deliveredAt: order.delivered_at,
    canRateUntil: until,
    canRate: open && all.some((i) => !i.given),
    shops: shops.map((s) => ({
      shopId: s.id,
      name: s.name,
      slug: s.slug,
      logoUrl: publicUrl(s.logo_key),
      rating: given(s),
    })),
    products: items
      .map((p) => ({ productId: p.id, name: p.name, imageUrl: publicUrl(p.image_key), rating: given(p) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    rider: rider
      ? { name: shortName(rider.full_name), photoUrl: publicUrl(rider.profile_photo_key), rating: given(rider) }
      : null,
  };
}

async function forOrder(customerId, orderId) {
  return ratableView(db, await loadOrder(db, customerId, orderId));
}

async function insertRating(
  c,
  { orderId, customerId, shopId = null, riderId = null, productId = null, stars, review, autoFlag },
) {
  const { rows } = await c.query(
    `INSERT INTO ratings (order_id, customer_id, shop_id, rider_id, product_id, stars) VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [orderId, customerId, shopId, riderId, productId, stars],
  );
  const body = cleanText(review);
  let flagged = false;
  if (body) {
    flagged = autoFlag && containsContactDetails(body);
    await c.query(
      `INSERT INTO reviews (rating_id, body, status, flag_reason, flagged_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        rows[0].id,
        body,
        flagged ? 'FLAGGED' : 'VISIBLE',
        flagged ? 'Automatic: contains contact details or a link' : null,
        flagged ? new Date() : null,
      ],
    );
  }
  return { ratingId: rows[0].id, flagged };
}

/**
 * Rates any of the order's shops and/or its rider, in one call.
 * All or nothing: if any target was already rated, nothing is saved.
 */
async function submit(customerId, orderId, { shops = [], products = [], rider }) {
  if (!shops.length && !products.length && !rider) {
    throw new AppError('VALIDATION_ERROR', 'Rate at least one shop, product or the rider.');
  }
  let anyFlagged = false;
  await db.withTransaction(async (c) => {
    // Locking the order serialises two submissions for it (e.g. a double tap).
    const order = await loadOrder(c, customerId, orderId, { forUpdate: true });
    if (!order.delivered_at) {
      throw new AppError('RATING_NOT_ALLOWED', 'You can rate an order once it has been delivered.');
    }
    const days = await windowDays(c);
    if (new Date(order.delivered_at).getTime() + days * 86_400_000 < Date.now()) {
      throw new AppError('RATING_NOT_ALLOWED', `Orders can be rated up to ${days} days after delivery.`);
    }

    const { rows: delivered } = await c.query(
      `SELECT ov.shop_id, s.vendor_id, s.name::text AS name FROM order_vendors ov JOIN shops s ON s.id = ov.shop_id
        WHERE ov.order_id = $1 AND ov.status = 'PICKED_UP'`,
      [orderId],
    );
    const byShop = new Map(delivered.map((d) => [d.shop_id, d]));
    for (const s of shops) {
      if (!byShop.has(s.shopId)) {
        throw new AppError('RATING_NOT_ALLOWED', 'You can only rate shops that delivered items in this order.');
      }
    }
    // Products: only ones received (in a delivered shop part of this order).
    const { rows: received } = await c.query(
      `SELECT DISTINCT p.id, p.name, s.vendor_id
         FROM order_vendors ov JOIN order_items oi ON oi.order_vendor_id = ov.id
         JOIN products p ON p.id = oi.product_id JOIN shops s ON s.id = ov.shop_id
        WHERE ov.order_id = $1 AND ov.status = 'PICKED_UP'`,
      [orderId],
    );
    const byProduct = new Map(received.map((p) => [p.id, p]));
    if (products.some((p) => !byProduct.has(p.productId))) {
      throw new AppError('RATING_NOT_ALLOWED', 'You can only review products you received in this order.');
    }
    if (rider && !(order.current_rider_id && order.delivery_status === 'DELIVERED')) {
      throw new AppError('RATING_NOT_ALLOWED', 'This order has no rider to rate.');
    }

    const { rows: existing } = await c.query(`SELECT shop_id, rider_id, product_id FROM ratings WHERE order_id = $1`, [
      orderId,
    ]);
    const already = [
      ...shops.filter((s) => existing.some((e) => e.shop_id === s.shopId)).map((s) => byShop.get(s.shopId).name),
      ...products
        .filter((p) => existing.some((e) => e.product_id === p.productId))
        .map((p) => byProduct.get(p.productId).name),
      ...(rider && existing.some((e) => e.rider_id) ? ['the rider'] : []),
    ];
    if (already.length) {
      throw new AppError('ALREADY_RATED', `You have already rated ${already.join(', ')} for this order.`, {
        details: { alreadyRated: already },
      });
    }

    const autoFlag = (await settings.get('reviews.auto_flag_contacts', c)) === true;
    for (const s of shops) {
      const r = await insertRating(c, {
        orderId,
        customerId,
        shopId: s.shopId,
        stars: s.stars,
        review: s.review,
        autoFlag,
      });
      anyFlagged = anyFlagged || r.flagged;
      await notifications.notifyUser(c, byShop.get(s.shopId).vendor_id, {
        app: 'VENDOR',
        type: 'NEW_RATING',
        title: `New ${s.stars}-star rating`,
        body: `A customer rated order ${order.order_number}.`,
        data: { ratingId: r.ratingId },
      });
    }
    for (const p of products) {
      const r = await insertRating(c, {
        orderId,
        customerId,
        productId: p.productId,
        stars: p.stars,
        review: p.review,
        autoFlag,
      });
      anyFlagged = anyFlagged || r.flagged;
      await notifications.notifyUser(c, byProduct.get(p.productId).vendor_id, {
        app: 'VENDOR',
        type: 'NEW_RATING',
        title: `New ${p.stars}-star product review`,
        body: `A customer reviewed ${byProduct.get(p.productId).name}.`,
        data: { ratingId: r.ratingId, productId: p.productId },
      });
    }
    if (rider) {
      const r = await insertRating(c, {
        orderId,
        customerId,
        riderId: order.current_rider_id,
        stars: rider.stars,
        review: rider.review,
        autoFlag,
      });
      anyFlagged = anyFlagged || r.flagged;
      await notifications.notifyUser(c, order.current_rider_id, {
        app: 'RIDER',
        type: 'NEW_RATING',
        title: `New ${rider.stars}-star rating`,
        body: `A customer rated your delivery of order ${order.order_number}.`,
        data: { ratingId: r.ratingId },
      });
    }
    if (anyFlagged) {
      await notifications.notifyPermissionHolders(c, 'reviews.moderate', {
        type: 'REVIEW_FLAGGED',
        title: 'Review held for moderation',
        body: `A review on order ${order.order_number} contains contact details or a link.`,
        data: { orderId },
      });
    }
  });
  return { ...(await forOrder(customerId, orderId)), heldForModeration: anyFlagged };
}

// -----------------------------------------------------------------------------
// Public: a shop's reviews (customer app)
// -----------------------------------------------------------------------------

async function shopReviews(slug, { stars, page, limit }) {
  const { rows: shop } = await db.query(
    `SELECT s.id, s.rating_avg, s.rating_count FROM shops s
       JOIN vendors v ON v.user_id = s.vendor_id AND v.account_status = 'ACTIVE' AND s.approval_status = 'APPROVED'
      WHERE s.slug = $1 AND s.deleted_at IS NULL`,
    [slug],
  );
  if (!shop.length) throw new AppError('NOT_FOUND', 'Shop not found.');
  const { rows } = await db.query(
    `SELECT rv.id, ra.stars, rv.body, ra.created_at, u.full_name, count(*) OVER () AS total
       FROM ratings ra
       JOIN reviews rv ON rv.rating_id = ra.id AND rv.status = 'VISIBLE'
       JOIN users u ON u.id = ra.customer_id
      WHERE ra.shop_id = $1 AND ($2::int IS NULL OR ra.stars = $2)
      ORDER BY ra.created_at DESC LIMIT $3 OFFSET $4`,
    [shop[0].id, stars ?? null, limit, (page - 1) * limit],
  );
  return {
    summary: await distribution(db, 'shop_id', shop[0].id),
    items: rows.map((r) => ({
      id: r.id,
      stars: r.stars,
      review: r.body,
      reviewer: shortName(r.full_name),
      verifiedOrder: true,
      createdAt: r.created_at,
    })),
    meta: { page, limit, total: rows[0] ? Number(rows[0].total) : 0 },
  };
}

/** A product's rating summary and visible reviews (customer app, UPDATE-10). */
async function productReviews(productId, { stars, page, limit }) {
  const { rows: product } = await db.query(
    `SELECT p.id FROM products p JOIN shops s ON s.id = p.shop_id
      WHERE p.id = $1 AND p.deleted_at IS NULL AND s.deleted_at IS NULL AND s.approval_status = 'APPROVED'`,
    [productId],
  );
  if (!product.length) throw new AppError('NOT_FOUND', 'Product not found.');
  const { rows } = await db.query(
    `SELECT rv.id, ra.stars, rv.body, ra.created_at, u.full_name, count(*) OVER () AS total
       FROM ratings ra
       JOIN reviews rv ON rv.rating_id = ra.id AND rv.status = 'VISIBLE'
       JOIN users u ON u.id = ra.customer_id
      WHERE ra.product_id = $1 AND ($2::int IS NULL OR ra.stars = $2)
      ORDER BY ra.created_at DESC LIMIT $3 OFFSET $4`,
    [productId, stars ?? null, limit, (page - 1) * limit],
  );
  return {
    summary: await distribution(db, 'product_id', productId),
    items: rows.map((r) => ({
      id: r.id,
      stars: r.stars,
      review: r.body,
      reviewer: shortName(r.full_name),
      verifiedOrder: true,
      createdAt: r.created_at,
    })),
    meta: { page, limit, total: rows[0] ? Number(rows[0].total) : 0 },
  };
}

// -----------------------------------------------------------------------------
// Vendors and riders: the ratings they received
// -----------------------------------------------------------------------------

function receivedView(r) {
  return {
    ratingId: r.rating_id,
    reviewId: r.review_id,
    stars: r.stars,
    // Hidden text is not shown to anyone but admins.
    review: r.review_status === 'HIDDEN' ? null : r.body,
    reviewStatus: r.review_status,
    orderNumber: r.order_number,
    reviewer: shortName(r.full_name),
    // A review of one of the shop's products (UPDATE-10), not of the shop itself.
    product: r.product_id ? { id: r.product_id, name: r.product_name } : null,
    createdAt: r.created_at,
  };
}

/** A shop receives its own ratings and those of its products; a rider, their own. */
const RECEIVED_BY = {
  shop_id: `(ra.shop_id = $1 OR ra.product_id IN (SELECT id FROM products WHERE shop_id = $1))`,
  rider_id: `ra.rider_id = $1`,
};

async function received(column, targetId, { stars, page, limit }) {
  const { rows } = await db.query(
    `SELECT ra.id AS rating_id, rv.id AS review_id, ra.stars, rv.body, rv.status AS review_status, ra.created_at,
            ra.product_id, pr.name AS product_name, o.order_number, u.full_name, count(*) OVER () AS total
       FROM ratings ra
       JOIN orders o ON o.id = ra.order_id
       JOIN users u ON u.id = ra.customer_id
       LEFT JOIN products pr ON pr.id = ra.product_id
       LEFT JOIN reviews rv ON rv.rating_id = ra.id
      WHERE ${RECEIVED_BY[column]} AND ($2::int IS NULL OR ra.stars = $2)
      ORDER BY ra.created_at DESC LIMIT $3 OFFSET $4`,
    [targetId, stars ?? null, limit, (page - 1) * limit],
  );
  return {
    summary: await distribution(db, column, targetId),
    items: rows.map(receivedView),
    meta: { page, limit, total: rows[0] ? Number(rows[0].total) : 0 },
  };
}

/** The branch the seller app is working on (X-Shop-Id), else the vendor's first shop. */
async function shopIdOfVendor(userId) {
  const v = await require('../models/vendor.model').findByUserId(db, userId);
  if (!v) throw new AppError('NOT_FOUND', 'Shop not found.');
  return v.shop_id;
}

async function forVendor(userId, query) {
  return received('shop_id', await shopIdOfVendor(userId), query);
}

async function forRider(userId, query) {
  return received('rider_id', userId, query);
}

/** The shop or rider a review is about asks an admin to look at it. */
async function flag(userId, app, reviewId, { reason }) {
  const target =
    app === 'RIDER' ? { column: 'rider_id', id: userId } : { column: 'shop_id', id: await shopIdOfVendor(userId) };
  await db.withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT rv.id, rv.status FROM reviews rv JOIN ratings ra ON ra.id = rv.rating_id
        WHERE rv.id = $1 AND ${RECEIVED_BY[target.column].replaceAll('$1', '$2')} FOR UPDATE OF rv`,
      [reviewId, target.id],
    );
    if (!rows.length) throw new AppError('NOT_FOUND', 'Review not found.');
    if (rows[0].status !== 'VISIBLE')
      throw new AppError('INVALID_STATE', 'This review is already with the moderators.');
    await c.query(
      `UPDATE reviews SET status = 'FLAGGED', flag_reason = $2, flagged_by = $3, flagged_at = now() WHERE id = $1`,
      [reviewId, reason, userId],
    );
    await notifications.notifyPermissionHolders(c, 'reviews.moderate', {
      type: 'REVIEW_FLAGGED',
      title: 'Review reported',
      body: `A ${app === 'RIDER' ? 'rider' : 'vendor'} reported a review: ${reason}`,
      data: { reviewId },
    });
  });
  return { reviewId, status: 'FLAGGED' };
}

// -----------------------------------------------------------------------------
// Admin: moderation (audited)
// -----------------------------------------------------------------------------

function adminView(r) {
  return {
    ratingId: r.rating_id,
    reviewId: r.review_id,
    stars: r.stars,
    review: r.body,
    reviewStatus: r.review_status,
    target: r.shop_id
      ? { type: 'SHOP', id: r.shop_id, name: r.shop_name }
      : r.product_id
        ? { type: 'PRODUCT', id: r.product_id, name: r.product_name }
        : { type: 'RIDER', id: r.rider_id, name: r.rider_name },
    customer: { id: r.customer_id, name: r.customer_name },
    orderId: r.order_id,
    orderNumber: r.order_number,
    flag: r.flagged_at ? { reason: r.flag_reason, by: r.flagged_by, automatic: !r.flagged_by, at: r.flagged_at } : null,
    moderation: r.moderated_at ? { by: r.moderated_by, reason: r.moderation_reason, at: r.moderated_at } : null,
    createdAt: r.created_at,
  };
}

const ADMIN_SELECT = `
  SELECT ra.id AS rating_id, ra.stars, ra.shop_id, ra.rider_id, ra.product_id, pr.name AS product_name,
         ra.customer_id, ra.order_id, ra.created_at,
         rv.id AS review_id, rv.body, rv.status AS review_status, rv.flag_reason, rv.flagged_by, rv.flagged_at,
         rv.moderated_by, rv.moderation_reason, rv.moderated_at,
         s.name::text AS shop_name, ru.full_name AS rider_name, cu.full_name AS customer_name, o.order_number
    FROM ratings ra
    JOIN orders o ON o.id = ra.order_id
    JOIN users cu ON cu.id = ra.customer_id
    LEFT JOIN reviews rv ON rv.rating_id = ra.id
    LEFT JOIN shops s ON s.id = ra.shop_id
    LEFT JOIN products pr ON pr.id = ra.product_id
    LEFT JOIN users ru ON ru.id = ra.rider_id`;

async function adminList({ status, target, stars, shopId, riderId, withReview, page, limit }) {
  const { rows } = await db.query(
    `SELECT x.*, count(*) OVER () AS total FROM (${ADMIN_SELECT}
      WHERE ($1::review_status IS NULL OR rv.status = $1)
        AND ($2::text IS NULL OR ($2 = 'SHOP' AND ra.shop_id IS NOT NULL) OR ($2 = 'RIDER' AND ra.rider_id IS NOT NULL)
             OR ($2 = 'PRODUCT' AND ra.product_id IS NOT NULL))
        AND ($3::int IS NULL OR ra.stars = $3)
        AND ($4::uuid IS NULL OR ra.shop_id = $4)
        AND ($5::uuid IS NULL OR ra.rider_id = $5)
        AND ($6::boolean IS NULL OR $6 = (rv.id IS NOT NULL))) x
      ORDER BY (x.review_status = 'FLAGGED') DESC NULLS LAST, x.created_at DESC
      LIMIT $7 OFFSET $8`,
    [
      status ?? null,
      target ?? null,
      stars ?? null,
      shopId ?? null,
      riderId ?? null,
      withReview ?? null,
      limit,
      (page - 1) * limit,
    ],
  );
  return { items: rows.map(adminView), meta: { page, limit, total: rows[0] ? Number(rows[0].total) : 0 } };
}

async function adminGet(q, reviewId) {
  const { rows } = await q.query(`${ADMIN_SELECT} WHERE rv.id = $1`, [reviewId]);
  if (!rows.length) throw new AppError('NOT_FOUND', 'Review not found.');
  return rows[0];
}

const MODERATION = {
  hide: { from: ['VISIBLE', 'FLAGGED'], to: 'HIDDEN', action: 'REVIEW_HIDDEN' },
  restore: { from: ['HIDDEN', 'FLAGGED'], to: 'VISIBLE', action: 'REVIEW_RESTORED' },
};

async function moderate(reviewId, action, auth, { reason }, ctx) {
  const rule = MODERATION[action];
  return db.withTransaction(async (c) => {
    await c.query('SELECT id FROM reviews WHERE id = $1 FOR UPDATE', [reviewId]);
    const r = await adminGet(c, reviewId);
    if (!rule.from.includes(r.review_status)) {
      throw new AppError('INVALID_STATE', `This review is ${r.review_status}.`);
    }
    await c.query(
      `UPDATE reviews SET status = $2, moderated_by = $3, moderated_at = now(), moderation_reason = $4 WHERE id = $1`,
      [reviewId, rule.to, auth.userId, reason],
    );
    if (rule.to === 'HIDDEN') {
      await notifications.notifyUser(c, r.customer_id, {
        app: 'CUSTOMER',
        type: 'REVIEW_HIDDEN',
        title: 'Your review was hidden',
        body: `Your review on order ${r.order_number} breaks the review guidelines (${reason}). Your star rating still counts.`,
        data: { orderId: r.order_id },
      });
    }
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: rule.action,
      targetType: 'REVIEW',
      targetId: reviewId,
      targetLabel: `${r.shop_name || r.product_name || r.rider_name} - order ${r.order_number}`,
      previous: { status: r.review_status },
      next: { status: rule.to },
      reason,
      ctx,
    });
    return adminView(await adminGet(c, reviewId));
  });
}

module.exports = {
  forOrder,
  submit,
  shopReviews,
  productReviews,
  forVendor,
  forRider,
  flag,
  adminList,
  moderate,
  shortName,
  containsContactDetails,
  cleanText,
};
