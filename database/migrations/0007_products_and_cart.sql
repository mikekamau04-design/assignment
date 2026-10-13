-- =============================================================================
-- 0007  Products, images, cart
-- =============================================================================

CREATE TYPE product_status AS ENUM ('PENDING_APPROVAL', 'ACTIVE', 'INACTIVE', 'OUT_OF_STOCK', 'SUSPENDED');

CREATE TABLE products (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  shop_id           uuid NOT NULL REFERENCES shops (id) ON DELETE RESTRICT,
  category_id       integer NOT NULL,
  subcategory_id    integer NOT NULL,
  name              text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 120),
  description       text CHECK (char_length(description) <= 5000),
  unit_price_cents  money_cents NOT NULL CHECK (unit_price_cents > 0),
  stock_qty         integer NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
  reserved_qty      integer NOT NULL DEFAULT 0 CHECK (reserved_qty >= 0),
  sku               text CHECK (char_length(sku) <= 64),
  status            product_status NOT NULL DEFAULT 'PENDING_APPROVAL',
  moderation_reason text,
  search_vector     tsvector GENERATED ALWAYS AS (
                      setweight(to_tsvector('simple', coalesce(name, '')), 'A') ||
                      setweight(to_tsvector('simple', coalesce(description, '')), 'B')
                    ) STORED,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  -- The subcategory must belong to the category.
  FOREIGN KEY (subcategory_id, category_id) REFERENCES subcategories (id, category_id) ON DELETE RESTRICT,
  -- Stock held for unpaid orders can never exceed stock on hand.
  CHECK (reserved_qty <= stock_qty)
);
SELECT attach_updated_at('products');
CREATE INDEX products_shop_status_idx ON products (shop_id, status) WHERE deleted_at IS NULL;
CREATE INDEX products_category_idx ON products (category_id, subcategory_id) WHERE deleted_at IS NULL;
CREATE INDEX products_search_gin ON products USING gin (search_vector);
CREATE INDEX products_name_trgm ON products USING gin (name gin_trgm_ops);
CREATE UNIQUE INDEX products_shop_sku_key ON products (shop_id, sku) WHERE sku IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE product_images (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  product_id  uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  storage_key text NOT NULL UNIQUE,
  sort_order  smallint NOT NULL DEFAULT 0,
  width       integer CHECK (width > 0),
  height      integer CHECK (height > 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX product_images_product_idx ON product_images (product_id, sort_order);

-- One cart per customer; it may hold products from many shops (multi-vendor cart).
CREATE TABLE cart (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  customer_id uuid NOT NULL UNIQUE REFERENCES customers (user_id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
SELECT attach_updated_at('cart');

CREATE TABLE cart_items (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  cart_id    uuid NOT NULL REFERENCES cart (id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  quantity   integer NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (cart_id, product_id)
);
SELECT attach_updated_at('cart_items');
CREATE INDEX cart_items_product_idx ON cart_items (product_id);
