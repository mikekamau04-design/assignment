-- =============================================================================
-- 0012  Shop availability: "is this shop accepting orders right now?"
-- =============================================================================
-- One definition used by search, the shop page and (Phase 8) checkout, so they
-- can never disagree. A shop accepts orders when ALL of these hold:
--   1. the vendor account is ACTIVE (approved, not suspended)
--   2. the vendor's open/closed toggle is on (shops.is_open)
--   3. the current Nairobi time is inside today's operating hours
--      (a shop with no hours configured is open whenever the toggle is on;
--       hours where closes_at < opens_at run past midnight)

CREATE FUNCTION shop_is_accepting_orders(p_shop_id uuid, p_at timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE sql STABLE AS $$
  WITH t AS (
    SELECT (p_at AT TIME ZONE 'Africa/Nairobi') AS local_ts
  )
  SELECT coalesce((
    SELECT s.is_open
       AND s.deleted_at IS NULL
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

-- Nearest-headquarters lookups (fallback county detection) use this index.
CREATE INDEX counties_hq_gix ON counties USING gist (hq_location);
