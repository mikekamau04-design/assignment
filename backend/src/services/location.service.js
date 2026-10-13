'use strict';

/**
 * "Where is this point?" for a Kenya-only platform.
 *
 * Exact mode (after `npm run db:import-boundaries`): the point is matched against
 * county / sub-county boundary polygons. A point in no county is outside Kenya.
 *
 * Approximate mode (no boundaries loaded yet): the point must lie inside Kenya's
 * bounding box, and the county is the one whose headquarters is nearest. This is
 * labelled `approximate: true` so callers never present it as a fact; addresses
 * saved in this mode keep the county the customer chose.
 *
 * Coordinates passed here are never stored by this service.
 */

const db = require('../config/database');
const AppError = require('../utils/AppError');

// Kenya's extent with a small margin (degrees).
const KENYA_BBOX = Object.freeze({ minLat: -4.9, maxLat: 5.2, minLng: 33.8, maxLng: 42.1 });

function inKenyaBoundingBox(lat, lng) {
  return lat >= KENYA_BBOX.minLat && lat <= KENYA_BBOX.maxLat && lng >= KENYA_BBOX.minLng && lng <= KENYA_BBOX.maxLng;
}

async function boundariesLoaded(q = db) {
  const { rows } = await q.query('SELECT count(*) AS n FROM counties WHERE boundary IS NOT NULL AND is_active');
  const { rows: total } = await q.query('SELECT count(*) AS n FROM counties WHERE is_active');
  return rows[0].n > 0 && rows[0].n === total[0].n;
}

/**
 * @returns {Promise<{inServiceArea: boolean, approximate: boolean,
 *   county: {id, name}|null, subCounty: {id, name}|null}>}
 */
async function resolve(lat, lng, q = db) {
  if (await boundariesLoaded(q)) {
    const { rows } = await q.query(
      `WITH p AS (SELECT ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography AS g)
       SELECT c.id AS county_id, c.name AS county_name, sc.id AS sub_county_id, sc.name AS sub_county_name
         FROM p
         JOIN counties c ON c.is_active AND ST_Covers(c.boundary, p.g)
         LEFT JOIN LATERAL (
           SELECT id, name FROM sub_counties
            WHERE county_id = c.id AND is_active AND boundary IS NOT NULL AND ST_Covers(boundary, p.g)
            LIMIT 1
         ) sc ON true
        LIMIT 1`,
      [lat, lng],
    );
    if (!rows.length) return { inServiceArea: false, approximate: false, county: null, subCounty: null };
    const r = rows[0];
    return {
      inServiceArea: true,
      approximate: false,
      county: { id: r.county_id, name: r.county_name },
      subCounty: r.sub_county_id ? { id: r.sub_county_id, name: r.sub_county_name } : null,
    };
  }

  if (!inKenyaBoundingBox(lat, lng)) return { inServiceArea: false, approximate: true, county: null, subCounty: null };
  // Nearest county headquarters among ALL counties: a point near a county where service is
  // paused must be refused, not quietly assigned to the next active county.
  const { rows } = await q.query(
    `SELECT id, name, is_active FROM counties
      ORDER BY hq_location <-> ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography
      LIMIT 1`,
    [lat, lng],
  );
  if (!rows[0] || !rows[0].is_active) return { inServiceArea: false, approximate: true, county: null, subCounty: null };
  return { inServiceArea: true, approximate: true, county: { id: rows[0].id, name: rows[0].name }, subCounty: null };
}

/** Throws OUTSIDE_SERVICE_AREA unless the point is in Kenya. */
async function assertInServiceArea(lat, lng, q = db) {
  const result = await resolve(lat, lng, q);
  if (!result.inServiceArea) throw new AppError('OUTSIDE_SERVICE_AREA');
  return result;
}

// -----------------------------------------------------------------------------
// Boundary import (GeoJSON from the open Kenya administrative boundaries dataset)
// -----------------------------------------------------------------------------

/** "Murang'a" / "MURANGA" / "Elgeyo Marakwet" -> "muranga" / "muranga" / "elgeyomarakwet" */
function normaliseName(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z]/g, '');
}

/**
 * Sets county (level 'county') or sub-county (level 'sub_county') boundaries from
 * GeoJSON features, matching by name. Runs in one transaction: all or nothing.
 * @returns {{updated: number, unmatched: string[]}}
 */
async function importBoundaries(features, { level, nameProperty, countyProperty }) {
  return db.withTransaction(async (c) => {
    const table = level === 'county' ? 'counties' : 'sub_counties';
    const { rows: targets } = await c.query(
      level === 'county'
        ? 'SELECT id, name, NULL::text AS county_name FROM counties'
        : 'SELECT s.id, s.name, c.name AS county_name FROM sub_counties s JOIN counties c ON c.id = s.county_id',
    );
    const index = new Map(
      targets.map((t) => [
        level === 'county' ? normaliseName(t.name) : `${normaliseName(t.county_name)}|${normaliseName(t.name)}`,
        t.id,
      ]),
    );

    let updated = 0;
    const unmatched = [];
    for (const feature of features) {
      const props = feature.properties || {};
      const name = props[nameProperty];
      const key =
        level === 'county' ? normaliseName(name) : `${normaliseName(props[countyProperty])}|${normaliseName(name)}`;
      const id = index.get(key);
      if (!id || !feature.geometry) {
        unmatched.push(level === 'county' ? String(name) : `${props[countyProperty]} / ${name}`);
        continue;
      }
      await c.query(
        `UPDATE ${table}
            SET boundary = ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($2), 4326)), 3))::geography
          WHERE id = $1`,
        [id, JSON.stringify(feature.geometry)],
      );
      updated += 1;
    }
    return { updated, unmatched };
  });
}

module.exports = {
  resolve,
  assertInServiceArea,
  boundariesLoaded,
  importBoundaries,
  normaliseName,
  inKenyaBoundingBox,
  KENYA_BBOX,
};
