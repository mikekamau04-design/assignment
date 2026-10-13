'use strict';

/**
 * Phase 2: the schema, reference data and database-level business rules.
 * Runs against a real PostgreSQL engine (embedded PGlite + PostGIS, or
 * TEST_DATABASE_URL) built from database/migrations and database/seeds.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const db = require('../src/config/database');
const { migrate, loadMigrations, MIGRATIONS_DIR } = require('../src/db/migrator');
const { seed } = require('../src/db/seeder');
const { uniq, PLACES, createUser, createVendorWithShop, createRider, categoryIds } = require('./helpers/fixtures');

afterAll(() => db.close());

/** Run fn with a dedicated pooled client (for multi-statement transactions). */
async function withClient(fn) {
  const client = await db.pool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

async function expectDbError(promise, pattern) {
  await expect(promise).rejects.toThrow(pattern);
}

describe('migrations', () => {
  it('has applied every migration file exactly once', async () => {
    const files = loadMigrations();
    const { rows } = await db.query('SELECT version FROM schema_migrations ORDER BY version');
    expect(rows.map((r) => r.version)).toEqual(files.map((f) => f.version));
  });

  it('is a no-op when run again', async () => {
    const applied = await withClient((c) => migrate(c));
    expect(applied).toEqual([]);
  });

  it('refuses to run when an applied migration file has been edited', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'africart-mig-'));
    for (const m of loadMigrations()) fs.writeFileSync(path.join(dir, m.file), m.sql);
    const first = loadMigrations()[0].file;
    fs.appendFileSync(path.join(dir, first), '\n-- sneaky edit\n');

    await expect(withClient((c) => migrate(c, { dir }))).rejects.toThrow(/was modified after it was applied/);
  });

  it('refuses to run older code against a newer database', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'africart-mig-'));
    fs.copyFileSync(path.join(MIGRATIONS_DIR, loadMigrations()[0].file), path.join(dir, loadMigrations()[0].file));

    await expect(withClient((c) => migrate(c, { dir }))).rejects.toThrow(/does not exist in this codebase/);
  });

  it('generates version-7 UUIDs', async () => {
    const { rows } = await db.query('SELECT uuidv7()::text AS id');
    expect(rows[0].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('has the PostGIS extension', async () => {
    const { rows } = await db.query("SELECT extversion FROM pg_extension WHERE extname = 'postgis'");
    expect(rows).toHaveLength(1);
  });
});

describe('reference data (seeds)', () => {
  it('contains all 47 counties with official codes and 290 sub-counties', async () => {
    const { rows } = await db.query(`
      SELECT (SELECT count(*) FROM counties) AS counties,
             (SELECT min(id) FROM counties) AS min_code,
             (SELECT max(id) FROM counties) AS max_code,
             (SELECT count(*) FROM sub_counties) AS sub_counties,
             (SELECT count(*) FROM counties c
               WHERE NOT EXISTS (SELECT 1 FROM sub_counties s WHERE s.county_id = c.id)) AS empty_counties`);
    expect(rows[0]).toEqual({ counties: 47, min_code: 1, max_code: 47, sub_counties: 290, empty_counties: 0 });
  });

  it('has Nairobi (47) with its 17 sub-counties', async () => {
    const { rows } = await db.query(
      `SELECT c.name, count(s.id) AS n FROM counties c JOIN sub_counties s ON s.county_id = c.id
        WHERE c.id = 47 GROUP BY c.name`,
    );
    expect(rows[0]).toEqual({ name: 'Nairobi', n: 17 });
  });

  it('gives Super Admin every permission and withholds platform settings from Admin', async () => {
    const { rows } = await db.query(`
      SELECT r.code, array_agg(p.code ORDER BY p.code) AS perms
        FROM roles r JOIN role_permissions rp ON rp.role_id = r.id JOIN permissions p ON p.id = rp.permission_id
       WHERE r.code IN ('ADMIN', 'SUPER_ADMIN') GROUP BY r.code`);
    const byRole = Object.fromEntries(rows.map((r) => [r.code, r.perms]));
    const { rows: all } = await db.query('SELECT count(*) AS n FROM permissions');

    expect(byRole.SUPER_ADMIN).toHaveLength(all[0].n);
    expect(byRole.ADMIN).toEqual(expect.arrayContaining(['vendors.approve', 'deliveries.reassign', 'audit.view']));
    for (const superOnly of ['settings.edit', 'commissions.edit', 'admins.manage', 'roles.manage', 'analytics.view']) {
      expect(byRole.ADMIN).not.toContain(superOnly);
    }
  });

  it('stores the 50 km radius and commissions as settings, not code', async () => {
    const { rows } = await db.query(
      `SELECT key, value FROM settings WHERE key IN ('shopping.max_radius_km', 'commission.vendor_default_bps')`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.key, r.value]))).toEqual({
      'shopping.max_radius_km': 50,
      'commission.vendor_default_bps': 1000,
    });
  });

  it('can be re-run safely without overwriting values changed by the Super Admin', async () => {
    await withClient(async (c) => {
      await c.query("UPDATE settings SET value = '45' WHERE key = 'shopping.max_radius_km'");
      await seed(c);
      const { rows } = await c.query(`
        SELECT (SELECT value FROM settings WHERE key = 'shopping.max_radius_km') AS radius,
               (SELECT count(*) FROM counties) AS counties, (SELECT count(*) FROM sub_counties) AS subs,
               (SELECT count(*) FROM categories) AS cats`);
      expect(rows[0]).toEqual({ radius: 45, counties: 47, subs: 290, cats: 14 });
      await c.query("UPDATE settings SET value = '50' WHERE key = 'shopping.max_radius_km'");
    });
  });
});

