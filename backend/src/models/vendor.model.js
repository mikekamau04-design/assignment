'use strict';

/** SQL for vendors, their shops and their documents. */

const { randomBytes } = require('node:crypto');

const VENDOR_SELECT = `
  v.user_id AS vendor_id, v.account_status, v.national_id_last4, v.kra_pin, v.business_reg_no,
  v.approved_at, v.rejection_reason, v.created_at AS vendor_created_at,
  u.full_name, u.email, u.phone_e164, u.email_verified_at, u.phone_verified_at, u.status AS user_status,
  s.id AS shop_id, s.name::text AS shop_name, s.slug, s.description, s.primary_category_id,
  cat.name::text AS category_name, s.phone_e164 AS shop_phone, s.is_open, s.logo_key, s.banner_key,
  s.rating_avg, s.rating_count, s.location_locked_at, s.address_text,
  ST_Y(s.location::geometry) AS lat, ST_X(s.location::geometry) AS lng,
  s.county_id, co.name AS county_name, s.sub_county_id, sc.name AS sub_county_name,
  s.approval_status, s.approval_note, s.created_at AS shop_created_at`;

const VENDOR_FROM = `
  FROM vendors v
  JOIN users u ON u.id = v.user_id
  JOIN shops s ON s.vendor_id = v.user_id
  JOIN categories cat ON cat.id = s.primary_category_id
  JOIN counties co ON co.id = s.county_id
  LEFT JOIN sub_counties sc ON sc.id = s.sub_county_id`;

/**
 * The vendor with one of its shops: `shopId`, else the branch chosen for this
 * request (X-Shop-Id), else the first approved shop.
 */
async function findByUserId(q, userId, { forUpdate = false, shopId } = {}) {
  const branch = shopId ?? require('../middleware/branch').currentShopId();
  const { rows } = await q.query(
    `SELECT ${VENDOR_SELECT} ${VENDOR_FROM}
      WHERE v.user_id = $1 AND s.deleted_at IS NULL AND ($2::uuid IS NULL OR s.id = $2)
      ORDER BY (s.approval_status = 'APPROVED') DESC, s.created_at
      LIMIT 1 ${forUpdate ? 'FOR UPDATE OF v, s' : ''}`,
    [userId, branch],
  );
  return rows[0] || null;
}

/** All of a vendor's branches. */
async function listShops(q, userId) {
  const { rows } = await q.query(
    `SELECT s.id, s.name::text AS name, s.slug, s.approval_status, s.approval_note, s.is_open, s.logo_key,
            s.rating_avg, s.rating_count, s.address_text, s.created_at, s.branch_requested_at,
            co.name AS county_name, sc.name AS sub_county_name, cat.name::text AS category_name,
            shop_is_accepting_orders(s.id) AS open_now,
            ST_Y(s.location::geometry) AS lat, ST_X(s.location::geometry) AS lng
       FROM shops s JOIN counties co ON co.id = s.county_id LEFT JOIN sub_counties sc ON sc.id = s.sub_county_id
       JOIN categories cat ON cat.id = s.primary_category_id
      WHERE s.vendor_id = $1 AND s.deleted_at IS NULL ORDER BY s.created_at`,
    [userId],
  );
  return rows;
}

/** One National ID per person across vendors AND riders (a rider cannot also be a vendor). */
async function nationalIdTaken(q, nationalIdHash) {
  const { rows } = await q.query(
    `SELECT 1 FROM vendors WHERE national_id_hash = $1
     UNION ALL SELECT 1 FROM riders WHERE national_id_hash = $1 LIMIT 1`,
    [nationalIdHash],
  );
  return rows.length > 0;
}

async function shopNameTaken(q, name, exceptShopId = null) {
  const { rows } = await q.query('SELECT 1 FROM shops WHERE name = $1 AND ($2::uuid IS NULL OR id <> $2)', [
    name,
    exceptShopId,
  ]);
  return rows.length > 0;
}

function slugify(name) {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 80);
  return base || 'shop';
}

/** A URL slug for the shop name; adds a short random suffix only if the plain one is taken. */
async function uniqueSlug(q, name) {
  const base = slugify(name);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const slug = attempt === 0 ? base : `${base}-${randomBytes(2).toString('hex')}`;
    const { rows } = await q.query('SELECT 1 FROM shops WHERE slug = $1', [slug]);
    if (!rows.length) return slug;
  }
  return `${base}-${randomBytes(4).toString('hex')}`;
}

async function categoryIsActive(q, categoryId) {
  const { rows } = await q.query('SELECT 1 FROM categories WHERE id = $1 AND is_active', [categoryId]);
  return rows.length > 0;
}

async function insertDocument(q, vendorId, doc) {
  const { rows } = await q.query(
    `INSERT INTO vendor_documents (vendor_id, type, storage_key, mime_type, size_bytes, sha256)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [vendorId, doc.type, doc.key, doc.mime, doc.size, doc.sha256],
  );
  return rows[0].id;
}

async function listDocuments(q, vendorId) {
  const { rows } = await q.query(
    `SELECT id, type, mime_type, size_bytes, review_status, review_note, reviewed_at, created_at, storage_key
       FROM vendor_documents WHERE vendor_id = $1 ORDER BY created_at DESC`,
    [vendorId],
  );
  return rows;
}

module.exports = {
  listShops,
  findByUserId,
  nationalIdTaken,
  shopNameTaken,
  uniqueSlug,
  slugify,
  categoryIsActive,
  insertDocument,
  listDocuments,
  VENDOR_SELECT,
  VENDOR_FROM,
};
