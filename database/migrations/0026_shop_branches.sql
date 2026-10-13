-- =============================================================================
-- 0026  Branches: one vendor can run several shops (e.g. Naivas Nairobi, Naivas Nakuru)
-- =============================================================================
-- Each branch is its own shop: own name (names stay unique), location, products,
-- hours, ratings and rankings. The vendor account (and its wallet) is shared.
-- A new branch waits for admin approval and is invisible to customers until then.
-- Existing shops are approved branches.

ALTER TABLE shops DROP CONSTRAINT shops_vendor_id_key;
CREATE INDEX shops_vendor_idx ON shops (vendor_id, created_at);

ALTER TABLE shops
  ADD COLUMN approval_status  text NOT NULL DEFAULT 'APPROVED'
                              CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED')),
  ADD COLUMN approval_note    text,
  ADD COLUMN approved_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN approved_at      timestamptz,
  -- Who asked for the branch (the vendor) and when; the first shop has none.
  ADD COLUMN branch_requested_at timestamptz,
  -- A rejected or pending branch cannot be open for orders.
  ADD CONSTRAINT shops_only_approved_open CHECK (approval_status = 'APPROVED' OR NOT is_open);

-- Customers can only order from approved branches.
CREATE OR REPLACE FUNCTION shop_is_accepting_orders(p_shop_id uuid, p_at timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE sql STABLE AS $$
  WITH t AS (
    SELECT (p_at AT TIME ZONE 'Africa/Nairobi') AS local_ts
  )
  SELECT coalesce((
    SELECT s.is_open
       AND s.deleted_at IS NULL
       AND s.approval_status = 'APPROVED'
       AND v.account_status = 'ACTIVE'
       AND (
         NOT EXISTS (SELECT 1 FROM shop_operating_hours h WHERE h.shop_id = s.id)
         OR EXISTS (
           SELECT 1
             FROM shop_operating_hours h
            WHERE h.shop_id = s.id
              AND NOT h.is_closed
              AND (
                -- today's hours
                (h.day_of_week = extract(dow FROM t.local_ts)
                  AND ((h.opens_at < h.closes_at AND t.local_ts::time >= h.opens_at AND t.local_ts::time < h.closes_at)
                    OR (h.opens_at > h.closes_at AND t.local_ts::time >= h.opens_at)))
                -- yesterday's hours that run past midnight
                OR (h.day_of_week = extract(dow FROM t.local_ts - interval '1 day')
                  AND h.opens_at > h.closes_at AND t.local_ts::time < h.closes_at)
              )
         )
       )
      FROM shops s
      JOIN vendors v ON v.user_id = s.vendor_id
     WHERE s.id = p_shop_id
  ), false)
  FROM t
$$;
