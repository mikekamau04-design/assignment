'use strict';

/**
 * Pickup sequence planning (Section 13: "the system should generate an efficient
 * pickup sequence").
 *
 * The rider visits every shop, then the customer. For up to 7 shops every order
 * is tried (7! = 5,040 routes, instant) so the result is the true shortest route;
 * beyond that a nearest-neighbour heuristic is used.
 *
 * Distances are straight-line (great-circle) x `delivery.road_factor`. This is a
 * pricing estimate that works offline; Phase 9 can refine the rider's actual
 * directions through the maps provider without changing prices already charged.
 */

const EARTH_RADIUS_M = 6_371_000;

/** Great-circle distance in metres. */
function haversine(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

function pathLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += haversine(points[i - 1], points[i]);
  return total;
}

function* permutations(items) {
  if (items.length <= 1) {
    yield items;
    return;
  }
  for (let i = 0; i < items.length; i += 1) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const p of permutations(rest)) yield [items[i], ...p];
  }
}

function nearestNeighbour(pickups, dropoff) {
  // Start with the shop farthest from the customer, then always go to the closest remaining shop.
  const remaining = [...pickups].sort((a, b) => haversine(b, dropoff) - haversine(a, dropoff));
  const route = [remaining.shift()];
  while (remaining.length) {
    const last = route[route.length - 1];
    remaining.sort((a, b) => haversine(last, a) - haversine(last, b));
    route.push(remaining.shift());
  }
  return route;
}

/**
 * @param pickups  [{ id, lat, lng }]  shops to collect from
 * @param dropoff  { lat, lng }        the customer
 * @param roadFactor  straight-line -> road distance estimate
 * @returns {{ pickups: Array, distanceM: number, straightLineM: number }}
 */
function planRoute(pickups, dropoff, roadFactor = 1.3) {
  if (!pickups.length) throw new Error('A route needs at least one pickup');
  let best;
  if (pickups.length <= 7) {
    for (const order of permutations(pickups)) {
      const length = pathLength([...order, dropoff]);
      if (!best || length < best.length) best = { order, length };
    }
  } else {
    const order = nearestNeighbour(pickups, dropoff);
    best = { order, length: pathLength([...order, dropoff]) };
  }
  return {
    pickups: best.order,
    straightLineM: Math.round(best.length),
    distanceM: Math.round(best.length * roadFactor),
  };
}

module.exports = { haversine, planRoute };