describe('settings history (rule 12/13: changes are versioned)', () => {
  it('records every value change with its version, author and reason', async () => {
    const admin = await createUser(db, { fullName: 'Settings Admin' });
    await withClient(async (c) => {
      await c.query('BEGIN');
      await c.query("SELECT set_config('africart.change_reason', 'Promo month', true)");
      await c.query(`UPDATE settings SET value = '1200', updated_by = $1 WHERE key = 'commission.vendor_default_bps'`, [
        admin.id,
      ]);
      await c.query('COMMIT');
    });

    const { rows } = await db.query(
      `SELECT s.version, h.old_value, h.new_value, h.changed_by, h.reason
         FROM settings s JOIN settings_history h ON h.setting_key = s.key AND h.version = s.version
        WHERE s.key = 'commission.vendor_default_bps'`,
    );
    expect(rows[0]).toMatchObject({ old_value: 1000, new_value: 1200, changed_by: admin.id, reason: 'Promo month' });
    expect(rows[0].version).toBeGreaterThan(1);

    await expectDbError(db.query('DELETE FROM settings_history'), /append-only/);
    // Put the default back: other test files share this database.
    await db.query(`UPDATE settings SET value = '1000' WHERE key = 'commission.vendor_default_bps'`);
  });

  it('rejects values of the wrong type or outside the allowed range', async () => {
    await expectDbError(
      db.query(`UPDATE settings SET value = '500' WHERE key = 'shopping.max_radius_km'`),
      /settings_value_matches_type/,
    );
    await expectDbError(
      db.query(`UPDATE settings SET value = '"fifty"' WHERE key = 'shopping.max_radius_km'`),
      /settings_value_matches_type/,
    );
  });
});

describe('users and identity', () => {
  it('accepts Kenyan mobile numbers only', async () => {
    await expect(createUser(db, { phone: '+254112345678' })).resolves.toBeDefined();
    await expectDbError(createUser(db, { phone: '+14155550100' }), /phone_ke/);
    await expectDbError(createUser(db, { phone: '0712345678' }), /phone_ke/);
  });

  it('treats emails case-insensitively for uniqueness', async () => {
    const email = `Case-${uniq()}@Example.com`;
    await createUser(db, { email });
    await expectDbError(createUser(db, { email: email.toLowerCase() }), /users_email_key/);
  });
});

