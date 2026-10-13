'use strict';

/**
 * Prices an order: delivery fee, service fee, per-shop commission and the rider's
 * share - all from the settings in force right now (Section 22, rule 11).
 *
 * The same function produces the checkout quote and the real checkout, so the
 * customer is never shown one price and charged another. The result includes a
 * snapshot of every rate used (with its settings version), which is stored on
 * the order so later setting changes never alter it (rule 13).
 *
 * Money: integers in cents. Customer-facing fees are rounded to whole shillings
 * because M-Pesa only moves whole shillings.
 */

const settings = require('./settings.service');
const rules = require('./finance/pricingRules.service');
const { planRoute } = require('./routing.service');
const AppError = require('../utils/AppError');

// Operational limits stay ordinary settings; the money rules come from the pricing version.
const KEYS = [
  'delivery.road_factor',
  'delivery.max_route_km',
  'delivery.max_vendors_per_order',
  'shopping.max_radius_km',
];

async function categoryOverrides(q, categoryIds) {
  if (!categoryIds.length) return {};
  const { rows } = await q.query(
    'SELECT id, commission_bps FROM categories WHERE id = ANY($1::int[]) AND commission_bps IS NOT NULL',
    [categoryIds],
  );
  return Object.fromEntries(rows.map((r) => [r.id, r.commission_bps]));
}

/**
 * @param q        pool or transaction client
 * @param shops    [{ shopId, lat, lng, items: [{ lineTotalCents, categoryId }] }]
 * @param dropoff  { lat, lng } delivery address
 */
async function priceOrder(q, shops, dropoff) {
  const s = await settings.getMany(KEYS, q);
  const version = await rules.inForce(q);
  const cfg = version.config;
  if (shops.length > s['delivery.max_vendors_per_order']) {
    throw new AppError('TOO_MANY_VENDORS', `One order can include up to ${s['delivery.max_vendors_per_order']} shops.`);
  }

  // Route and delivery fee
  const route = planRoute(
    shops.map((x) => ({ id: x.shopId, lat: x.lat, lng: x.lng })),
    dropoff,
    Number(s['delivery.road_factor']),
  );
  const routeKm = route.distanceM / 1000;
  if (routeKm > Number(s['delivery.max_route_km'])) {
    throw new AppError(
      'ROUTE_TOO_LONG',
      `Collecting from these shops is a ${Math.round(routeKm)} km trip (limit ${s['delivery.max_route_km']} km). Remove a shop to continue.`,
    );
  }
  const deliveryFeeCents = rules.deliveryFee(cfg, routeKm, shops.length);

  // Commission per shop part: its bracket by subtotal; category overrides item by item.
  const overrides = cfg.vendorCommission.categoryOverrides
    ? await categoryOverrides(q, [...new Set(shops.flatMap((x) => x.items.map((i) => i.categoryId)))])
    : {};
  const perShop = shops.map((shop) => ({ shopId: shop.shopId, ...rules.vendorCommission(cfg, shop.items, overrides) }));

  const itemsSubtotalCents = perShop.reduce((n, x) => n + x.subtotalCents, 0);
  const serviceFeeCents = rules.serviceFee(cfg, itemsSubtotalCents);
  const riderShareBps = cfg.riderShareBps;
  const riderEarningCents = rules.riderEarning(cfg, deliveryFeeCents);

  return {
    itemsSubtotalCents,
    deliveryFeeCents,
    serviceFeeCents,
    discountCents: 0,
    totalCents: itemsSubtotalCents + deliveryFeeCents + serviceFeeCents,
    pricingVersion: version.version,
    perShop,
    delivery: {
      routeDistanceM: route.distanceM,
      pickupOrder: route.pickups.map((p) => p.id),
      riderShareBps,
      riderEarningCents,
    },
    // Frozen on the order: the exact rules and inputs, so it can always be explained and never changes.
    snapshot: {
      pricedAt: new Date().toISOString(),
      pricingVersion: version.version,
      pricingRules: cfg,
      settings: Object.fromEntries(KEYS.map((k) => [k, s[k]])),
      categoryCommissionOverrides: overrides,
      routeKm: Math.round(routeKm * 1000) / 1000,
      routeStraightLineM: route.straightLineM,
      perShop: perShop.map((p) => ({ shopId: p.shopId, subtotalCents: p.subtotalCents, bracketBps: p.bracketBps })),
    },
  };
}

module.exports = { priceOrder, KEYS };
