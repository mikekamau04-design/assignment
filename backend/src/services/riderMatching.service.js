'use strict';

/**
 * Finding the best available riders near a point (Section 21: rider search must
 * consider distance, active status, current delivery status, availability and
 * rating). Used by the admin rider search now and by automatic delivery offers
 * in Phase 9.
 *
 * Eligible: verified (ACTIVE), ONLINE (not already on a delivery), not suspended,
 * with a location fresher than `delivery.rider_location_stale_seconds`, within
 * the search radius.
 *
 * Score (weights from `ranking.rider_weights`):
 *   distance    1 at the point, 0 at the edge of the radius
 *   rating      Bayesian average / 5 (a new rider is not punished or over-promoted)
 *   acceptance  share of delivery offers accepted in the last 30 days (1 with no history)
 */

const settings = require('./settings.service');

const RATING_PRIOR_MEAN = 4.0;
const RATING_PRIOR_WEIGHT = 5;

async function weights(q) {
  const raw = await settings.get('ranking.rider_weights', q);
  const w = {
    distance: Math.max(0, Number(raw.distance) || 0),
    rating: Math.max(0, Number(raw.rating) || 0),
    acceptance: Math.max(0, Number(raw.acceptance) || 0),
  };
  const total = w.distance + w.rating + w.acceptance || 1;
  return { distance: w.distance / total, rating: w.rating / total, acceptance: w.acceptance / total };
}

/**
 * @param {{lat:number,lng:number}} point
 * @param {{radiusKm?: number, limit?: number, excludeRiderIds?: string[]}} options
 */
async function rankAvailableRiders(q, point, { radiusKm, limit = 10, excludeRiderIds = [] } = {}) {
  const radius = (radiusKm ?? Number(await settings.get('delivery.rider_search_radius_km', q))) * 1000;
  const staleSeconds = Number(await settings.get('delivery.rider_location_stale_seconds', q));
  const w = await weights(q);

  const { rows } = await q.query(
    `WITH o AS (SELECT ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography AS g),
     offers AS (
       SELECT rider_id,
              count(*) FILTER (WHERE status IN ('ACCEPTED', 'COMPLETED', 'REASSIGNED', 'CANCELLED_BY_RIDER')) AS accepted,
              count(*) AS offered
         FROM rider_assignments
        WHERE offered_at > now() - interval '30 days'
        GROUP BY rider_id
     ),
     candidates AS (
       SELECT r.user_id, u.full_name, u.profile_photo_key, r.vehicle_type, r.vehicle_make, r.vehicle_color,
              r.plate_number, r.rating_avg, r.rating_count, l.recorded_at,
              ST_Y(l.location::geometry) AS lat, ST_X(l.location::geometry) AS lng,
              ST_Distance(l.location, o.g) AS distance_m,
              coalesce(of.accepted::float8 / nullif(of.offered, 0), 1.0) AS acceptance
         FROM riders r
         JOIN users u ON u.id = r.user_id AND u.status = 'ACTIVE' AND u.deleted_at IS NULL
         JOIN rider_locations l ON l.rider_id = r.user_id
         CROSS JOIN o
         LEFT JOIN offers of ON of.rider_id = r.user_id
        WHERE r.account_status = 'ACTIVE'
          AND r.availability = 'ONLINE'
          AND l.recorded_at > now() - make_interval(secs => $4::float8)
          AND ST_DWithin(l.location, o.g, $3::float8)
          AND NOT (r.user_id = ANY($5::uuid[]))
          AND NOT EXISTS (
            SELECT 1 FROM suspensions s
             WHERE s.user_id = r.user_id AND s.subject_type = 'RIDER' AND s.status = 'ACTIVE'
               AND (s.expires_at IS NULL OR s.expires_at > now()))
     )
     SELECT *,
            $6::float8 * (1 - distance_m / $3::float8)
          + $7::float8 * ((${RATING_PRIOR_WEIGHT} * ${RATING_PRIOR_MEAN} + rating_avg * rating_count)
                          / (${RATING_PRIOR_WEIGHT} + rating_count) / 5)::float8
          + $8::float8 * acceptance AS score
       FROM candidates
      ORDER BY score DESC, distance_m ASC, user_id
      LIMIT $9`,
    [point.lat, point.lng, radius, staleSeconds, excludeRiderIds, w.distance, w.rating, w.acceptance, limit],
  );
  return rows;
}

module.exports = { rankAvailableRiders };
