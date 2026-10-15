'use strict';

/**
 * Multi-vendor checkout (Sections 12-13, business rules 2, 4, 5, 13).
 *
 * One transaction:
 *   1. lock the cart's products (in id order, so two checkouts cannot deadlock)
 *   2. re-check every item and shop: approved, open, in stock, within the radius
 *      of the chosen delivery address
 *   3. price the order (delivery route and fee, service fee, commissions) and
 *      freeze those rates on the order
 *   4. create the order, one part per shop, the items (with price/name
 *      snapshots), one delivery with its planned pickup stops, reserve stock,
 *      record history, empty the cart
 *
 * Duplicate protection: the Idempotency-Key is stored on the order itself, so a
 * retry after a lost response returns the SAME order - even if the server
 * crashed before it could reply.
 */

const { randomInt } = require('node:crypto');
const db = require('../config/database');
const settings = require('./settings.service');
const discovery = require('./discovery.service');
const pricing = require('./pricing.service');
const schedule = require('./schedule.service');
const promos = require('./promo.service');
const stock = require('./stock.service');
const cartService = require('./cart.service');
const AppError = require('../utils/AppError');

const ORDER_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32: no I, L, O, U

function orderNumber() {
  const d = new Date();
  const yymm = `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  let code = '';
  for (let i = 0; i < 6; i += 1) code += ORDER_CODE_ALPHABET[randomInt(ORDER_CODE_ALPHABET.length)];
  return `AFC-${yymm}-${code}`;
}

async function deliveryAddress(q, customerId, addressId) {
  const { rows } = await q.query(
    `SELECT id, ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng, county_id, sub_county_id,
            address_line, landmark, delivery_instructions
       FROM addresses WHERE id = $1 AND customer_id = $2 AND deleted_at IS NULL`,
    [addressId, customerId],
  );
  if (!rows.length) throw new AppError('NOT_FOUND', 'Delivery address not found.');
  return rows[0];
}

/** Cart lines with their products locked FOR UPDATE, in product-id order. */
async function lockedCartLines(q, customerId) {
  const { rows } = await q.query(
    // An option's price and stock replace the product's. Option stock changes also update the
    // product row (trigger), so locking the products is enough to serialise checkouts.
    `SELECT ci.id AS item_id, ci.quantity, p.id AS product_id, p.category_id, p.status, p.shop_id,
            o.id AS option_id, o.label AS option_label,
            CASE WHEN o.id IS NULL THEN p.name::text ELSE p.name || ' · ' || o.label END AS name,
            coalesce(o.unit_price_cents, p.unit_price_cents) AS unit_price_cents,
            coalesce(o.stock_qty, p.stock_qty) AS stock_qty, coalesce(o.reserved_qty, p.reserved_qty) AS reserved_qty,
            coalesce(p.deleted_at, o.deleted_at) AS deleted_at,
            (o.id IS NULL AND EXISTS (SELECT 1 FROM product_options x WHERE x.product_id = p.id AND x.deleted_at IS NULL)) AS needs_option,
            ST_Y(s.location::geometry) AS shop_lat, ST_X(s.location::geometry) AS shop_lng
       FROM cart c
       JOIN cart_items ci ON ci.cart_id = c.id
       JOIN products p ON p.id = ci.product_id
       JOIN shops s ON s.id = p.shop_id
       LEFT JOIN product_options o ON o.id = ci.option_id
      WHERE c.customer_id = $1
      ORDER BY p.id, o.id
      FOR UPDATE OF p`,
    [customerId],
  );
  return rows;
}

function groupByShop(lines) {
  const shops = new Map();
  for (const l of lines) {
    if (!shops.has(l.shop_id)) shops.set(l.shop_id, { shopId: l.shop_id, lat: l.shop_lat, lng: l.shop_lng, lines: [] });
    shops.get(l.shop_id).lines.push(l);
  }
  return [...shops.values()].map((s) => ({
    ...s,
    items: s.lines.map((l) => ({ lineTotalCents: l.unit_price_cents * l.quantity, categoryId: l.category_id })),
  }));
}

/** Everything that would stop this cart being ordered right now. */
async function findProblems(q, lines, origin) {
  const problems = [];
  for (const l of lines) {
    const available = l.stock_qty - l.reserved_qty;
    if (l.deleted_at || l.status !== 'ACTIVE')
      problems.push({ productId: l.product_id, name: l.name, problem: 'PRODUCT_UNAVAILABLE' });
    else if (l.needs_option) problems.push({ productId: l.product_id, name: l.name, problem: 'CHOOSE_OPTION' });
    else if (l.quantity > available) {
      problems.push({
        productId: l.product_id,
        name: l.name,
        problem: 'INSUFFICIENT_STOCK',
        availableQuantity: Math.max(0, available),
      });
    }
  }
  const shopProblems = await discovery.checkShopsForOrdering(q, [...new Set(lines.map((l) => l.shop_id))], origin);
  for (const s of shopProblems) problems.push({ shopId: s.shopId, name: s.name, problem: s.reason });
  return problems;
}

/** A price quote for the current cart (shown on the checkout screen). Nothing is reserved. */
async function quote(customerId, addressId, promoCode = null, deliverAt = null) {
  const addr = await deliveryAddress(db, customerId, addressId);
  const view = await cartService.view(customerId, { lat: addr.lat, lng: addr.lng });
  if (!view.shops.length) throw new AppError('CART_EMPTY');
  // A shop closed right now is fine for a delivery scheduled when it is open.
  if (!view.summary.canCheckout && !(deliverAt && view.summary.canSchedule)) {
    throw new AppError('CART_NOT_READY', undefined, { details: view });
  }
  const scheduledFor = deliverAt
    ? await schedule.checkSlot(
        db,
        view.shops.map((g) => g.shop.id),
        deliverAt,
      )
    : null;
  const lines = view.shops.flatMap((g) =>
    g.items.map((i) => ({ shopId: g.shop.id, lineTotalCents: i.lineTotalCents, productId: i.productId })),
  );
  const { rows } = await db.query(
    `SELECT p.id, p.category_id, ST_Y(s.location::geometry) AS lat, ST_X(s.location::geometry) AS lng
       FROM products p JOIN shops s ON s.id = p.shop_id WHERE p.id = ANY($1::uuid[])`,
    [lines.map((l) => l.productId)],
  );
  const byProduct = Object.fromEntries(rows.map((r) => [r.id, r]));
  const shops = view.shops.map((g) => ({
    shopId: g.shop.id,
    lat: byProduct[g.items[0].productId].lat,
    lng: byProduct[g.items[0].productId].lng,
    items: g.items.map((i) => ({ lineTotalCents: i.lineTotalCents, categoryId: byProduct[i.productId].category_id })),
  }));
  const priced = await pricing.priceOrder(db, shops, { lat: addr.lat, lng: addr.lng });
  let promo = null;
  if (promoCode) {
    const evaluated = await promos.evaluate(db, { code: promoCode, customerId, parts: priced.perShop });
    promos.applyToPrice(priced, evaluated);
    promo = {
      code: evaluated.promo.code,
      summary: promos.view(evaluated.promo).summary,
      discountCents: evaluated.discountCents,
    };
  }
  return {
    itemsSubtotalCents: priced.itemsSubtotalCents,
    deliveryFeeCents: priced.deliveryFeeCents,
    serviceFeeCents: priced.serviceFeeCents,
    discountCents: priced.discountCents,
    promo,
    scheduledFor,
    totalCents: priced.totalCents,
    currency: 'KES',
    delivery: { distanceKm: Math.round(priced.delivery.routeDistanceM / 100) / 10, shopCount: shops.length },
  };
}

async function checkout(customerId, { addressId, deliveryInstructions, promoCode, deliverAt }, idempotencyKey) {
  const orderId = await db.withTransaction(async (c) => {
    // A retry of a checkout that already succeeded returns that order.
    const { rows: existing } = await c.query('SELECT id FROM orders WHERE customer_id = $1 AND idempotency_key = $2', [
      customerId,
      idempotencyKey,
    ]);
    if (existing.length) return existing[0].id;

    // Accounts created with Google start without a phone: the rider and M-Pesa need one.
    const { rows: who } = await c.query('SELECT phone_e164 FROM users WHERE id = $1', [customerId]);
    if (!who[0] || !who[0].phone_e164) throw new AppError('PHONE_REQUIRED');

    const addr = await deliveryAddress(c, customerId, addressId);
    const origin = { lat: addr.lat, lng: addr.lng };
    const lines = await lockedCartLines(c, customerId);
    if (!lines.length) throw new AppError('CART_EMPTY');

    // For a scheduled delivery, "closed right now" does not matter: the slot is checked against opening hours.
    const problems = (await findProblems(c, lines, origin)).filter(
      (p) => !(deliverAt && p.problem === 'NOT_ACCEPTING_ORDERS'),
    );
    if (problems.length) throw new AppError('CART_NOT_READY', undefined, { details: { problems } });
    const scheduledFor = deliverAt
      ? await schedule.checkSlot(c, [...new Set(lines.map((l) => l.shop_id))], deliverAt)
      : null;

    const shops = groupByShop(lines);
    const priced = await pricing.priceOrder(c, shops, origin);
    // The code is locked so its use limit cannot be passed by two checkouts at once.
    const promo = promoCode
      ? await promos.evaluate(c, { code: promoCode, customerId, parts: priced.perShop, lock: true })
      : null;
    if (promo) promos.applyToPrice(priced, promo);
    const reservationMinutes = Number(await settings.get('orders.stock_reservation_minutes', c));

    // Order (retry the random order number on the rare collision, using a savepoint).
    let order;
    for (let attempt = 0; !order; attempt += 1) {
      await c.query('SAVEPOINT order_number');
      try {
        const { rows } = await c.query(
          `INSERT INTO orders (order_number, customer_id, address_id, delivery_location, delivery_county_id,
                               delivery_sub_county_id, delivery_address_text, delivery_instructions,
                               items_subtotal_cents, delivery_fee_cents, service_fee_cents, discount_cents, total_cents,
                               settings_snapshot, idempotency_key, payment_due_at, pricing_version, scheduled_for)
           VALUES ($1, $2, $3, ST_SetSRID(ST_MakePoint($5, $4), 4326)::geography, $6, $7, $8, $9, $10, $11, $12, $13, $14,
                   $15, $16, now() + make_interval(mins => $17), $18, $19)
           RETURNING id, order_number`,
          [
            orderNumber(),
            customerId,
            addr.id,
            addr.lat,
            addr.lng,
            addr.county_id,
            addr.sub_county_id,
            [addr.address_line, addr.landmark].filter(Boolean).join(' - '),
            deliveryInstructions ?? addr.delivery_instructions ?? null,
            priced.itemsSubtotalCents,
            priced.deliveryFeeCents,
            priced.serviceFeeCents,
            priced.discountCents,
            priced.totalCents,
            priced.snapshot,
            idempotencyKey,
            reservationMinutes,
            priced.pricingVersion,
            scheduledFor,
          ],
        );
        order = rows[0];
        await c.query('RELEASE SAVEPOINT order_number');
      } catch (err) {
        await c.query('ROLLBACK TO SAVEPOINT order_number');
        if (err.code !== '23505' || err.constraint !== 'orders_order_number_key' || attempt >= 4) throw err;
      }
    }

    // One part per shop, with its frozen commission, its items and reserved stock.
    const partIdByShop = {};
    for (const shop of shops) {
      const p = priced.perShop.find((x) => x.shopId === shop.shopId);
      const { rows } = await c.query(
        `INSERT INTO order_vendors (order_id, shop_id, subtotal_cents, commission_bps, commission_cents, vendor_payout_cents,
                                    shop_discount_cents, platform_discount_cents)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [
          order.id,
          shop.shopId,
          p.subtotalCents,
          p.commissionBps,
          p.commissionCents,
          p.vendorPayoutCents,
          p.shopDiscountCents ?? 0,
          p.platformDiscountCents ?? 0,
        ],
      );
      const partId = rows[0].id;
      partIdByShop[shop.shopId] = partId;
      for (const l of shop.lines) {
        await c.query(
          `INSERT INTO order_items (order_vendor_id, product_id, option_id, option_label, product_name, unit_price_cents,
                                   quantity, line_total_cents)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            partId,
            l.product_id,
            l.option_id,
            l.option_label,
            l.name,
            l.unit_price_cents,
            l.quantity,
            l.unit_price_cents * l.quantity,
          ],
        );
        await stock.move(c, { productId: l.product_id, optionId: l.option_id }, { reserved: l.quantity });
        await c.query(
          `INSERT INTO stock_reservations (order_vendor_id, product_id, option_id, quantity, expires_at)
           VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))`,
          [partId, l.product_id, l.option_id, l.quantity, reservationMinutes],
        );
      }
    }

    if (promo) {
      await promos.redeem(c, {
        promoId: promo.promo.id,
        orderId: order.id,
        customerId,
        discountCents: promo.discountCents,
      });
    }

    // One delivery, one rider: pickups in the planned order, then the customer.
    const { rows: delivery } = await c.query(
      `INSERT INTO deliveries (order_id, route_distance_m, delivery_fee_cents, rider_share_bps, rider_earning_cents)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [
        order.id,
        priced.delivery.routeDistanceM,
        priced.deliveryFeeCents,
        priced.delivery.riderShareBps,
        priced.delivery.riderEarningCents,
      ],
    );
    let sequence = 0;
    for (const shopId of priced.delivery.pickupOrder) {
      sequence += 1;
      const shop = shops.find((s) => s.shopId === shopId);
      await c.query(
        `INSERT INTO delivery_stops (delivery_id, sequence, type, order_vendor_id, location)
         VALUES ($1, $2, 'PICKUP', $3, ST_SetSRID(ST_MakePoint($5, $4), 4326)::geography)`,
        [delivery[0].id, sequence, partIdByShop[shopId], shop.lat, shop.lng],
      );
    }
    await c.query(
      `INSERT INTO delivery_stops (delivery_id, sequence, type, location)
       VALUES ($1, $2, 'DROPOFF', ST_SetSRID(ST_MakePoint($4, $3), 4326)::geography)`,
      [delivery[0].id, sequence + 1, addr.lat, addr.lng],
    );

    await c.query(
      `INSERT INTO order_status_history (order_id, from_status, to_status, actor_type, actor_id, note)
       VALUES ($1, NULL, 'PENDING_PAYMENT', 'CUSTOMER', $2, $3)`,
      [order.id, customerId, `Order placed with ${shops.length} shop(s)`],
    );
    await c.query('DELETE FROM cart_items ci USING cart WHERE ci.cart_id = cart.id AND cart.customer_id = $1', [
      customerId,
    ]);
    return order.id;
  });
  return orderId;
}

/** Delivery slots for the current cart (all its shops open for the whole hour). */
async function deliverySlots(customerId, addressId) {
  const addr = await deliveryAddress(db, customerId, addressId);
  const view = await cartService.view(customerId, { lat: addr.lat, lng: addr.lng });
  if (!view.shops.length) throw new AppError('CART_EMPTY');
  return schedule.slotsView(
    await schedule.availableSlots(
      db,
      view.shops.map((g) => g.shop.id),
    ),
  );
}

module.exports = {
  deliverySlots,
  checkout,
  quote,
  orderNumber,
};
