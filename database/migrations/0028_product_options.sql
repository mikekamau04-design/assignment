-- =============================================================================
-- 0028  Product options (size, colour, weight...) and low-stock alerts (UPDATE-6)
-- =============================================================================
-- A product either has no options (its own price and stock, as before) or a list
-- of options, each with its own price and stock (e.g. Size: S / M / L; Weight:
-- 1 kg / 2 kg). For a product with options, the product row's stock, reserved
-- stock and price are kept by a trigger as the TOTAL stock, TOTAL reserved and the
-- LOWEST option price ("from KES ..."), so search, "in stock" checks and reports
-- keep working unchanged. Stock moves for an option are made on the option row.

CREATE TABLE product_options (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  product_id       uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  label            text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 60),
  unit_price_cents money_cents NOT NULL CHECK (unit_price_cents > 0),
  stock_qty        integer NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
  reserved_qty     integer NOT NULL DEFAULT 0 CHECK (reserved_qty >= 0),
  sku              text CHECK (char_length(sku) <= 64),
  sort_order       smallint NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz,
  CHECK (reserved_qty <= stock_qty)
);
SELECT attach_updated_at('product_options');
CREATE INDEX product_options_product_idx ON product_options (product_id, sort_order) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX product_options_label_key ON product_options (product_id, lower(label)) WHERE deleted_at IS NULL;

ALTER TABLE products
  -- What the options are called, shown above them (e.g. "Size", "Weight", "Colour").
  ADD COLUMN option_name text CHECK (char_length(option_name) <= 30),
  -- The vendor is alerted when stock left for sale falls to this level (0 = never).
  ADD COLUMN low_stock_threshold integer NOT NULL DEFAULT 5 CHECK (low_stock_threshold BETWEEN 0 AND 100000);

-- Product totals follow its options.
CREATE FUNCTION product_options_rollup() RETURNS trigger AS $$
DECLARE
  pid uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.product_id ELSE NEW.product_id END;
BEGIN
  UPDATE products p
     SET stock_qty = t.stock, reserved_qty = t.reserved, unit_price_cents = t.price
    FROM (SELECT coalesce(sum(stock_qty), 0)::int AS stock, coalesce(sum(reserved_qty), 0)::int AS reserved,
                 min(unit_price_cents) AS price
            FROM product_options WHERE product_id = pid AND deleted_at IS NULL) t
   WHERE p.id = pid AND t.price IS NOT NULL;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER product_options_rollup AFTER INSERT OR UPDATE OR DELETE ON product_options
  FOR EACH ROW EXECUTE FUNCTION product_options_rollup();

-- The chosen option travels from the cart to the order (NULL = product without options).
ALTER TABLE cart_items ADD COLUMN option_id uuid REFERENCES product_options (id) ON DELETE CASCADE;
ALTER TABLE cart_items DROP CONSTRAINT IF EXISTS cart_items_cart_id_product_id_key;
CREATE UNIQUE INDEX cart_items_line_key ON cart_items (cart_id, product_id, option_id) NULLS NOT DISTINCT;

ALTER TABLE order_items
  ADD COLUMN option_id uuid REFERENCES product_options (id) ON DELETE RESTRICT,
  -- Snapshot, like product_name (which also carries it: "Tomatoes · 2 kg").
  ADD COLUMN option_label text;

ALTER TABLE stock_reservations ADD COLUMN option_id uuid REFERENCES product_options (id) ON DELETE RESTRICT;
ALTER TABLE stock_reservations DROP CONSTRAINT IF EXISTS stock_reservations_order_vendor_id_product_id_key;
CREATE UNIQUE INDEX stock_reservations_line_key ON stock_reservations (order_vendor_id, product_id, option_id) NULLS NOT DISTINCT;

-- Low-stock alerts sent, so a vendor is told once per drop (cleared when restocked above the level).
CREATE TABLE low_stock_alerts (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  option_id  uuid REFERENCES product_options (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX low_stock_alerts_line_key ON low_stock_alerts (product_id, option_id) NULLS NOT DISTINCT;
