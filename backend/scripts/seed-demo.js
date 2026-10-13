'use strict';

/**
 * npm run seed:demo  -  DEVELOPMENT ONLY
 *
 * Adds a demo customer and a handful of approved shops around Nairobi (plus two
 * far away, to show the 50 km radius at work) so the API and apps have something
 * to browse, with AfriCart's own illustrations as product pictures, shop logos
 * and banners, and two demo adverts. Safe to re-run: existing data is kept and
 * only what is missing is added.
 * Refuses to run in production or against a database not meant for development.
 */

const { randomInt } = require('node:crypto');
const db = require('../src/config/database');
const config = require('../src/config');
const users = require('../src/models/user.model');
const { hashPassword } = require('../src/utils/password');
const { encryptField, blindIndex } = require('../src/utils/crypto');
const sharp = require('sharp');
const storage = require('../src/providers/storage');
const art = require('./lib/art');

const DEMO_PASSWORD = 'Demo2026pass';
const CUSTOMER_EMAIL = 'demo.customer@africart.test';

// Products per demo shop: [name, price in KES, stock, category slug (default: the shop's own)]
const PRODUCTS = {
  'Mama Njeri Groceries': [
    ['Sukuma wiki (bunch)', 30, 80],
    ['Tomatoes 1kg', 120, 40],
    ['Unga wa ugali 2kg', 220, 60],
    ['Fresh milk 500ml', 65, 50],
  ],
  'Westlands Electronics Hub': [
    ['Samsung fast phone charger', 1500, 25],
    ['USB-C charging cable 1m', 500, 60],
    ['Wired earphones', 800, 30],
  ],
  'Nyama Choma Corner': [
    ['Nyama choma (goat) 1kg', 1200, 20],
    ['Kachumbari', 150, 50],
    ['Ugali', 100, 80],
  ],
  'Kilimani Pharmacy': [
    ['Paracetamol 500mg (24 tabs)', 100, 100],
    ['Vitamin C 1000mg (20 tabs)', 450, 40],
  ],
  'Kasarani Hardware': [
    ['Claw hammer', 650, 15],
    ['Emulsion paint 4L (white)', 2800, 10],
  ],
  'Thika Road Fashion House': [
    ['Kitenge shirt', 1800, 12],
    ['Leather sandals', 900, 0],
  ],
  // A supermarket sells across categories: its page offers a filter of only these.
  'Ruiru Supermarket': [
    ['Pishori rice 2kg', 360, 45, 'groceries'],
    ['Cooking oil 1L', 380, 35, 'groceries'],
    ['Fresh milk 500ml', 65, 60, 'groceries'],
    ['Tomatoes 1kg', 110, 30, 'groceries'],
    ['USB-C charging cable 1m', 450, 20, 'electronics'],
    ['Paracetamol 500mg (24 tabs)', 95, 40, 'pharmacy'],
    ['Claw hammer', 700, 6, 'hardware'],
  ],
  'Nakuru Lakeside Mart': [['Hass avocado', 50, 200]],
  'Mombasa Spice Traders': [['Pilau masala 100g', 150, 70]],
};

// name, category slug, lng, lat, county, open?, rating, reviews, description
const SHOPS = [
  [
    'Mama Njeri Groceries',
    'groceries',
    36.8172,
    -1.2833,
    47,
    true,
    4.7,
    212,
    'Fresh sukuma, tomatoes and daily essentials in the CBD.',
  ],
  [
    'Westlands Electronics Hub',
    'electronics',
    36.8108,
    -1.2676,
    47,
    true,
    4.4,
    87,
    'Phones, chargers and accessories.',
  ],
  [
    'Nyama Choma Corner',
    'restaurants',
    36.7822,
    -1.2921,
    47,
    true,
    4.8,
    530,
    'Grilled goat and beef, kachumbari and ugali.',
  ],
  ['Kilimani Pharmacy', 'pharmacy', 36.7836, -1.2896, 47, false, 4.6, 64, 'Over-the-counter medicines and first aid.'],
  ['Kasarani Hardware', 'hardware', 36.8986, -1.2213, 47, true, 4.1, 23, 'Tools, paint and building materials.'],
  ['Thika Road Fashion House', 'fashion', 36.9205, -1.2192, 47, true, 3.9, 12, "Men's and women's clothing and shoes."],
  [
    'Ruiru Supermarket',
    'general-stores',
    36.9608,
    -1.1466,
    22,
    true,
    4.3,
    140,
    'Everyday groceries and household goods.',
  ],
  [
    'Nakuru Lakeside Mart',
    'groceries',
    36.08,
    -0.3031,
    32,
    true,
    4.9,
    300,
    'Outside the Nairobi 50 km radius (for testing).',
  ],
  [
    'Mombasa Spice Traders',
    'food',
    39.6682,
    -4.0435,
    1,
    true,
    4.8,
    410,
    'Outside the Nairobi 50 km radius (for testing).',
  ],
];

