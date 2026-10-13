'use strict';

/** SQL for Kenya's administrative geography (counties, sub-counties). */

async function listCounties(q) {
  const { rows } = await q.query(
    `SELECT id, name, slug, ST_Y(hq_location::geometry) AS lat, ST_X(hq_location::geometry) AS lng
       FROM counties WHERE is_active ORDER BY name`,
  );
  return rows;
}

async function listSubCounties(q, countyId) {
  const { rows } = await q.query(
    'SELECT id, county_id, name FROM sub_counties WHERE county_id = $1 AND is_active ORDER BY name',
    [countyId],
  );
  return rows;
}

async function countyExists(q, countyId) {
  const { rows } = await q.query('SELECT 1 FROM counties WHERE id = $1 AND is_active', [countyId]);
  return rows.length > 0;
}

/** True when the sub-county exists, is active and belongs to the county. */
async function subCountyInCounty(q, subCountyId, countyId) {
  const { rows } = await q.query('SELECT 1 FROM sub_counties WHERE id = $1 AND county_id = $2 AND is_active', [
    subCountyId,
    countyId,
  ]);
  return rows.length > 0;
}

module.exports = { listCounties, listSubCounties, countyExists, subCountyInCounty };
