-- =============================================================================
-- Warehouse 0001  Star schema for Data & Intelligence (Section 54)
-- =============================================================================
-- Lives in schema `dw`, in the database named by WAREHOUSE_DATABASE_URL (a
-- separate PostgreSQL database in production) or, when that is not set, in the
-- application database. Loaded only by the ETL (src/warehouse/etl.js); the
-- application never writes here, and analytics never read the application tables.
--
-- Privacy: no names of customers, no phones, emails, ID numbers or coordinates.
-- A customer is a pseudonymous key (keyed hash) with only county and join month.

CREATE TABLE dw.table_catalog (
  table_name  text PRIMARY KEY,
  data_class  text NOT NULL CHECK (data_class IN ('RAW', 'AGGREGATED', 'CALCULATED', 'ESTIMATE')),
  grain       text NOT NULL,
  description text NOT NULL
);

-- ---- ETL bookkeeping -----------------------------------------------------------------
CREATE TABLE dw.etl_runs (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trigger      text NOT NULL CHECK (trigger IN ('SCHEDULED', 'MANUAL', 'FULL_RELOAD')),
  triggered_by uuid,                                  -- an admin's user id (no FK: may be another database)
  status       text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'SUCCEEDED', 'FAILED')),
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  rows_loaded  jsonb NOT NULL DEFAULT '{}'::jsonb,
  error        text
);
CREATE INDEX etl_runs_started_idx ON dw.etl_runs (started_at DESC);

