'use strict';

/**
 * Phase 14: the data warehouse (schema dw) - ETL correctness, idempotency,
 * incremental loading and privacy - and the Data & Intelligence API on top of it.
 */

const request = require('supertest');
const db = require('../src/config/database');
const etl = require('../src/warehouse/etl');
const { createApp } = require('../src/app');
const { PLACES, uniq, createProduct } = require('./helpers/fixtures');
const { bearer, adminLogin, vendorAccount, verifiedCustomer } = require('./helpers/api');
const { payOrder } = require('./helpers/payments');
const { flow, resetRiders } = require('./helpers/flow');

const app = createApp();
afterAll(() => db.close());

const shops = {};
const { call, paidOrder, deliver, unpaidOrder } = flow(app, shops);

let grocer;
let electronics;
let superAdmin;
let admin;
let delivered;
beforeAll(async () => {
  grocer = await vendorAccount(app, { place: PLACES.westlands, name: `DW Grocer ${uniq()}` });
  electronics = await vendorAccount(app, { place: PLACES.nairobiCbd, name: `DW Electronics ${uniq()}` });
  Object.assign(shops, { grocer, electronics });
  superAdmin = await adminLogin(app, { role: 'SUPER_ADMIN', fullName: 'Amina Analyst' });
  admin = await adminLogin(app, { role: 'ADMIN', fullName: 'Plain Admin' });
  await resetRiders();
  delivered = await paidOrder();
  delivered.rider = await deliver(delivered);
  await unpaidOrder();
});

const dw = async (sql, params) => (await db.query(sql, params)).rows;

