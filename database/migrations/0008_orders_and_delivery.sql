-- =============================================================================
-- 0008  Orders (multi-vendor), delivery, stops, rider assignments, disputes
-- =============================================================================
-- One customer checkout = one `orders` row.
-- Each shop in that checkout = one `order_vendors` row (its own status and money).
-- One `deliveries` row per order: one rider collects from every shop (pickup
-- stops, in an optimised sequence) and drops everything at the customer.

CREATE TYPE order_status AS ENUM (
  'PENDING_PAYMENT', 'PAYMENT_CONFIRMED', 'ORDER_CONFIRMED', 'VENDOR_PREPARING',
  'READY_FOR_PICKUP', 'RIDER_ASSIGNED', 'RIDER_GOING_TO_VENDOR', 'PICKING_UP',
  'ALL_ITEMS_COLLECTED', 'OUT_FOR_DELIVERY', 'DELIVERED',
  'CANCELLED', 'FAILED', 'REFUNDED', 'DISPUTED');
CREATE TYPE order_vendor_status AS ENUM (
  'PENDING', 'ACCEPTED', 'PREPARING', 'READY_FOR_PICKUP', 'PICKED_UP', 'REJECTED', 'CANCELLED');
CREATE TYPE payment_status AS ENUM (
  'PENDING', 'INITIATED', 'SUCCESSFUL', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED');
CREATE TYPE actor_type AS ENUM ('CUSTOMER', 'VENDOR', 'RIDER', 'ADMIN', 'SYSTEM');
CREATE TYPE delivery_status AS ENUM (
  'PENDING_ASSIGNMENT', 'OFFERED', 'ASSIGNED', 'EN_ROUTE_TO_PICKUP', 'PICKING_UP',
  'ALL_COLLECTED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'FAILED', 'CANCELLED');
CREATE TYPE stop_type AS ENUM ('PICKUP', 'DROPOFF');
CREATE TYPE stop_status AS ENUM ('PENDING', 'EN_ROUTE', 'ARRIVED', 'COMPLETED', 'SKIPPED');
CREATE TYPE assignment_status AS ENUM (
  'OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CANCELLED_BY_RIDER', 'REASSIGNED', 'COMPLETED');
CREATE TYPE dispute_status AS ENUM ('OPEN', 'INVESTIGATING', 'RESOLVED_REFUND', 'RESOLVED_NO_REFUND', 'CLOSED');

-- -----------------------------------------------------------------------------
CREATE TABLE orders (
  id                     uuid PRIMARY KEY DEFAULT uuidv7(),
  order_number           text NOT NULL UNIQUE CHECK (order_number ~ '^AFC-[0-9A-Z]{4}-[0-9A-Z]{4,6}$'),
  customer_id            uuid NOT NULL REFERENCES customers (user_id) ON DELETE RESTRICT,
  status                 order_status NOT NULL DEFAULT 'PENDING_PAYMENT',
  payment_status         payment_status NOT NULL DEFAULT 'PENDING',
  -- Snapshot of the delivery address at checkout (the saved address may change later).
  address_id             uuid REFERENCES addresses (id) ON DELETE SET NULL,
  delivery_location      geography(Point, 4326) NOT NULL,
  delivery_county_id     smallint NOT NULL REFERENCES counties (id),
  delivery_sub_county_id integer,
  delivery_address_text  text NOT NULL,
  delivery_instructions  text,
  items_subtotal_cents   money_cents NOT NULL,
  delivery_fee_cents     money_cents NOT NULL,
  service_fee_cents      money_cents NOT NULL DEFAULT 0,
  discount_cents         money_cents NOT NULL DEFAULT 0,
  total_cents            money_cents NOT NULL,
  currency               char(3) NOT NULL DEFAULT 'KES' CHECK (currency = 'KES'),
  -- Business rules in force at checkout (radius, fee formula, commission rates, versions).
  settings_snapshot      jsonb NOT NULL,
  idempotency_key        text,
  placed_at              timestamptz NOT NULL DEFAULT now(),
  cancelled_at           timestamptz,
  cancelled_by_type      actor_type,
  cancel_reason          text,
  delivered_at           timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (delivery_sub_county_id, delivery_county_id) REFERENCES sub_counties (id, county_id),
  CHECK (total_cents = items_subtotal_cents + delivery_fee_cents + service_fee_cents - discount_cents),
  CHECK (status <> 'CANCELLED' OR cancelled_at IS NOT NULL)
);
SELECT attach_updated_at('orders');
CREATE INDEX orders_customer_idx ON orders (customer_id, created_at DESC);
CREATE INDEX orders_status_idx ON orders (status, created_at DESC);
CREATE INDEX orders_county_idx ON orders (delivery_county_id, created_at DESC);
CREATE UNIQUE INDEX orders_idempotency_key ON orders (customer_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE order_vendors (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  order_id            uuid NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
  shop_id             uuid NOT NULL REFERENCES shops (id) ON DELETE RESTRICT,
  status              order_vendor_status NOT NULL DEFAULT 'PENDING',
  subtotal_cents      money_cents NOT NULL,
  -- Business rule 13: the commission rate is copied here at checkout and never recalculated.
  commission_bps      rate_bps NOT NULL,
  commission_cents    money_cents NOT NULL,
  vendor_payout_cents money_cents NOT NULL,
  pickup_code_hash    text,                  -- rider shows a code the vendor confirms at pickup
  accept_deadline_at  timestamptz,
  accepted_at         timestamptz,
  ready_at            timestamptz,
  picked_up_at        timestamptz,
  rejection_reason    text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, shop_id),
  CHECK (vendor_payout_cents = subtotal_cents - commission_cents),
  CHECK (status <> 'REJECTED' OR rejection_reason IS NOT NULL)
);
SELECT attach_updated_at('order_vendors');
CREATE INDEX order_vendors_shop_idx ON order_vendors (shop_id, status, created_at DESC);
CREATE INDEX order_vendors_accept_deadline_idx ON order_vendors (accept_deadline_at) WHERE status = 'PENDING';

CREATE TABLE order_items (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  order_vendor_id  uuid NOT NULL REFERENCES order_vendors (id) ON DELETE RESTRICT,
  product_id       uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  -- Snapshots: later price or name changes never alter a past order.
  product_name     text NOT NULL,
  unit_price_cents money_cents NOT NULL CHECK (unit_price_cents > 0),
  quantity         integer NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  line_total_cents money_cents NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (line_total_cents = unit_price_cents * quantity)
);
CREATE INDEX order_items_order_vendor_idx ON order_items (order_vendor_id);
CREATE INDEX order_items_product_idx ON order_items (product_id);

CREATE TABLE order_status_history (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id        uuid NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
  order_vendor_id uuid REFERENCES order_vendors (id) ON DELETE RESTRICT,
  from_status     text,
  to_status       text NOT NULL,
  actor_type      actor_type NOT NULL,
  actor_id        uuid REFERENCES users (id) ON DELETE RESTRICT,
  note            text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
SELECT make_append_only('order_status_history');
CREATE INDEX order_status_history_order_idx ON order_status_history (order_id, id);

-- Configurable state machine: which status changes are allowed, and by whom.
CREATE TABLE order_status_transitions (
  scope          text NOT NULL CHECK (scope IN ('ORDER', 'ORDER_VENDOR', 'DELIVERY')),
  from_status    text NOT NULL,
  to_status      text NOT NULL,
  allowed_actors actor_type[] NOT NULL CHECK (cardinality(allowed_actors) > 0),
  is_enabled     boolean NOT NULL DEFAULT true,
  description    text,
  PRIMARY KEY (scope, from_status, to_status)
);

-- Stock held while an order awaits payment; released on expiry or failure.
CREATE TABLE stock_reservations (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  order_vendor_id uuid NOT NULL REFERENCES order_vendors (id) ON DELETE RESTRICT,
  product_id      uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  quantity        integer NOT NULL CHECK (quantity > 0),
  expires_at      timestamptz NOT NULL,
  released_at     timestamptz,
  converted_at    timestamptz,          -- payment succeeded: reservation became a sale
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_vendor_id, product_id),
  CHECK (released_at IS NULL OR converted_at IS NULL)
);
CREATE INDEX stock_reservations_open_idx ON stock_reservations (expires_at)
  WHERE released_at IS NULL AND converted_at IS NULL;

-- -----------------------------------------------------------------------------
-- Delivery
-- -----------------------------------------------------------------------------
CREATE TABLE deliveries (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  order_id              uuid NOT NULL UNIQUE REFERENCES orders (id) ON DELETE RESTRICT,
  current_rider_id      uuid REFERENCES riders (user_id) ON DELETE RESTRICT,
  status                delivery_status NOT NULL DEFAULT 'PENDING_ASSIGNMENT',
  route_distance_m      integer CHECK (route_distance_m >= 0),
  route_polyline        text,
  stop_sequence_version integer NOT NULL DEFAULT 1,
  delivery_pin_hash     text,           -- customer gives the rider a PIN on hand-over
  delivery_fee_cents    money_cents NOT NULL,
  rider_share_bps       rate_bps NOT NULL,      -- snapshot at checkout
  rider_earning_cents   money_cents NOT NULL,
  started_at            timestamptz,
  delivered_at          timestamptz,
  failure_reason        text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (rider_earning_cents <= delivery_fee_cents)
);
SELECT attach_updated_at('deliveries');
CREATE INDEX deliveries_rider_idx ON deliveries (current_rider_id, status);
CREATE INDEX deliveries_status_idx ON deliveries (status, created_at);

CREATE TABLE delivery_stops (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  delivery_id     uuid NOT NULL REFERENCES deliveries (id) ON DELETE RESTRICT,
  sequence        smallint NOT NULL CHECK (sequence >= 1),
  type            stop_type NOT NULL,
  order_vendor_id uuid UNIQUE REFERENCES order_vendors (id) ON DELETE RESTRICT,
  location        geography(Point, 4326) NOT NULL,
  status          stop_status NOT NULL DEFAULT 'PENDING',
  arrived_at      timestamptz,
  completed_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- Resequencing swaps numbers inside one transaction, so check at commit.
  CONSTRAINT delivery_stops_sequence_key UNIQUE (delivery_id, sequence) DEFERRABLE INITIALLY IMMEDIATE,
  -- Pickups belong to a vendor sub-order; the drop-off does not.
  CHECK ((type = 'PICKUP') = (order_vendor_id IS NOT NULL))
);
SELECT attach_updated_at('delivery_stops');
CREATE UNIQUE INDEX delivery_stops_one_dropoff ON delivery_stops (delivery_id) WHERE type = 'DROPOFF';

CREATE TABLE rider_assignments (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  delivery_id      uuid NOT NULL REFERENCES deliveries (id) ON DELETE RESTRICT,
  rider_id         uuid NOT NULL REFERENCES riders (user_id) ON DELETE RESTRICT,
  status           assignment_status NOT NULL DEFAULT 'OFFERED',
  assigned_by      uuid REFERENCES users (id) ON DELETE RESTRICT,   -- NULL = automatic
  reason           text,
  offer_expires_at timestamptz,
  offered_at       timestamptz NOT NULL DEFAULT now(),
  responded_at     timestamptz,
  ended_at         timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  -- Admin reassignments must say why (business rule 7; the audit log records who).
  CHECK (status <> 'REASSIGNED' OR reason IS NOT NULL)
);
SELECT attach_updated_at('rider_assignments');
-- Business rule 5: exactly one active rider per delivery. Two riders can never both win an offer.
CREATE UNIQUE INDEX rider_assignments_one_active ON rider_assignments (delivery_id) WHERE status = 'ACCEPTED';
CREATE UNIQUE INDEX rider_assignments_one_open_offer ON rider_assignments (delivery_id) WHERE status = 'OFFERED';
CREATE INDEX rider_assignments_rider_idx ON rider_assignments (rider_id, created_at DESC);

-- Breadcrumb trail, kept ONLY during an active delivery and purged after the
-- retention period (setting delivery.location_retention_days).
CREATE TABLE delivery_location_pings (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  delivery_id uuid NOT NULL REFERENCES deliveries (id) ON DELETE CASCADE,
  rider_id    uuid NOT NULL REFERENCES riders (user_id) ON DELETE CASCADE,
  location    geography(Point, 4326) NOT NULL,
  recorded_at timestamptz NOT NULL
);
CREATE INDEX delivery_location_pings_delivery_idx ON delivery_location_pings (delivery_id, recorded_at);
CREATE INDEX delivery_location_pings_recorded_idx ON delivery_location_pings (recorded_at);

-- -----------------------------------------------------------------------------
CREATE TABLE disputes (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  order_id    uuid NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
  raised_by   uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  reason      text NOT NULL CHECK (char_length(btrim(reason)) >= 5),
  status      dispute_status NOT NULL DEFAULT 'OPEN',
  resolution  text,
  resolved_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  resolved_at timestamptz,
  refund_id   uuid,                 -- FK added in 0009 (refunds)
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
SELECT attach_updated_at('disputes');
CREATE INDEX disputes_status_idx ON disputes (status, created_at);
CREATE UNIQUE INDEX disputes_one_open_per_order ON disputes (order_id) WHERE status IN ('OPEN', 'INVESTIGATING');