CREATE TABLE dw.etl_watermarks (
  source     text PRIMARY KEY,
  loaded_to  timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---- Dimensions -----------------------------------------------------------------------
CREATE TABLE dw.dim_date (
  date_key     integer PRIMARY KEY,           -- 20261002
  date         date NOT NULL UNIQUE,
  year         smallint NOT NULL,
  quarter      smallint NOT NULL,
  month        smallint NOT NULL,
  month_start  date NOT NULL,
  iso_week     smallint NOT NULL,
  week_start   date NOT NULL,
  day_of_month smallint NOT NULL,
  day_of_week  smallint NOT NULL,             -- 1 = Monday ... 7 = Sunday
  is_weekend   boolean NOT NULL
);

CREATE TABLE dw.dim_county (
  county_id smallint PRIMARY KEY,
  name      text NOT NULL,
  is_active boolean NOT NULL,
  hq_lat    double precision NOT NULL,        -- county headquarters (public), for the map
  hq_lng    double precision NOT NULL
);

CREATE TABLE dw.dim_sub_county (
  sub_county_id integer PRIMARY KEY,
  county_id     smallint NOT NULL,
  name          text NOT NULL
);

CREATE TABLE dw.dim_category (
  category_id integer PRIMARY KEY,
  name        text NOT NULL,
  is_active   boolean NOT NULL
);

CREATE TABLE dw.dim_shop (
  shop_id             uuid PRIMARY KEY,
  name                text NOT NULL,          -- a business name, not personal data
  county_id           smallint,
  sub_county_id       integer,
  category_id         integer,
  vendor_status       text NOT NULL,
  is_open             boolean NOT NULL,
  rating_avg          numeric(3, 2) NOT NULL,
  rating_count        integer NOT NULL,
  registered_date_key integer NOT NULL,
  approved_date_key   integer
);

CREATE TABLE dw.dim_rider (
  rider_id            uuid PRIMARY KEY,
  display_name        text NOT NULL,          -- first name + last initial only
  vehicle_type        text NOT NULL,
  county_id           smallint,
  status              text NOT NULL,
  rating_avg          numeric(3, 2) NOT NULL,
  rating_count        integer NOT NULL,
  registered_date_key integer NOT NULL
);

CREATE TABLE dw.dim_product (
  product_id       uuid PRIMARY KEY,
  name             text NOT NULL,
  shop_id          uuid NOT NULL,
  category_id      integer NOT NULL,
  subcategory_id   integer,
  status           text NOT NULL,
  price_cents      bigint NOT NULL,
  stock_qty        integer NOT NULL,
  created_date_key integer NOT NULL
);

CREATE TABLE dw.dim_customer (
  customer_key        text PRIMARY KEY,       -- keyed hash of the customer id: not reversible without the secret
  county_id           smallint,
  sub_county_id       integer,
  registered_date_key integer NOT NULL,
  cohort_month        date NOT NULL
);

CREATE TABLE dw.dim_ad (
  ad_id     uuid PRIMARY KEY,
  title     text NOT NULL,
  placement text NOT NULL,
  slot      text,
  targeting text NOT NULL,
  status    text NOT NULL
);

-- ---- Facts ------------------------------------------------------------------------------
CREATE TABLE dw.fact_orders (
  order_id             uuid PRIMARY KEY,
  date_key             integer NOT NULL,
  hour_of_day          smallint NOT NULL,     -- Nairobi time
  county_id            smallint NOT NULL,
  sub_county_id        integer,
  customer_key         text NOT NULL,
  status               text NOT NULL,
  payment_status       text NOT NULL,
  is_paid              boolean NOT NULL,
  shop_count           smallint NOT NULL,
  item_count           integer NOT NULL,
  items_subtotal_cents bigint NOT NULL,
  delivery_fee_cents   bigint NOT NULL,
  service_fee_cents    bigint NOT NULL,
  total_cents          bigint NOT NULL,
  refunded_cents       bigint NOT NULL,
  placed_at            timestamptz NOT NULL,
  delivered_at         timestamptz,
  minutes_to_deliver   integer
);
CREATE INDEX fact_orders_date_idx ON dw.fact_orders (date_key);
CREATE INDEX fact_orders_customer_idx ON dw.fact_orders (customer_key, placed_at);

CREATE TABLE dw.fact_order_parts (
  order_vendor_id     uuid PRIMARY KEY,
  order_id            uuid NOT NULL,
  date_key            integer NOT NULL,
  county_id           smallint NOT NULL,
  shop_id             uuid NOT NULL,
  customer_key        text NOT NULL,
  status              text NOT NULL,
  is_paid             boolean NOT NULL,
  subtotal_cents      bigint NOT NULL,
  commission_bps      integer NOT NULL,
  commission_cents    bigint NOT NULL,
  vendor_payout_cents bigint NOT NULL,
  minutes_to_accept   integer,
  minutes_to_ready    integer
);
CREATE INDEX fact_order_parts_date_idx ON dw.fact_order_parts (date_key);
CREATE INDEX fact_order_parts_shop_idx ON dw.fact_order_parts (shop_id, date_key);

CREATE TABLE dw.fact_order_items (
  order_item_id   uuid PRIMARY KEY,
  order_id        uuid NOT NULL,
  order_vendor_id uuid NOT NULL,
  date_key        integer NOT NULL,
  county_id       smallint NOT NULL,
  shop_id         uuid NOT NULL,
  product_id      uuid NOT NULL,
  category_id     integer NOT NULL,
  quantity        integer NOT NULL,
  revenue_cents   bigint NOT NULL,
  part_status     text NOT NULL,
  is_paid         boolean NOT NULL
);
CREATE INDEX fact_order_items_date_idx ON dw.fact_order_items (date_key);
CREATE INDEX fact_order_items_order_idx ON dw.fact_order_items (order_id);
CREATE INDEX fact_order_items_product_idx ON dw.fact_order_items (product_id, date_key);

CREATE TABLE dw.fact_deliveries (
  delivery_id         uuid PRIMARY KEY,
  order_id            uuid NOT NULL,
  date_key            integer NOT NULL,
  hour_of_day         smallint NOT NULL,
  county_id           smallint NOT NULL,
  rider_id            uuid,
  status              text NOT NULL,
  stops               smallint NOT NULL,
  distance_m          integer,
  fee_cents           bigint NOT NULL,
  rider_earning_cents bigint NOT NULL,
  minutes_to_assign   integer,                -- created -> rider accepted
  minutes_to_collect  integer,                -- assigned -> every shop collected
  minutes_to_deliver  integer,                -- assigned -> handed over
  created_at          timestamptz NOT NULL
);
CREATE INDEX fact_deliveries_date_idx ON dw.fact_deliveries (date_key);
CREATE INDEX fact_deliveries_rider_idx ON dw.fact_deliveries (rider_id, date_key);

CREATE TABLE dw.fact_payments (
  payment_id   uuid PRIMARY KEY,
  order_id     uuid NOT NULL,
  date_key     integer NOT NULL,
  status       text NOT NULL,
  result_code  text,
  amount_cents bigint NOT NULL,
  created_at   timestamptz NOT NULL,
  confirmed_at timestamptz
);
CREATE INDEX fact_payments_date_idx ON dw.fact_payments (date_key);

CREATE TABLE dw.fact_ratings (
  rating_id uuid PRIMARY KEY,
  date_key  integer NOT NULL,
  shop_id   uuid,
  rider_id  uuid,
  stars     smallint NOT NULL
);

CREATE TABLE dw.fact_ledger_daily (
  date_key     integer NOT NULL,
  entry_type   text NOT NULL,
  wallet_type  text NOT NULL,
  direction    text NOT NULL,
  amount_cents bigint NOT NULL,
  entries      integer NOT NULL,
  PRIMARY KEY (date_key, entry_type, wallet_type, direction)
);

CREATE TABLE dw.fact_ad_events_daily (
  date_key  integer NOT NULL,
  ad_id     uuid NOT NULL,
  county_id smallint NOT NULL,                -- 0 = unknown county
  event     text NOT NULL,
  events    integer NOT NULL,
  PRIMARY KEY (date_key, ad_id, county_id, event)
);

CREATE TABLE dw.fact_product_views_daily (
  date_key   integer NOT NULL,
  product_id uuid NOT NULL,
  county_id  smallint NOT NULL,               -- 0 = unknown county
  views      integer NOT NULL,
  PRIMARY KEY (date_key, product_id, county_id)
);

CREATE TABLE dw.fact_registrations_daily (
  date_key      integer NOT NULL,
  role          text NOT NULL,
  county_id     smallint NOT NULL,            -- 0 = unknown county
  registrations integer NOT NULL,
  PRIMARY KEY (date_key, role, county_id)
);

CREATE TABLE dw.fact_stock_daily (
  date_key        integer NOT NULL,
  category_id     integer NOT NULL,
  products        integer NOT NULL,
  active_products integer NOT NULL,
  out_of_stock    integer NOT NULL,
  stock_units     bigint NOT NULL,
  PRIMARY KEY (date_key, category_id)
);

INSERT INTO dw.table_catalog (table_name, data_class, grain, description) VALUES
  ('dim_date', 'RAW', 'one row per calendar day', 'Calendar attributes'),
  ('dim_county', 'RAW', 'one row per county', 'The 47 counties'),
  ('dim_sub_county', 'RAW', 'one row per sub-county', 'Sub-counties'),
  ('dim_category', 'RAW', 'one row per category', 'Product categories'),
  ('dim_shop', 'RAW', 'one row per shop', 'Shops (business names, county, category, rating)'),
  ('dim_rider', 'RAW', 'one row per rider', 'Riders (first name + initial, vehicle, county, rating)'),
  ('dim_product', 'RAW', 'one row per product', 'Products (name, shop, category, price, stock)'),
  ('dim_customer', 'RAW', 'one row per customer (pseudonymous)', 'Customers as a keyed hash with county and join month only'),
  ('dim_ad', 'RAW', 'one row per advertisement', 'Advertisements'),
  ('fact_orders', 'RAW', 'one row per order', 'Order totals, timing and status'),
  ('fact_order_parts', 'RAW', 'one row per shop in an order', 'Shop sales, commission and preparation timing'),
  ('fact_order_items', 'RAW', 'one row per order line', 'Products sold (market-basket source)'),
  ('fact_deliveries', 'RAW', 'one row per delivery', 'Delivery timing, distance and outcome'),
  ('fact_payments', 'RAW', 'one row per payment attempt', 'M-Pesa payment outcomes'),
  ('fact_ratings', 'RAW', 'one row per rating', 'Stars given to shops and riders'),
  ('fact_ledger_daily', 'AGGREGATED', 'day x entry type x account', 'Money movements summed per day'),
  ('fact_ad_events_daily', 'AGGREGATED', 'day x ad x county x event', 'Ad impressions, clicks, dismissals'),
  ('fact_product_views_daily', 'AGGREGATED', 'day x product x county', 'Product page views'),
  ('fact_registrations_daily', 'AGGREGATED', 'day x role x county', 'New accounts'),
  ('fact_stock_daily', 'AGGREGATED', 'day x category (snapshot)', 'Stock levels as captured at each load');