describe('the ETL', () => {
  it('copies orders, shop parts, items, deliveries and payments into the warehouse', async () => {
    const result = await etl.run({ trigger: 'MANUAL' });
    expect(result.status).toBe('SUCCEEDED');

    const [order] = await dw('SELECT * FROM dw.fact_orders WHERE order_id = $1', [delivered.order.id]);
    expect(order).toMatchObject({ status: 'DELIVERED', is_paid: true, shop_count: 2, item_count: 3 });
    expect(Number(order.total_cents)).toBe(delivered.order.totals.totalCents);
    expect(order.minutes_to_deliver).toEqual(expect.any(Number));

    const parts = await dw('SELECT * FROM dw.fact_order_parts WHERE order_id = $1', [delivered.order.id]);
    expect(parts.map((p) => p.status)).toEqual(['PICKED_UP', 'PICKED_UP']);
    const items = await dw('SELECT sum(quantity)::int AS q FROM dw.fact_order_items WHERE order_id = $1', [
      delivered.order.id,
    ]);
    expect(items[0].q).toBe(3);
    const [delivery] = await dw('SELECT * FROM dw.fact_deliveries WHERE order_id = $1', [delivered.order.id]);
    expect(delivery).toMatchObject({ status: 'DELIVERED', rider_id: delivered.rider.userId, stops: 2 });
    const [payment] = await dw('SELECT * FROM dw.fact_payments WHERE order_id = $1', [delivered.order.id]);
    expect(payment.status).toBe('SUCCESSFUL');
    const ledger = await dw(`SELECT 1 FROM dw.fact_ledger_daily WHERE entry_type = 'VENDOR_EARNING'`);
    expect(ledger.length).toBeGreaterThan(0);
  });

  it('keeps customers pseudonymous and copies no personal details', async () => {
    const [order] = await dw('SELECT customer_key FROM dw.fact_orders WHERE order_id = $1', [delivered.order.id]);
    expect(order.customer_key).toMatch(/^[0-9a-f]{32}$/);
    expect(order.customer_key).not.toContain(delivered.customer.user.id.replace(/-/g, '').slice(0, 8));
    expect(order.customer_key).toBe(etl.customerKey(delivered.customer.user.id)); // stable
    const [cust] = await dw('SELECT * FROM dw.dim_customer WHERE customer_key = $1', [order.customer_key]);
    expect(Object.keys(cust).sort()).toEqual([
      'cohort_month',
      'county_id',
      'customer_key',
      'registered_date_key',
      'sub_county_id',
    ]);

    // No column anywhere in the warehouse can hold contact details or exact positions.
    const cols = await dw(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'dw'
         AND column_name ~ '(email|phone|full_name|address|national_id|password|location|latitude|longitude|customer_id)'`,
    );
    expect(cols).toEqual([]);
    const [rider] = await dw('SELECT display_name FROM dw.dim_rider WHERE rider_id = $1', [delivered.rider.userId]);
    expect(rider.display_name).toBe('Kamau N.');
  });

  it('is idempotent and incremental', async () => {
    const before = await dw('SELECT count(*)::int AS n FROM dw.fact_orders');
    const again = await etl.run({ trigger: 'MANUAL' });
    expect(again.status).toBe('SUCCEEDED');
    expect((await dw('SELECT count(*)::int AS n FROM dw.fact_orders'))[0].n).toBe(before[0].n);
    // Only the overlap window is re-read, not the whole history... and a new order arrives on the next load.
    const fresh = await unpaidOrder();
    const third = await etl.run({ trigger: 'MANUAL' });
    expect(third.rows.fact_orders).toBeGreaterThanOrEqual(1);
    const [row] = await dw('SELECT status, is_paid FROM dw.fact_orders WHERE order_id = $1', [fresh.order.id]);
    expect(row).toMatchObject({ status: 'PENDING_PAYMENT', is_paid: false });
  });

  it('records each run, and concurrent runs never double-count', async () => {
    const runs = await dw(`SELECT status, rows_loaded FROM dw.etl_runs ORDER BY id DESC LIMIT 1`);
    expect(runs[0].status).toBe('SUCCEEDED');
    const before = (await dw('SELECT count(*)::int AS n, sum(total_cents)::bigint AS t FROM dw.fact_orders'))[0];
    // On a real server the second load is SKIPPED by the advisory lock; on the single-connection
    // test database it waits its turn. Either way nothing may be counted twice.
    const [a, b] = await Promise.all([etl.run({ trigger: 'MANUAL' }), etl.run({ trigger: 'MANUAL' })]);
    for (const r of [a, b]) expect(['SUCCEEDED', 'SKIPPED']).toContain(r.status);
    expect((await dw('SELECT count(*)::int AS n, sum(total_cents)::bigint AS t FROM dw.fact_orders'))[0]).toEqual(
      before,
    );
  });
});

// -----------------------------------------------------------------------------
describe('Data & Intelligence API', () => {
  let chapati;
  let charger;
  beforeAll(async () => {
    // Two products bought together in two separate paid orders: a basket pattern.
    chapati = await createProduct(db, grocer.shop.id, { name: `Chapati pack ${uniq()}` });
    charger = await createProduct(db, electronics.shop.id, {
      name: `Phone charger ${uniq()}`,
      categorySlug: 'electronics',
    });
    for (let i = 0; i < 2; i += 1) {
      const c = await verifiedCustomer(app);
      for (const p of [chapati, charger]) await call(c.token, 'post', '/cart/items', { productId: p.id, quantity: 1 });
      const res = await call(
        c.token,
        'post',
        '/orders/checkout',
        { addressId: c.addressId },
        { 'Idempotency-Key': `k-${uniq()}-${uniq()}` },
      );
      await payOrder(app, c.token, res.body.data.id);
    }
    await etl.run({ trigger: 'MANUAL' });
  });

  const get = (path, token = superAdmin.token) => request(app).get(`/api/v1/super-admin${path}`).set(bearer(token));

  it('labels every dataset of every section as aggregated, calculated or an estimate', async () => {
    for (const section of [
      'overview',
      'customers',
      'vendors',
      'riders',
      'orders',
      'products',
      'categories',
      'revenue',
      'delivery',
      'geography',
      'advertisements',
      'mining',
    ]) {
      const res = await get(`/analytics/${section}`);
      expect(res.status).toBe(200);
      expect(res.body.data.source).toMatchObject({ system: 'warehouse', lastLoadAt: expect.any(String) });
      for (const d of Object.values(res.body.data.datasets)) {
        expect(['AGGREGATED', 'CALCULATED', 'ESTIMATE']).toContain(d.class);
      }
    }
  });

  it('matches the application database for the headline numbers', async () => {
    const today = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
    const res = await get(`/analytics/overview?from=${today}&to=${today}`);
    const k = res.body.data.datasets.overview ?? res.body.data.datasets.kpis.data;
    const { rows } = await db.query(
      `SELECT count(*)::int AS n, coalesce(sum(total_cents), 0)::bigint AS cents FROM orders
        WHERE payment_status IN ('SUCCESSFUL', 'REFUNDED', 'PARTIALLY_REFUNDED')
          AND (placed_at AT TIME ZONE 'Africa/Nairobi')::date = $1::date`,
      [today],
    );
    expect(k.paidOrders).toBe(rows[0].n);
    expect(k.grossSalesCents).toBe(rows[0].cents);
    expect(res.body.data.datasets.forecast).toMatchObject({
      class: 'ESTIMATE',
      method: expect.stringContaining('not a fact'),
    });
  });

  it('applies filters (county, shop, status)', async () => {
    const nakuru = await get(`/analytics/overview?countyId=${PLACES.nakuru.countyId}`);
    expect(nakuru.body.data.datasets.kpis.data.paidOrders).toBe(0);
    const shop = await get(`/analytics/vendors?shopId=${grocer.shop.id}`);
    expect(shop.body.data.datasets.topShops.data.map((s) => s.name)).toEqual([grocer.shop.name]);
    const delivered = await get('/analytics/orders?status=DELIVERED');
    expect(delivered.body.data.datasets.byStatus.data.map((s) => s.status)).toEqual(['DELIVERED']);
    expect((await get('/analytics/orders?from=2026-10-10&to=2026-10-01')).status).toBe(422);
  });

  it('finds products bought together (association rules), without saying anything about people', async () => {
    const res = await get('/analytics/mining');
    const pair = res.body.data.datasets.productPairs.data.find(
      (p) => [p.item_a, p.item_b].sort().join('|') === [chapati.name, charger.name].sort().join('|'),
    );
    expect(pair).toMatchObject({ orders_together: 2, confidence_a_to_b_percent: 100 });
    expect(pair.lift).toBeGreaterThan(1);
    expect(res.body.data.datasets.productPairs.note).toContain('not why');
  });

  it('never returns customer keys, and hides small groups of customers', async () => {
    const res = await get(`/analytics/customers?countyId=47`);
    const body = JSON.stringify(res.body);
    const keys = (await db.query('SELECT customer_key FROM dw.dim_customer LIMIT 50')).rows.map((r) => r.customer_key);
    for (const k of keys) expect(body).not.toContain(k);
    for (const r of res.body.data.datasets.bySubCounty.data) {
      expect(r.customers === null ? r.suppressed === 'customers' : r.customers === 0 || r.customers >= 5).toBe(true);
    }
  });

  it('is for the Super Admin: admins without analytics.view are refused', async () => {
    expect((await get('/analytics/overview', admin.token)).status).toBe(403);
    expect((await get('/warehouse', admin.token)).status).toBe(403);
  });

  it('exports a dataset as CSV with its data class, and audits the export', async () => {
    const res = await get('/analytics/categories/export?dataset=categories');
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.text.split(String.fromCharCode(13, 10))[0]).toContain('data_class');
    expect(res.text).toContain('CALCULATED');
    const { rows } = await db.query(
      `SELECT target_id FROM audit_logs WHERE action = 'ANALYTICS_EXPORTED' ORDER BY id DESC LIMIT 1`,
    );
    expect(rows[0].target_id).toBe('categories.categories');
  });

  it('shows the warehouse status and loads on demand (audited)', async () => {
    const status = (await get('/warehouse')).body.data;
    expect(status.runs[0]).toMatchObject({ status: 'SUCCEEDED' });
    expect(status.tables.find((t) => t.table_name === 'fact_ledger_daily').data_class).toBe('AGGREGATED');
    const run = await request(app).post('/api/v1/super-admin/warehouse/run').set(bearer(superAdmin.token)).send({});
    expect(run.status).toBe(200);
    expect(run.body.data.status).toBe('SUCCEEDED');
    const { rows } = await db.query(
      `SELECT 1 FROM audit_logs WHERE action = 'WAREHOUSE_LOAD_STARTED' AND actor_user_id = $1`,
      [superAdmin.id],
    );
    expect(rows.length).toBeGreaterThan(0);
  });
});
