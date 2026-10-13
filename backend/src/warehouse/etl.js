'use strict';

/**
 * ETL: copies data from the application database into the warehouse (Section 54.1).
 *
 *   Extract    read only what changed since the last load (per-source watermark)
 *   Transform  pseudonymise customers, convert times to Nairobi days and hours,
 *              compute durations; drop every personal field
 *   Load       idempotent upserts, so a run can be repeated safely
 *
 * Orders are reloaded whole: if anything about an order changed (its shops,
 * payment, delivery or refunds), the order and all its rows are re-copied.
 * Daily aggregates are rebuilt for every day that received new data.
 *
 * Runs on a schedule (WAREHOUSE_ETL_INTERVAL_MINUTES) and on demand from the
 * Super Admin dashboard. An advisory lock means only one load runs at a time.
 */

const config = require('../config');
const appDb = require('../config/database');
const warehouse = require('./db');
const logger = require('../utils/logger');
const { hmacSha256 } = require('../utils/crypto');

const LOCK = 'africart.dw_etl';
// Transactions still in flight when a load starts may commit with earlier timestamps;
// re-reading a small window each time means they are never missed.
const OVERLAP_MINUTES = 5;
const ORDER_BATCH = 500;
const UPSERT_CHUNK = 1000;

const dk = (col) => `to_char((${col} AT TIME ZONE 'Africa/Nairobi')::date, 'YYYYMMDD')::int`;
const minutesBetween = (a, b) =>
  `CASE WHEN ${a} IS NOT NULL AND ${b} IS NOT NULL THEN round(extract(epoch FROM ${b} - ${a}) / 60)::int END`;

// ---- Pseudonymisation ---------------------------------------------------------------------
const pseudonymKey = hmacSha256('africart-warehouse-customer-pseudonym-v1', config.encryptionKey);
/** Stable, non-reversible customer key: the same customer always maps to the same key. */
const customerKey = (customerId) => hmacSha256(String(customerId), pseudonymKey).slice(0, 32);

