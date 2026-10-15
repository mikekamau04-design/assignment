-- =============================================================================
-- 0031  Favourites (UPDATE-9)
-- =============================================================================
-- A customer's saved products and shops. Private to the customer; removed with the
-- account. ("Order again" needs no table: it reads the past order's items.)

CREATE TABLE favourite_products (
  customer_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  product_id  uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, product_id)
);
CREATE INDEX favourite_products_recent_idx ON favourite_products (customer_id, created_at DESC);

CREATE TABLE favourite_shops (
  customer_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  shop_id     uuid NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, shop_id)
);
CREATE INDEX favourite_shops_recent_idx ON favourite_shops (customer_id, created_at DESC);
