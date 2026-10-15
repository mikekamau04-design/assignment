-- =============================================================================
-- 0029  Promo codes (UPDATE-7)
-- =============================================================================
-- Owner's decision (2026-10-15): both kinds.
--   AFRICART codes  made by admins; AfriCart pays the discount from its revenue.
--                   Vendors are not affected (their payout is as without the code).
--   SHOP codes      made by a vendor for one of its shops; the discount comes off
--                   that shop's items and its payout. AfriCart's commission is then
--                   on the discounted price (same rate, smaller amount).
-- Discounts apply to items only (never to the delivery or service fee).
--
-- Money: the customer pays the total after the discount. On each shop part:
--   shop_discount_cents      paid by the shop (lowers its payout and the commission base)
--   platform_discount_cents  paid by AfriCart (its share of an AfriCart code, spread over parts)
-- A refund of a part returns what the customer paid for it: subtotal minus both.
-- At settlement AfriCart's revenue covers platform_discount_cents (ledger type PROMO_DISCOUNT).

CREATE TABLE promo_codes (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  code                  text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{2,19}$'),   -- stored upper case
  funded_by             text NOT NULL CHECK (funded_by IN ('AFRICART', 'SHOP')),
  shop_id               uuid REFERENCES shops (id) ON DELETE RESTRICT,
  kind                  text NOT NULL CHECK (kind IN ('PERCENT', 'FIXED')),
  percent_bps           integer CHECK (percent_bps BETWEEN 100 AND 9000),           -- 1% .. 90%
  amount_cents          money_cents CHECK (amount_cents > 0),
  max_discount_cents    money_cents CHECK (max_discount_cents > 0),                 -- cap for a percentage
  min_order_cents       money_cents NOT NULL DEFAULT 0,                              -- items that qualify
  starts_at             timestamptz NOT NULL DEFAULT now(),
  ends_at               timestamptz,
  max_uses              integer CHECK (max_uses > 0),                                -- NULL = no limit
  max_uses_per_customer integer NOT NULL DEFAULT 1 CHECK (max_uses_per_customer > 0),
  first_order_only      boolean NOT NULL DEFAULT false,
  is_active             boolean NOT NULL DEFAULT true,
  description           text CHECK (char_length(description) <= 200),
  created_by            uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK ((funded_by = 'SHOP') = (shop_id IS NOT NULL)),
  CHECK ((kind = 'PERCENT') = (percent_bps IS NOT NULL)),
  CHECK ((kind = 'FIXED') = (amount_cents IS NOT NULL)),
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);
SELECT attach_updated_at('promo_codes');
-- One live code of a name across AfriCart (customers type it; it must mean one thing).
CREATE UNIQUE INDEX promo_codes_code_key ON promo_codes (code);
CREATE INDEX promo_codes_shop_idx ON promo_codes (shop_id) WHERE shop_id IS NOT NULL;

-- A code used on an order. Uses count while the order is alive: an order that ends
-- cancelled, expired or failed gives the use back.
CREATE TABLE promo_redemptions (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  promo_id       uuid NOT NULL REFERENCES promo_codes (id) ON DELETE RESTRICT,
  order_id       uuid NOT NULL UNIQUE REFERENCES orders (id) ON DELETE RESTRICT,
  customer_id    uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  discount_cents money_cents NOT NULL CHECK (discount_cents > 0),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX promo_redemptions_promo_idx ON promo_redemptions (promo_id);
CREATE INDEX promo_redemptions_customer_idx ON promo_redemptions (customer_id, promo_id);

ALTER TABLE order_vendors
  ADD COLUMN shop_discount_cents money_cents NOT NULL DEFAULT 0,
  ADD COLUMN platform_discount_cents money_cents NOT NULL DEFAULT 0,
  ADD CONSTRAINT order_vendors_discount_fits CHECK (shop_discount_cents + platform_discount_cents <= subtotal_cents);

-- The payout rule gains the shop's own discount: payout = subtotal - shop discount - commission.
-- (The original check was created without a name, so it is found by its definition.)
DO $$
DECLARE
  old_check text;
BEGIN
  SELECT conname INTO old_check FROM pg_constraint
   WHERE conrelid = 'order_vendors'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%vendor_payout_cents%'
     AND pg_get_constraintdef(oid) LIKE '%commission_cents%'
     AND pg_get_constraintdef(oid) NOT LIKE '%shop_discount_cents%';
  IF old_check IS NOT NULL THEN
    EXECUTE format('ALTER TABLE order_vendors DROP CONSTRAINT %I', old_check);
  END IF;
END $$;
ALTER TABLE order_vendors ADD CONSTRAINT order_vendors_payout_check
  CHECK (vendor_payout_cents = subtotal_cents - shop_discount_cents - commission_cents);

ALTER TYPE ledger_entry_type ADD VALUE IF NOT EXISTS 'PROMO_DISCOUNT';

INSERT INTO permissions (code, area, description)
VALUES ('promotions.manage', 'Marketing', 'Create and stop AfriCart promo codes; see every shop''s codes')
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'promotions.manage'
 WHERE r.code IN ('ADMIN', 'SUPER_ADMIN')
ON CONFLICT DO NOTHING;
