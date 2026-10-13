'use strict';

const { encryptField } = require('../../src/utils/crypto');

/**
 * Test data builders. Every value that must be unique gets a random suffix so
 * test files never collide, even though they share one database.
 */

const { randomInt, randomUUID } = require('node:crypto');

const uniq = () => randomUUID().slice(0, 8);
const kenyanPhone = () => `+2547${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;

// Well-known points (longitude, latitude).
const PLACES = {
  nairobiCbd: { lng: 36.8219, lat: -1.2864, countyId: 47 },
  westlands: { lng: 36.8108, lat: -1.2676, countyId: 47 },
  thika: { lng: 37.0693, lat: -1.0333, countyId: 22 }, // ~40 km from Nairobi CBD
  nakuru: { lng: 36.08, lat: -0.3031, countyId: 32 }, // ~135 km from Nairobi CBD
  mombasa: { lng: 39.6682, lat: -4.0435, countyId: 1 },
};

async function createUser(db, overrides = {}) {
  const u = {
    fullName: 'Test User',
    email: `user-${uniq()}@example.com`,
    phone: kenyanPhone(),
    passwordHash: 'not-a-real-hash',
    ...overrides,
  };
  const { rows } = await db.query(
    `INSERT INTO users (full_name, email, phone_e164, password_hash)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [u.fullName, u.email, u.phone, u.passwordHash],
  );
  return rows[0];
}

async function categoryIds(db, slug = 'groceries') {
  const { rows } = await db.query(
    `SELECT c.id AS category_id, s.id AS subcategory_id
       FROM categories c JOIN subcategories s ON s.category_id = c.id
      WHERE c.slug = $1 ORDER BY s.sort_order LIMIT 1`,
    [slug],
  );
  return rows[0];
}

async function createVendorWithShop(db, { name, place = PLACES.nairobiCbd, isOpen = true } = {}) {
  const user = await createUser(db, { fullName: 'Vendor Owner' });
  await db.query(
    `INSERT INTO vendors (user_id, account_status, national_id_encrypted, national_id_hash, national_id_last4)
     VALUES ($1, 'ACTIVE', $3, $2, '1234')`,
    [user.id, `hash-${uniq()}`, encryptField('20001234')],
  );
  const { category_id: categoryId } = await categoryIds(db);
  const shopName = name || `Shop ${uniq()}`;
  const { rows } = await db.query(
    `INSERT INTO shops (vendor_id, name, slug, primary_category_id, location, county_id, address_text, is_open)
     VALUES ($1, $2, $3, $4, ST_SetSRID(ST_MakePoint($5, $6), 4326)::geography, $7, 'Test street', $8)
     RETURNING *`,
    [user.id, shopName, `shop-${uniq()}`, categoryId, place.lng, place.lat, place.countyId, isOpen],
  );
  return { user, shop: rows[0] };
}

async function createRider(db, { accountStatus = 'PENDING_VERIFICATION' } = {}) {
  const user = await createUser(db, { fullName: 'Test Rider' });
  const { rows } = await db.query(
    `INSERT INTO riders (user_id, account_status, vehicle_type, plate_number, driving_licence_no,
                         national_id_encrypted, national_id_hash, national_id_last4, county_id)
     VALUES ($1, $2, 'MOTORBIKE', $3, 'DL123456', $5, $4, '5678', 47) RETURNING *`,
    [
      user.id,
      accountStatus,
      `KM${String(randomInt(0, 10_000_000)).padStart(7, '0')}`.slice(0, 10),
      `hash-${uniq()}`,
      encryptField('30005678'),
    ],
  );
  return { user, rider: rows[0] };
}

/** An approved, active product (bypassing moderation) for cart and search tests. */
async function createProduct(db, shopId, { name, priceCents = 10_000, stock = 10, categorySlug = 'groceries' } = {}) {
  const cat = await categoryIds(db, categorySlug);
  const { rows } = await db.query(
    `INSERT INTO products (shop_id, category_id, subcategory_id, name, unit_price_cents, stock_qty, status, approved_at)
     VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $6 > 0 THEN 'ACTIVE' ELSE 'OUT_OF_STOCK' END::product_status, now())
     RETURNING *`,
    [shopId, cat.category_id, cat.subcategory_id, name || `Product ${uniq()}`, priceCents, stock],
  );
  return rows[0];
}

module.exports = {
  createProduct,
  uniq,
  kenyanPhone,
  PLACES,
  createUser,
  createVendorWithShop,
  createRider,
  categoryIds,
};