describe('shops (rule 3: unique shop names)', () => {
  it('rejects a second shop with the same name in different letter case', async () => {
    const name = `Mama Mboga ${uniq()}`;
    await createVendorWithShop(db, { name });
    await expectDbError(createVendorWithShop(db, { name: name.toUpperCase() }), /shops_name_key/);
  });

  it('finds shops within the configured radius using PostGIS (rule 2)', async () => {
    const { shop: thika } = await createVendorWithShop(db, { place: PLACES.thika });
    const { shop: nakuru } = await createVendorWithShop(db, { place: PLACES.nakuru });
    const { rows: radius } = await db.query(
      `SELECT (value #>> '{}')::numeric * 1000 AS m FROM settings WHERE key = 'shopping.max_radius_km'`,
    );

    const { rows } = await db.query(
      `SELECT id, round(ST_Distance(location, ST_MakePoint($1, $2)::geography) / 1000) AS km
         FROM shops WHERE id = ANY($3) AND ST_DWithin(location, ST_MakePoint($1, $2)::geography, $4)`,
      [PLACES.nairobiCbd.lng, PLACES.nairobiCbd.lat, [thika.id, nakuru.id], radius[0].m],
    );
    expect(rows.map((r) => r.id)).toEqual([thika.id]);
    expect(rows[0].km).toBeGreaterThan(30);
    expect(rows[0].km).toBeLessThan(50);
  });
});

describe('riders (rules 9 and 10)', () => {
  it('cannot go online until verified and active', async () => {
    const { rider } = await createRider(db, { accountStatus: 'PENDING_VERIFICATION' });
    await expectDbError(
      db.query(`UPDATE riders SET availability = 'ONLINE' WHERE user_id = $1`, [rider.user_id]),
      /riders_check/,
    );
    await db.query(`UPDATE riders SET account_status = 'ACTIVE', availability = 'ONLINE' WHERE user_id = $1`, [
      rider.user_id,
    ]);
  });
});

describe('products', () => {
  it('requires the subcategory to belong to the chosen category', async () => {
    const { shop } = await createVendorWithShop(db);
    const groceries = await categoryIds(db, 'groceries');
    const electronics = await categoryIds(db, 'electronics');
    await expectDbError(
      db.query(
        `INSERT INTO products (shop_id, category_id, subcategory_id, name, unit_price_cents)
         VALUES ($1, $2, $3, 'Mismatched', 1000)`,
        [shop.id, groceries.category_id, electronics.subcategory_id],
      ),
      /foreign key/,
    );
  });

  it('never lets reserved stock exceed stock on hand', async () => {
    const { shop } = await createVendorWithShop(db);
    const cat = await categoryIds(db);
    await expectDbError(
      db.query(
        `INSERT INTO products (shop_id, category_id, subcategory_id, name, unit_price_cents, stock_qty, reserved_qty)
         VALUES ($1, $2, $3, 'Sugar 1kg', 18000, 2, 3)`,
        [shop.id, cat.category_id, cat.subcategory_id],
      ),
      /products_check/,
    );
  });
});