const slugify = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
const phone = () => `+2547${String(randomInt(0, 1e8)).padStart(8, '0')}`;

/** Stocks the demo shops with any demo product they do not have yet. Safe to re-run. */
async function addDemoProducts() {
  let added = 0;
  for (const [shopName, items] of Object.entries(PRODUCTS)) {
    const { rows } = await db.query('SELECT id, primary_category_id AS cat FROM shops WHERE name = $1', [shopName]);
    const shop = rows[0];
    if (!shop) continue;
    for (const [name, kes, stock, categorySlug] of items) {
      const { rowCount } = await db.query(
        `INSERT INTO products (shop_id, category_id, subcategory_id, name, unit_price_cents, stock_qty, status, approved_at)
         SELECT $1, c.id, (SELECT id FROM subcategories WHERE category_id = c.id ORDER BY sort_order LIMIT 1), $3, $4, $5, $6, now()
           FROM categories c
          WHERE c.id = COALESCE((SELECT id FROM categories WHERE slug = $2), $7)
            AND NOT EXISTS (SELECT 1 FROM products p WHERE p.shop_id = $1 AND p.name = $3 AND p.deleted_at IS NULL)`,
        [shop.id, categorySlug ?? null, name, kes * 100, stock, stock > 0 ? 'ACTIVE' : 'OUT_OF_STOCK', shop.cat],
      );
      added += rowCount;
    }
  }
  console.log(added ? `✔ Added ${added} demo products.` : 'Demo products already present.');
}

/** Renders an SVG illustration and stores it as a public WebP image. Returns { key, width, height }. */
async function storeArt(svg, folder, width) {
  const body = await sharp(Buffer.from(svg)).resize({ width }).webp({ quality: 86 }).toBuffer();
  const meta = await sharp(body).metadata();
  const key = await storage.put({ visibility: 'public', folder, ext: 'webp', body });
  return { key, width: meta.width, height: meta.height };
}

/** Demo positions on the map: the demo rider waits in Westlands (shown once they go online). */
async function addDemoLocations() {
  const { rowCount } = await db.query(
    `INSERT INTO rider_locations (rider_id, location, recorded_at)
     SELECT r.user_id, ST_SetSRID(ST_MakePoint(36.8065, -1.2648), 4326)::geography, now()
       FROM riders r JOIN users u ON u.id = r.user_id WHERE u.email = $1
     ON CONFLICT (rider_id) DO NOTHING`,
    [RIDER_EMAIL],
  );
  if (rowCount) console.log('✔ Pinned the demo rider in Westlands.');
}

/** Pictures for the demo shops and their products (only where none is set yet). */
async function addDemoPictures() {
  const names = SHOPS.map(([name]) => name);
  const { rows: shops } = await db.query(
    `SELECT s.id, s.name, s.logo_key, s.banner_key, c.slug AS category
       FROM shops s JOIN categories c ON c.id = s.primary_category_id WHERE s.name = ANY($1)`,
    [names],
  );
  let pictures = 0;
  for (const shop of shops) {
    const look = art.CATEGORY_ART[shop.category] ?? art.CATEGORY_ART.other;
    if (!shop.logo_key) {
      const logo = await storeArt(art.logoSvg(shop.name, look.color), 'shop-logos', 256);
      await db.query('UPDATE shops SET logo_key = $2 WHERE id = $1', [shop.id, logo.key]);
      pictures += 1;
    }
    if (!shop.banner_key) {
      const banner = await storeArt(art.bannerSvg(look.banner, look.color), 'shop-banners', 1200);
      await db.query('UPDATE shops SET banner_key = $2 WHERE id = $1', [shop.id, banner.key]);
      pictures += 1;
    }
    const { rows: products } = await db.query(
      `SELECT p.id, p.name FROM products p
        WHERE p.shop_id = $1 AND p.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM product_images i WHERE i.product_id = p.id)`,
      [shop.id],
    );
    for (const product of products) {
      const { drawing, tint } = art.artForProduct(product.name);
      const image = await storeArt(art.productSvg(drawing, tint), 'product-images', 800);
      await db.query(
        'INSERT INTO product_images (product_id, storage_key, sort_order, width, height) VALUES ($1, $2, 0, $3, $4)',
        [product.id, image.key, image.width, image.height],
      );
      pictures += 1;
    }
  }
  console.log(
    pictures ? `✔ Drew ${pictures} demo pictures (products, logos, banners).` : 'Demo pictures already present.',
  );
}

