'use strict';

/** SQL for customers' saved delivery addresses. Ownership is always part of the WHERE clause. */

const ADDRESS_SELECT = `
  a.id, a.label, ST_Y(a.location::geometry) AS lat, ST_X(a.location::geometry) AS lng,
  a.county_id, c.name AS county_name, a.sub_county_id, sc.name AS sub_county_name,
  a.address_line, a.landmark, a.delivery_instructions, a.is_default, a.created_at, a.updated_at`;

const ADDRESS_FROM = `
  FROM addresses a
  JOIN counties c ON c.id = a.county_id
  LEFT JOIN sub_counties sc ON sc.id = a.sub_county_id`;

async function listForCustomer(q, customerId) {
  const { rows } = await q.query(
    `SELECT ${ADDRESS_SELECT} ${ADDRESS_FROM}
      WHERE a.customer_id = $1 AND a.deleted_at IS NULL
      ORDER BY a.is_default DESC, a.updated_at DESC`,
    [customerId],
  );
  return rows;
}

async function findOwned(q, customerId, addressId, { forUpdate = false } = {}) {
  const { rows } = await q.query(
    `SELECT ${ADDRESS_SELECT} ${ADDRESS_FROM}
      WHERE a.id = $2 AND a.customer_id = $1 AND a.deleted_at IS NULL
      ${forUpdate ? 'FOR UPDATE OF a' : ''}`,
    [customerId, addressId],
  );
  return rows[0] || null;
}

async function countForCustomer(q, customerId) {
  const { rows } = await q.query('SELECT count(*) AS n FROM addresses WHERE customer_id = $1 AND deleted_at IS NULL', [
    customerId,
  ]);
  return rows[0].n;
}

async function insert(q, customerId, a) {
  const { rows } = await q.query(
    `INSERT INTO addresses (customer_id, label, location, county_id, sub_county_id, address_line, landmark,
                            delivery_instructions, is_default)
     VALUES ($1, $2, ST_SetSRID(ST_MakePoint($4, $3), 4326)::geography, $5, $6, $7, $8, $9, false)
     RETURNING id`,
    [
      customerId,
      a.label,
      a.lat,
      a.lng,
      a.countyId,
      a.subCountyId ?? null,
      a.addressLine,
      a.landmark ?? null,
      a.deliveryInstructions ?? null,
    ],
  );
  return rows[0].id;
}

async function update(q, customerId, addressId, a) {
  await q.query(
    `UPDATE addresses
        SET label = $3, location = ST_SetSRID(ST_MakePoint($5, $4), 4326)::geography,
            county_id = $6, sub_county_id = $7, address_line = $8, landmark = $9, delivery_instructions = $10
      WHERE id = $2 AND customer_id = $1 AND deleted_at IS NULL`,
    [
      customerId,
      addressId,
      a.label,
      a.lat,
      a.lng,
      a.countyId,
      a.subCountyId ?? null,
      a.addressLine,
      a.landmark ?? null,
      a.deliveryInstructions ?? null,
    ],
  );
}

/** Makes one address the default and keeps customers.default_address_id in step. */
async function setDefault(q, customerId, addressId) {
  await q.query('UPDATE addresses SET is_default = false WHERE customer_id = $1 AND is_default', [customerId]);
  if (addressId) {
    await q.query('UPDATE addresses SET is_default = true WHERE id = $2 AND customer_id = $1', [customerId, addressId]);
  }
  await q.query('UPDATE customers SET default_address_id = $2 WHERE user_id = $1', [customerId, addressId]);
}

/**
 * Hard-deletes the address. Orders keep their own snapshot of the delivery address
 * (orders.address_id is set to NULL), so no personal location lingers unnecessarily.
 */
async function remove(q, customerId, addressId) {
  const { rowCount } = await q.query('DELETE FROM addresses WHERE id = $2 AND customer_id = $1', [
    customerId,
    addressId,
  ]);
  return rowCount;
}

async function mostRecentId(q, customerId) {
  const { rows } = await q.query(
    `SELECT id FROM addresses WHERE customer_id = $1 AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`,
    [customerId],
  );
  return rows[0] ? rows[0].id : null;
}

module.exports = { listForCustomer, findOwned, countForCustomer, insert, update, setDefault, remove, mostRecentId };
