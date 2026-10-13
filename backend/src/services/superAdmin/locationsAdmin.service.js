'use strict';

/**
 * Kenya Location Management (Section 41). The 47 counties are fixed by the
 * Constitution, so they are never created or deleted here: a Super Admin can
 * correct a name or pause service in a county. Sub-counties can be added,
 * renamed and switched on or off. Every change is audited.
 *
 * Pausing a county (is_active = false) makes every location inside it "outside
 * the service area" for new orders, addresses and shop searches.
 */

const db = require('../../config/database');
const audit = require('../audit.service');
const AppError = require('../../utils/AppError');

async function list() {
  const { rows } = await db.query(
    `SELECT c.id, c.name, c.slug, c.is_active, c.boundary IS NOT NULL AS has_boundary,
            ST_Y(c.hq_location::geometry) AS lat, ST_X(c.hq_location::geometry) AS lng,
            (SELECT count(*)::int FROM shops s WHERE s.county_id = c.id AND s.deleted_at IS NULL) AS shops,
            (SELECT count(*)::int FROM customers cu WHERE cu.county_id = c.id) AS customers,
            coalesce((SELECT json_agg(json_build_object('id', sc.id, 'name', sc.name, 'isActive', sc.is_active,
                                                        'hasBoundary', sc.boundary IS NOT NULL) ORDER BY sc.name)
                        FROM sub_counties sc WHERE sc.county_id = c.id), '[]') AS sub_counties
       FROM counties c ORDER BY c.name`,
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    slug: r.slug,
    isActive: r.is_active,
    hasBoundary: r.has_boundary,
    headquarters: { lat: r.lat, lng: r.lng },
    shops: r.shops,
    customers: r.customers,
    subCounties: r.sub_counties,
  }));
}

async function updateCounty(id, auth, { name, isActive, reason }, ctx) {
  await db.withTransaction(async (c) => {
    const { rows } = await c.query('SELECT * FROM counties WHERE id = $1 FOR UPDATE', [id]);
    if (!rows.length) throw new AppError('NOT_FOUND', 'County not found.');
    const before = rows[0];
    const next = { name: name ?? before.name, isActive: isActive ?? before.is_active };
    if (next.name === before.name && next.isActive === before.is_active) return;
    await c.query('UPDATE counties SET name = $2, is_active = $3 WHERE id = $1', [id, next.name, next.isActive]);
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action:
        next.isActive !== before.is_active
          ? next.isActive
            ? 'COUNTY_SERVICE_RESUMED'
            : 'COUNTY_SERVICE_PAUSED'
          : 'COUNTY_RENAMED',
      targetType: 'COUNTY',
      targetId: id,
      targetLabel: before.name,
      previous: { name: before.name, isActive: before.is_active },
      next,
      reason,
      ctx,
    });
  });
  return (await list()).find((c) => c.id === id);
}

async function createSubCounty(countyId, auth, { name, reason }, ctx) {
  await db.withTransaction(async (c) => {
    const { rows: county } = await c.query('SELECT name FROM counties WHERE id = $1', [countyId]);
    if (!county.length) throw new AppError('NOT_FOUND', 'County not found.');
    const { rows: dup } = await c.query('SELECT 1 FROM sub_counties WHERE county_id = $1 AND lower(name) = lower($2)', [
      countyId,
      name,
    ]);
    if (dup.length) throw new AppError('CONFLICT', 'This county already has a sub-county with that name.');
    const { rows } = await c.query('INSERT INTO sub_counties (county_id, name) VALUES ($1, $2) RETURNING id', [
      countyId,
      name,
    ]);
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'SUB_COUNTY_CREATED',
      targetType: 'SUB_COUNTY',
      targetId: rows[0].id,
      targetLabel: `${name}, ${county[0].name}`,
      next: { name, countyId },
      reason: reason ?? null,
      ctx,
    });
  });
  return (await list()).find((c) => c.id === countyId);
}

async function updateSubCounty(id, auth, { name, isActive, reason }, ctx) {
  let countyId;
  await db.withTransaction(async (c) => {
    const { rows } = await c.query(
      'SELECT sc.*, c.name AS county FROM sub_counties sc JOIN counties c ON c.id = sc.county_id WHERE sc.id = $1 FOR UPDATE OF sc',
      [id],
    );
    if (!rows.length) throw new AppError('NOT_FOUND', 'Sub-county not found.');
    const before = rows[0];
    countyId = before.county_id;
    const next = { name: name ?? before.name, isActive: isActive ?? before.is_active };
    if (next.name === before.name && next.isActive === before.is_active) return;
    if (next.name !== before.name) {
      const { rows: dup } = await c.query(
        'SELECT 1 FROM sub_counties WHERE county_id = $1 AND lower(name) = lower($2) AND id <> $3',
        [before.county_id, next.name, id],
      );
      if (dup.length) throw new AppError('CONFLICT', 'This county already has a sub-county with that name.');
    }
    await c.query('UPDATE sub_counties SET name = $2, is_active = $3 WHERE id = $1', [id, next.name, next.isActive]);
    await audit.record(c, {
      actor: await audit.actorFromAuth(c, auth),
      action: 'SUB_COUNTY_UPDATED',
      targetType: 'SUB_COUNTY',
      targetId: id,
      targetLabel: `${before.name}, ${before.county}`,
      previous: { name: before.name, isActive: before.is_active },
      next,
      reason: reason ?? null,
      ctx,
    });
  });
  return (await list()).find((c) => c.id === countyId);
}

module.exports = { list, updateCounty, createSubCounty, updateSubCounty };