/**
 * Two live demo adverts: one for everyone, one only for Westlands sub-county (to
 * show sub-county targeting). Needs an admin to own them (the dev Super Admin).
 */
async function addDemoAdverts() {
  const { rows: owner } = await db.query(
    `SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
      WHERE r.code = 'SUPER_ADMIN' AND u.deleted_at IS NULL ORDER BY u.created_at LIMIT 1`,
  );
  if (!owner.length) {
    console.log('No Super Admin yet: demo adverts skipped (run npm run seed:super-admin, then seed:demo again).');
    return;
  }
  const { rows: refs } = await db.query(
    `SELECT (SELECT id FROM categories WHERE slug = 'groceries') AS groceries,
            (SELECT id FROM shops WHERE name = 'Westlands Electronics Hub') AS hub,
            (SELECT id FROM sub_counties WHERE county_id = 47 AND name = 'Westlands') AS westlands`,
  );
  const { groceries, hub, westlands } = refs[0];
  const ads = [
    {
      title: 'Fresh to your door',
      svg: art.advertSvg({
        title: 'Fresh to your door',
        line: 'Sukuma, tomatoes and unga nearby',
        drawing: 'basket',
      }),
      action: ['CATEGORY', String(groceries)],
      targeting: 'NATIONWIDE',
    },
    {
      title: 'Westlands: chargers from KES 450',
      svg: art.advertSvg({
        title: 'Westlands deals',
        line: 'Chargers and cables, delivered fast',
        drawing: 'phone',
        color: '#1f4e8c',
        cta: 'Visit the shop',
      }),
      action: ['SHOP', hub],
      targeting: 'SUB_COUNTY',
      subCounty: westlands,
    },
  ];
  let added = 0;
  for (const ad of ads) {
    const exists = await db.query('SELECT 1 FROM advertisements WHERE title = $1', [ad.title]);
    if (exists.rows.length || !ad.action[1] || (ad.targeting === 'SUB_COUNTY' && !ad.subCounty)) continue;
    const image = await storeArt(ad.svg, 'advertisements', 1200);
    await db.withTransaction(async (c) => {
      const { rows } = await c.query(
        `INSERT INTO advertisements (title, image_key, action_type, action_value, placement, in_app_slot, targeting,
                                     starts_at, ends_at, status, activated_at, created_by)
         VALUES ($1, $2, $3, $4, 'IN_APP', 'HOME', $5, now() - interval '1 hour', now() + interval '60 days', 'ACTIVE', now(), $6)
         RETURNING id`,
        [ad.title, image.key, ad.action[0], ad.action[1], ad.targeting, owner[0].id],
      );
      if (ad.subCounty) {
        await c.query('INSERT INTO advertisement_sub_counties (advertisement_id, sub_county_id) VALUES ($1, $2)', [
          rows[0].id,
          ad.subCounty,
        ]);
      }
    });
    added += 1;
  }
  console.log(added ? `✔ Added ${added} demo adverts.` : 'Demo adverts already present.');
}

const RIDER_EMAIL = 'demo.rider@africart.test';

/** A verified demo rider (motorbike, Nairobi), created once. */
async function addDemoRider() {
  if (await users.findByEmail(db, RIDER_EMAIL)) return;
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  await db.withTransaction(async (c) => {
    const rider = await users.create(c, {
      fullName: 'Demo Rider',
      email: RIDER_EMAIL,
      phone: phone(),
      passwordHash,
      emailVerified: true,
    });
    await users.addRole(c, rider.id, 'RIDER');
    const nationalId = '29999999';
    await c.query(
      `INSERT INTO riders (user_id, account_status, vehicle_type, plate_number, driving_licence_no, vehicle_make, vehicle_color,
                           national_id_encrypted, national_id_hash, national_id_last4, county_id, approved_at)
       VALUES ($1, 'ACTIVE', 'MOTORBIKE', 'KMDA 001A', 'DEMO12345', 'Boxer', 'Blue', $2, $3, '9999', 47, now())`,
      [rider.id, encryptField(nationalId), blindIndex('national_id', nationalId)],
    );
    await c.query(`INSERT INTO wallets (owner_type, owner_id) VALUES ('RIDER', $1)`, [rider.id]);
  });
  console.log(`✔ Added demo rider: ${RIDER_EMAIL} / ${DEMO_PASSWORD}`);
}