function shortName(fullName) {
  const parts = String(fullName || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return 'Rider';
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
}

// ---- Loading helpers ----------------------------------------------------------------------
const columnCache = new Map();
async function columnsOf(client, table) {
  if (!columnCache.has(table)) {
    const { rows } = await client.query(
      `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type
         FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`,
      [`dw.${table}`],
    );
    columnCache.set(table, rows);
  }
  return columnCache.get(table);
}

/** Bulk upsert of plain objects (keys = column names) into dw.<table>. */
async function upsert(client, table, rows, key) {
  if (!rows.length) return 0;
  const cols = (await columnsOf(client, table)).filter((c) => c.name in rows[0]);
  const names = cols.map((c) => c.name);
  const definition = cols.map((c) => `${c.name} ${c.type}`).join(', ');
  const updates = names.filter((n) => !key.includes(n)).map((n) => `${n} = EXCLUDED.${n}`);
  for (let i = 0; i < rows.length; i += UPSERT_CHUNK) {
    const chunk = rows.slice(i, i + UPSERT_CHUNK).map((r) => Object.fromEntries(names.map((n) => [n, r[n] ?? null])));
    await client.query(
      `INSERT INTO dw.${table} (${names.join(', ')})
       SELECT ${names.join(', ')} FROM jsonb_to_recordset($1::jsonb) AS x(${definition})
       ON CONFLICT (${key.join(', ')}) DO ${updates.length ? `UPDATE SET ${updates.join(', ')}` : 'NOTHING'}`,
      [JSON.stringify(chunk)],
    );
  }
  return rows.length;
}

/** Replaces the given days of a daily aggregate table. */
async function replaceDays(client, table, days, rows, key) {
  if (!days.length) return 0;
  await client.query(`DELETE FROM dw.${table} WHERE date_key = ANY($1::int[])`, [days]);
  return upsert(client, table, rows, key);
}

// ---- Extract + transform per source --------------------------------------------------------
const PAID = `(o.payment_status IN ('SUCCESSFUL', 'REFUNDED', 'PARTIALLY_REFUNDED')
  OR EXISTS (SELECT 1 FROM payments px WHERE px.order_id = o.id AND px.status IN ('SUCCESSFUL', 'REFUNDED', 'PARTIALLY_REFUNDED')))`;

async function loadDimensions(src, dst, since) {
  const n = {};
  const all = async (sql, params = []) => (await src.query(sql, params)).rows;

  n.dim_county = await upsert(
    dst,
    'dim_county',
    await all(
      `SELECT id AS county_id, name, is_active, ST_Y(hq_location::geometry) AS hq_lat, ST_X(hq_location::geometry) AS hq_lng FROM counties`,
    ),
    ['county_id'],
  );
  n.dim_sub_county = await upsert(
    dst,
    'dim_sub_county',
    await all('SELECT id AS sub_county_id, county_id, name FROM sub_counties'),
    ['sub_county_id'],
  );
  n.dim_category = await upsert(
    dst,
    'dim_category',
    await all('SELECT id AS category_id, name::text AS name, is_active FROM categories'),
    ['category_id'],
  );
  n.dim_shop = await upsert(
    dst,
    'dim_shop',
    await all(
      `SELECT s.id AS shop_id, s.name::text AS name, s.county_id, s.sub_county_id, s.primary_category_id AS category_id,
              v.account_status::text AS vendor_status, s.is_open, s.rating_avg, s.rating_count,
              ${dk('v.created_at')} AS registered_date_key,
              CASE WHEN v.approved_at IS NOT NULL THEN ${dk('v.approved_at')} END AS approved_date_key
         FROM shops s JOIN vendors v ON v.user_id = s.vendor_id
        WHERE s.updated_at > $1 OR v.updated_at > $1`,
      [since],
    ),
    ['shop_id'],
  );
  const riders = await all(
    `SELECT r.user_id AS rider_id, u.full_name, r.vehicle_type::text AS vehicle_type, r.county_id,
            r.account_status::text AS status, r.rating_avg, r.rating_count, ${dk('r.created_at')} AS registered_date_key
       FROM riders r JOIN users u ON u.id = r.user_id WHERE r.updated_at > $1 OR u.updated_at > $1`,
    [since],
  );
  n.dim_rider = await upsert(
    dst,
    'dim_rider',
    riders.map(({ full_name: fullName, ...r }) => ({ ...r, display_name: shortName(fullName) })),
    ['rider_id'],
  );
  n.dim_product = await upsert(
    dst,
    'dim_product',
    await all(
      `SELECT id AS product_id, name, shop_id, category_id, subcategory_id, status::text AS status,
              unit_price_cents AS price_cents, stock_qty, ${dk('created_at')} AS created_date_key
         FROM products WHERE updated_at > $1`,
      [since],
    ),
    ['product_id'],
  );
  const customers = await all(
    `SELECT c.user_id, c.county_id, c.sub_county_id, ${dk('u.created_at')} AS registered_date_key,
            date_trunc('month', u.created_at AT TIME ZONE 'Africa/Nairobi')::date AS cohort_month
       FROM customers c JOIN users u ON u.id = c.user_id WHERE c.updated_at > $1 OR u.created_at > $1`,
    [since],
  );
  n.dim_customer = await upsert(
    dst,
    'dim_customer',
    customers.map(({ user_id: id, ...c }) => ({ ...c, customer_key: customerKey(id) })),
    ['customer_key'],
  );
  n.dim_ad = await upsert(
    dst,
    'dim_ad',
    await all(
      `SELECT id AS ad_id, title, placement::text AS placement, in_app_slot::text AS slot, targeting::text AS targeting,
              status::text AS status FROM advertisements`,
    ),
    ['ad_id'],
  );
  return n;
}

async function changedOrderIds(src, since) {
  const { rows } = await src.query(
    `SELECT id FROM orders WHERE updated_at > $1
     UNION SELECT order_id FROM order_vendors WHERE updated_at > $1
     UNION SELECT order_id FROM payments WHERE updated_at > $1
     UNION SELECT order_id FROM deliveries WHERE updated_at > $1
     UNION SELECT p.order_id FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE r.updated_at > $1`,
    [since],
  );
  return rows.map((r) => r.id);
}

async function loadOrders(src, dst, ids) {
  const n = { fact_orders: 0, fact_order_parts: 0, fact_order_items: 0, fact_deliveries: 0, fact_payments: 0 };
  for (let i = 0; i < ids.length; i += ORDER_BATCH) {
    const batch = ids.slice(i, i + ORDER_BATCH);
    const q = async (sql) => (await src.query(sql, [batch])).rows;
    const pseudo = (rows) => rows.map(({ customer_id: id, ...r }) => ({ ...r, customer_key: customerKey(id) }));

    n.fact_orders += await upsert(
      dst,
      'fact_orders',
      pseudo(
        await q(`
          SELECT o.id AS order_id, ${dk('o.placed_at')} AS date_key,
                 extract(hour FROM o.placed_at AT TIME ZONE 'Africa/Nairobi')::smallint AS hour_of_day,
                 o.delivery_county_id AS county_id, o.delivery_sub_county_id AS sub_county_id, o.customer_id,
                 o.status::text AS status, o.payment_status::text AS payment_status, ${PAID} AS is_paid,
                 (SELECT count(*) FROM order_vendors WHERE order_id = o.id)::smallint AS shop_count,
                 (SELECT coalesce(sum(oi.quantity), 0) FROM order_items oi JOIN order_vendors ov ON ov.id = oi.order_vendor_id
                   WHERE ov.order_id = o.id)::int AS item_count,
                 o.items_subtotal_cents, o.delivery_fee_cents, o.service_fee_cents, o.total_cents,
                 coalesce((SELECT sum(r.amount_cents) FROM refunds r JOIN payments p ON p.id = r.payment_id
                            WHERE p.order_id = o.id AND r.status = 'COMPLETED'), 0)::bigint AS refunded_cents,
                 o.placed_at, o.delivered_at, ${minutesBetween('o.placed_at', 'o.delivered_at')} AS minutes_to_deliver
            FROM orders o WHERE o.id = ANY($1::uuid[])`),
      ),
      ['order_id'],
    );
    n.fact_order_parts += await upsert(
      dst,
      'fact_order_parts',
      pseudo(
        await q(`
          SELECT ov.id AS order_vendor_id, ov.order_id, ${dk('o.placed_at')} AS date_key, o.delivery_county_id AS county_id,
                 ov.shop_id, o.customer_id, ov.status::text AS status, ${PAID} AS is_paid,
                 ov.subtotal_cents, ov.commission_bps, ov.commission_cents, ov.vendor_payout_cents,
                 ${minutesBetween('(SELECT min(confirmed_at) FROM payments WHERE order_id = o.id)', 'ov.accepted_at')} AS minutes_to_accept,
                 ${minutesBetween('ov.accepted_at', 'ov.ready_at')} AS minutes_to_ready
            FROM order_vendors ov JOIN orders o ON o.id = ov.order_id WHERE ov.order_id = ANY($1::uuid[])`),
      ),
      ['order_vendor_id'],
    );
    n.fact_order_items += await upsert(
      dst,
      'fact_order_items',
      await q(`
        SELECT oi.id AS order_item_id, ov.order_id, oi.order_vendor_id, ${dk('o.placed_at')} AS date_key,
               o.delivery_county_id AS county_id, ov.shop_id, oi.product_id, p.category_id,
               oi.quantity, oi.line_total_cents AS revenue_cents, ov.status::text AS part_status, ${PAID} AS is_paid
          FROM order_items oi JOIN order_vendors ov ON ov.id = oi.order_vendor_id
          JOIN orders o ON o.id = ov.order_id JOIN products p ON p.id = oi.product_id
         WHERE ov.order_id = ANY($1::uuid[])`),
      ['order_item_id'],
    );
    n.fact_deliveries += await upsert(
      dst,
      'fact_deliveries',
      await q(`
        SELECT d.id AS delivery_id, d.order_id, ${dk('d.created_at')} AS date_key,
               extract(hour FROM d.created_at AT TIME ZONE 'Africa/Nairobi')::smallint AS hour_of_day,
               o.delivery_county_id AS county_id, d.current_rider_id AS rider_id, d.status::text AS status,
               (SELECT count(*) FROM delivery_stops st WHERE st.delivery_id = d.id AND st.type = 'PICKUP' AND st.status <> 'SKIPPED')::smallint AS stops,
               d.route_distance_m AS distance_m, d.delivery_fee_cents AS fee_cents, d.rider_earning_cents,
               ${minutesBetween('d.created_at', 'd.assigned_at')} AS minutes_to_assign,
               ${minutesBetween(
                 'd.assigned_at',
                 `(SELECT min(h.created_at) FROM order_status_history h
                   WHERE h.order_id = d.order_id AND h.scope = 'DELIVERY' AND h.to_status = 'ALL_COLLECTED')`,
               )} AS minutes_to_collect,
               ${minutesBetween('d.assigned_at', 'd.delivered_at')} AS minutes_to_deliver,
               d.created_at
          FROM deliveries d JOIN orders o ON o.id = d.order_id WHERE d.order_id = ANY($1::uuid[])`),
      ['delivery_id'],
    );
    n.fact_payments += await upsert(
      dst,
      'fact_payments',
      await q(`
        SELECT id AS payment_id, order_id, ${dk('created_at')} AS date_key, status::text AS status,
               provider_result_code AS result_code, amount_cents, created_at, confirmed_at
          FROM payments WHERE order_id = ANY($1::uuid[])`),
      ['payment_id'],
    );
  }
  return n;
}

/** Days (date_keys) that received rows in `table.column` since the watermark. */
async function touchedDays(src, table, column, since) {
  const { rows } = await src.query(`SELECT DISTINCT ${dk(column)} AS d FROM ${table} WHERE ${column} > $1`, [since]);
  return rows.map((r) => r.d);
}

const dayFilter = (column) => `${dk(column)} = ANY($1::int[])`;

async function loadDailyAggregates(src, dst, since) {
  const n = {};
  const get = async (sql, params) => (await src.query(sql, params)).rows;

  let days = await touchedDays(src, 'transactions', 'created_at', since);
  n.fact_ledger_daily = await replaceDays(
    dst,
    'fact_ledger_daily',
    days,
    await get(
      `SELECT ${dk('t.created_at')} AS date_key, t.type::text AS entry_type, w.owner_type::text AS wallet_type,
              t.direction::text AS direction, sum(t.amount_cents)::bigint AS amount_cents, count(*)::int AS entries
         FROM transactions t JOIN wallets w ON w.id = t.wallet_id WHERE ${dayFilter('t.created_at')}
        GROUP BY 1, 2, 3, 4`,
      [days],
    ),
    ['date_key', 'entry_type', 'wallet_type', 'direction'],
  );

  days = await touchedDays(src, 'advertisement_events', 'created_at', since);
  n.fact_ad_events_daily = await replaceDays(
    dst,
    'fact_ad_events_daily',
    days,
    await get(
      `SELECT ${dk('created_at')} AS date_key, advertisement_id AS ad_id, coalesce(county_id, 0) AS county_id,
              event::text AS event, count(*)::int AS events
         FROM advertisement_events WHERE ${dayFilter('created_at')} GROUP BY 1, 2, 3, 4`,
      [days],
    ),
    ['date_key', 'ad_id', 'county_id', 'event'],
  );

  days = await touchedDays(src, 'product_views', 'created_at', since);
  n.fact_product_views_daily = await replaceDays(
    dst,
    'fact_product_views_daily',
    days,
    await get(
      `SELECT ${dk('created_at')} AS date_key, product_id, coalesce(county_id, 0) AS county_id, count(*)::int AS views
         FROM product_views WHERE ${dayFilter('created_at')} GROUP BY 1, 2, 3`,
      [days],
    ),
    ['date_key', 'product_id', 'county_id'],
  );

  days = await touchedDays(src, 'users', 'created_at', since);
  n.fact_registrations_daily = await replaceDays(
    dst,
    'fact_registrations_daily',
    days,
    await get(
      `SELECT ${dk('u.created_at')} AS date_key, r.code AS role,
              coalesce(CASE r.code WHEN 'CUSTOMER' THEN c.county_id WHEN 'VENDOR' THEN s.county_id WHEN 'RIDER' THEN rd.county_id END, 0) AS county_id,
              count(*)::int AS registrations
         FROM users u
         JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id AND r.code IN ('CUSTOMER', 'VENDOR', 'RIDER')
         LEFT JOIN customers c ON c.user_id = u.id
         LEFT JOIN LATERAL (SELECT county_id FROM shops x WHERE x.vendor_id = u.id ORDER BY x.created_at LIMIT 1) s ON true
         LEFT JOIN riders rd ON rd.user_id = u.id
        WHERE ${dayFilter('u.created_at')}
        GROUP BY 1, 2, 3`,
      [days],
    ),
    ['date_key', 'role', 'county_id'],
  );

  // Stock is a snapshot: today's row is refreshed on every load; past days stay as captured.
  const { rows: today } = await src.query(`SELECT ${dk('now()')} AS d`);
  n.fact_stock_daily = await replaceDays(
    dst,
    'fact_stock_daily',
    [today[0].d],
    await get(
      `SELECT $1::int AS date_key, category_id, count(*)::int AS products,
              count(*) FILTER (WHERE status = 'ACTIVE')::int AS active_products,
              count(*) FILTER (WHERE status = 'OUT_OF_STOCK' OR (status = 'ACTIVE' AND stock_qty - reserved_qty <= 0))::int AS out_of_stock,
              coalesce(sum(stock_qty), 0)::bigint AS stock_units
         FROM products WHERE deleted_at IS NULL GROUP BY category_id`,
      [today[0].d],
    ),
    ['date_key', 'category_id'],
  );

  n.fact_ratings = await upsert(
    dst,
    'fact_ratings',
    await get(
      `SELECT id AS rating_id, ${dk('created_at')} AS date_key, shop_id, rider_id, stars FROM ratings WHERE created_at > $1`,
      [since],
    ),
    ['rating_id'],
  );
  return n;
}

async function ensureCalendar(dst) {
  await dst.query(`
    INSERT INTO dw.dim_date (date_key, date, year, quarter, month, month_start, iso_week, week_start, day_of_month, day_of_week, is_weekend)
    SELECT to_char(d, 'YYYYMMDD')::int, d, extract(year FROM d), extract(quarter FROM d), extract(month FROM d),
           date_trunc('month', d)::date, extract(week FROM d), date_trunc('week', d)::date, extract(day FROM d),
           extract(isodow FROM d), extract(isodow FROM d) IN (6, 7)
      FROM generate_series(DATE '2025-01-01', (now() AT TIME ZONE 'Africa/Nairobi')::date + 400, interval '1 day') AS g(d)
    ON CONFLICT (date_key) DO NOTHING`);
}

// ---- The run -------------------------------------------------------------------------------
/**
 * @param {{trigger?: 'SCHEDULED'|'MANUAL'|'FULL_RELOAD', triggeredBy?: string}} opts
 * @returns {Promise<{runId?: number, status: string, rows?: object, skipped?: string}>}
 */
async function run({ trigger = 'SCHEDULED', triggeredBy = null } = {}) {
  // One warehouse connection for the whole run. When the warehouse shares the
  // application database, the same connection also reads the source (a pool of
  // one must never wait on itself).
  const dst = await warehouse.pool.connect();
  const src = warehouse.separate ? appDb : dst;
  let runId = null;
  let inTransaction = false;
  try {
    const { rows: lock } = await dst.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [LOCK]);
    if (!lock[0].ok) return { status: 'SKIPPED', skipped: 'Another load is already running.' };
    try {
      const { rows: started } = await dst.query(
        'INSERT INTO dw.etl_runs (trigger, triggered_by) VALUES ($1, $2) RETURNING id',
        [trigger, triggeredBy],
      );
      runId = Number(started[0].id);
      const { rows: clock } = await src.query('SELECT now() AS now');
      const startedAt = clock[0].now;

      const { rows: wm } = await dst.query(`SELECT loaded_to FROM dw.etl_watermarks WHERE source = 'all'`);
      const since = trigger === 'FULL_RELOAD' || !wm.length ? new Date(0) : wm[0].loaded_to;

      // The load is one transaction: analytics never see half of it, and a failure leaves the
      // warehouse exactly as it was (the run record above stays, marked FAILED).
      await dst.query('BEGIN');
      inTransaction = true;
      await ensureCalendar(dst);
      const rows = {
        ...(await loadDimensions(src, dst, since)),
        ...(await loadOrders(src, dst, await changedOrderIds(src, since))),
        ...(await loadDailyAggregates(src, dst, since)),
      };

      const loadedTo = new Date(new Date(startedAt).getTime() - OVERLAP_MINUTES * 60_000);
      await dst.query(
        `INSERT INTO dw.etl_watermarks (source, loaded_to) VALUES ('all', $1)
         ON CONFLICT (source) DO UPDATE SET loaded_to = EXCLUDED.loaded_to, updated_at = now()`,
        [loadedTo],
      );
      await dst.query('COMMIT');
      inTransaction = false;
      // Fresh statistics: better query plans, and accurate row counts on the status page.
      const { rows: tables } = await dst.query(`SELECT table_name FROM dw.table_catalog`);
      for (const t of tables) await dst.query(`ANALYZE dw.${t.table_name}`);
      await dst.query(
        `UPDATE dw.etl_runs SET status = 'SUCCEEDED', finished_at = now(), rows_loaded = $2 WHERE id = $1`,
        [runId, rows],
      );
      logger.info({ runId, trigger, rows }, 'Warehouse load finished');
      return { runId, status: 'SUCCEEDED', rows };
    } finally {
      // Roll back first: the lock cannot be released from inside a failed transaction.
      if (inTransaction) await dst.query('ROLLBACK').catch(() => {});
      await dst.query('SELECT pg_advisory_unlock(hashtext($1))', [LOCK]).catch(() => {});
    }
  } catch (err) {
    logger.error({ err, runId }, 'Warehouse load failed');
    if (runId) {
      await dst
        .query(`UPDATE dw.etl_runs SET status = 'FAILED', finished_at = now(), error = $2 WHERE id = $1`, [
          runId,
          String(err.message).slice(0, 2000),
        ])
        .catch(() => {});
    }
    return { runId, status: 'FAILED', error: err.message };
  } finally {
    dst.release();
  }
}

module.exports = { run, customerKey, shortName };
