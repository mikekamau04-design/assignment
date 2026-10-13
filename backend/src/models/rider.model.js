'use strict';

/** SQL for riders, their documents and their latest location. */

const RIDER_SELECT = `
  r.user_id AS rider_id, r.account_status, r.availability, r.vehicle_type, r.plate_number, r.driving_licence_no,
  r.vehicle_make, r.vehicle_color, r.national_id_last4, r.rating_avg, r.rating_count, r.approved_at,
  r.rejection_reason, r.last_online_at, r.created_at AS rider_created_at,
  r.county_id, co.name AS county_name, r.sub_county_id, sc.name AS sub_county_name,
  u.full_name, u.email, u.phone_e164, u.email_verified_at, u.phone_verified_at, u.profile_photo_key,
  ST_Y(l.location::geometry) AS lat, ST_X(l.location::geometry) AS lng, l.recorded_at AS location_at`;

const RIDER_FROM = `
  FROM riders r
  JOIN users u ON u.id = r.user_id
  JOIN counties co ON co.id = r.county_id
  LEFT JOIN sub_counties sc ON sc.id = r.sub_county_id
  LEFT JOIN rider_locations l ON l.rider_id = r.user_id`;

async function findByUserId(q, userId, { forUpdate = false } = {}) {
  const { rows } = await q.query(
    `SELECT ${RIDER_SELECT} ${RIDER_FROM} WHERE r.user_id = $1 ${forUpdate ? 'FOR UPDATE OF r' : ''}`,
    [userId],
  );
  return rows[0] || null;
}

async function plateTaken(q, plate) {
  const { rows } = await q.query('SELECT 1 FROM riders WHERE plate_number = $1', [plate]);
  return rows.length > 0;
}

async function insertDocument(q, riderId, doc) {
  await q.query(
    `INSERT INTO rider_documents (rider_id, type, storage_key, mime_type, size_bytes, sha256)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [riderId, doc.type, doc.key, doc.mime, doc.size, doc.sha256],
  );
}

async function listDocuments(q, riderId) {
  const { rows } = await q.query(
    `SELECT id, type, mime_type, size_bytes, review_status, review_note, created_at, storage_key
       FROM rider_documents WHERE rider_id = $1 ORDER BY created_at DESC`,
    [riderId],
  );
  return rows;
}

/** Stores the newest point only; late-arriving older points never move the rider backwards. */
async function upsertLocation(q, riderId, p) {
  await q.query(
    `INSERT INTO rider_locations (rider_id, location, heading_deg, speed_mps, accuracy_m, recorded_at)
     VALUES ($1, ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography, $4, $5, $6, $7)
     ON CONFLICT (rider_id) DO UPDATE SET
       location = EXCLUDED.location, heading_deg = EXCLUDED.heading_deg, speed_mps = EXCLUDED.speed_mps,
       accuracy_m = EXCLUDED.accuracy_m, recorded_at = EXCLUDED.recorded_at
     WHERE rider_locations.recorded_at < EXCLUDED.recorded_at`,
    [riderId, p.lat, p.lng, p.heading ?? null, p.speed ?? null, p.accuracy ?? null, p.recordedAt],
  );
}

async function deleteLocation(q, riderId) {
  await q.query('DELETE FROM rider_locations WHERE rider_id = $1', [riderId]);
}

/** The delivery the rider is carrying right now, if any (deliveries arrive in Phase 9). */
async function activeDeliveryId(q, riderId) {
  const { rows } = await q.query(
    `SELECT id FROM deliveries
      WHERE current_rider_id = $1
        AND status IN ('ASSIGNED', 'EN_ROUTE_TO_PICKUP', 'PICKING_UP', 'ALL_COLLECTED', 'OUT_FOR_DELIVERY')
      LIMIT 1`,
    [riderId],
  );
  return rows[0] ? rows[0].id : null;
}

module.exports = {
  RIDER_SELECT,
  RIDER_FROM,
  findByUserId,
  plateTaken,
  insertDocument,
  listDocuments,
  upsertLocation,
  deleteLocation,
  activeDeliveryId,
};