async function main() {
  if (config.isProduction) throw new Error('seed:demo is disabled in production.');
  const { rows: dbRows } = await db.query('SELECT current_database() AS name');
  if (!/(_dev|^postgres)$/.test(dbRows[0].name)) {
    throw new Error(`Refusing to add demo data to "${dbRows[0].name}" (expected a *_dev database).`);
  }
  if (await users.findByEmail(db, CUSTOMER_EMAIL)) {
    console.log('Demo accounts already present.');
    await addDemoProducts();
    await addDemoRider();
    await addDemoPictures();
    await addDemoAdverts();
    await addDemoLocations();
    return;
  }

  const passwordHash = await hashPassword(DEMO_PASSWORD);
  await db.withTransaction(async (c) => {
    const customer = await users.create(c, {
      fullName: 'Demo Customer',
      email: CUSTOMER_EMAIL,
      phone: phone(),
      passwordHash,
      emailVerified: true,
    });
    await users.addRole(c, customer.id, 'CUSTOMER');
    await c.query('INSERT INTO customers (user_id, county_id) VALUES ($1, 47)', [customer.id]);
    const { rows } = await c.query(
      `INSERT INTO addresses (customer_id, label, location, county_id, address_line, landmark, is_default)
       VALUES ($1, 'Home', ST_SetSRID(ST_MakePoint(36.8219, -1.2864), 4326)::geography, 47,
               'Kenyatta Avenue, Nairobi CBD', 'Near the GPO', true) RETURNING id`,
      [customer.id],
    );
    await c.query('UPDATE customers SET default_address_id = $2 WHERE user_id = $1', [customer.id, rows[0].id]);

    for (const [i, [name, cat, lng, lat, county, open, rating, reviews, description]] of SHOPS.entries()) {
      const email = `demo.vendor${i + 1}@africart.test`;
      const vendor = await users.create(c, {
        fullName: `${name} Owner`,
        email,
        phone: phone(),
        passwordHash,
        emailVerified: true,
      });
      await users.addRole(c, vendor.id, 'VENDOR');
      const nationalId = String(20_000_000 + i);
      await c.query(
        `INSERT INTO vendors (user_id, account_status, national_id_encrypted, national_id_hash, national_id_last4, approved_at)
         VALUES ($1, 'ACTIVE', $2, $3, $4, now())`,
        [vendor.id, encryptField(nationalId), blindIndex('national_id', nationalId), nationalId.slice(-4)],
      );
      await c.query(
        `INSERT INTO shops (vendor_id, name, slug, description, primary_category_id, location, county_id, address_text,
                            is_open, rating_avg, rating_count, location_locked_at)
         SELECT $1, $2, $3, $4, id, ST_SetSRID(ST_MakePoint($6, $7), 4326)::geography, $8, $9, $10, $11, $12, now()
           FROM categories WHERE slug = $5`,
        [
          vendor.id,
          name,
          slugify(name),
          description,
          cat,
          lng,
          lat,
          county,
          `${name}, demo address`,
          open,
          rating,
          reviews,
        ],
      );
    }
  });
  await addDemoProducts();
  await addDemoRider();
  await addDemoPictures();
  await addDemoAdverts();
  await addDemoLocations();

  console.log('\n✔ Demo data added (development only).');
  console.log(`  Customer: ${CUSTOMER_EMAIL} / ${DEMO_PASSWORD}  (home address: Nairobi CBD)`);
  console.log(`  Vendors:  demo.vendor1@africart.test ... demo.vendor${SHOPS.length}@africart.test / ${DEMO_PASSWORD}`);
  console.log('  Two shops (Nakuru, Mombasa) are deliberately outside the 50 km radius of the demo customer.');
}

main()
  .catch((err) => {
    console.error(`\n✘ ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => db.close());