describe('ledger (rule 13 and Section 24: immutable, balanced money records)', () => {
  async function systemWallet(type) {
    const { rows } = await db.query('SELECT id, balance_cents FROM wallets WHERE owner_type = $1', [type]);
    return rows[0];
  }

  it('posts a balanced journal and updates wallet balances', async () => {
    const clearing = await systemWallet('PAYMENT_CLEARING');
    const revenue = await systemWallet('PLATFORM_REVENUE');

    await db.withTransaction(async (c) => {
      const journal = (await c.query('SELECT uuidv7() AS id')).rows[0].id;
      await c.query(
        `INSERT INTO transactions (journal_id, line_no, wallet_id, direction, amount_cents, type, reference)
         VALUES ($1, 1, $2, 'DEBIT', 5000, 'ADJUSTMENT', 'TEST-BAL'), ($1, 2, $3, 'CREDIT', 5000, 'ADJUSTMENT', 'TEST-BAL')`,
        [journal, clearing.id, revenue.id],
      );
    });

    expect((await systemWallet('PAYMENT_CLEARING')).balance_cents).toBe(clearing.balance_cents - 5000);
    expect((await systemWallet('PLATFORM_REVENUE')).balance_cents).toBe(revenue.balance_cents + 5000);
  });

  it('rejects an unbalanced journal at commit', async () => {
    const revenue = await systemWallet('PLATFORM_REVENUE');
    await expectDbError(
      db.withTransaction(async (c) => {
        await c.query(
          `INSERT INTO transactions (journal_id, line_no, wallet_id, direction, amount_cents, type, reference)
           VALUES (uuidv7(), 1, $1, 'CREDIT', 9999, 'ADJUSTMENT', 'TEST-UNBAL')`,
          [revenue.id],
        );
      }),
      /unbalanced/,
    );
    expect((await systemWallet('PLATFORM_REVENUE')).balance_cents).toBe(revenue.balance_cents);
  });

  it('forbids editing or deleting ledger rows', async () => {
    await expectDbError(
      db.query(`UPDATE transactions SET amount_cents = 1 WHERE reference = 'TEST-BAL'`),
      /append-only/,
    );
    await expectDbError(db.query(`DELETE FROM transactions WHERE reference = 'TEST-BAL'`), /append-only/);
  });
});

describe('audit log (Section 27 / 55.6: tamper-evident)', () => {
  it('chains rows by hash, verifies clean, and cannot be edited', async () => {
    const admin = await createUser(db, { fullName: 'John Admin' });
    for (const action of ['VENDOR_SUSPENDED', 'COMMISSION_CHANGED', 'RIDER_REASSIGNED']) {
      await db.query(
        `INSERT INTO audit_logs (actor_user_id, actor_name, actor_role, action, target_type, target_id, reason, ip)
         VALUES ($1, 'John Admin', 'ADMIN', $2, 'TEST', $3, 'Policy violation', '10.0.0.1')`,
        [admin.id, action, uniq()],
      );
    }
    const { rows } = await db.query('SELECT id, prev_hash, row_hash FROM audit_logs ORDER BY id DESC LIMIT 3');
    expect(rows[0].prev_hash).toBe(rows[1].row_hash);
    expect(rows[1].prev_hash).toBe(rows[2].row_hash);

    const { rows: broken } = await db.query('SELECT * FROM verify_audit_chain()');
    expect(broken).toEqual([]);

    await expectDbError(db.query(`UPDATE audit_logs SET reason = 'edited' WHERE id = $1`, [rows[0].id]), /append-only/);
    await expectDbError(db.query('DELETE FROM audit_logs'), /append-only/);
  });
});

describe('advertisements', () => {
  it('only accepts https links (no javascript: or data: URLs)', async () => {
    const admin = await createUser(db);
    const insert = (url) =>
      db.query(
        `INSERT INTO advertisements (title, image_key, action_type, action_value, placement, in_app_slot, starts_at, ends_at, created_by)
         VALUES ('Promo', 'ads/x.webp', 'URL', $1, 'IN_APP', 'HOME', now(), now() + interval '1 day', $2)`,
        [url, admin.id],
      );
    await expectDbError(insert('javascript:alert(1)'), /advertisements_check/);
    await expect(insert('https://example.co.ke/promo')).resolves.toBeDefined();
  });

  it('requires the end date to be after the start date', async () => {
    const admin = await createUser(db);
    await expectDbError(
      db.query(
        `INSERT INTO advertisements (title, image_key, placement, display_seconds, starts_at, ends_at, created_by)
         VALUES ('Splash', 'ads/s.webp', 'SPLASH', 5, now(), now() - interval '1 hour', $1)`,
        [admin.id],
      ),
      /advertisements_check/,
    );
  });
});
