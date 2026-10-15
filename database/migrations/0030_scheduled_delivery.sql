-- =============================================================================
-- 0030  Scheduled delivery: "deliver tomorrow at 10" (UPDATE-8)
-- =============================================================================
-- The customer can pick a one-hour slot instead of "as soon as possible":
--   * slots start on the hour, from delivery.schedule_min_lead_minutes ahead up to
--     delivery.schedule_max_days ahead;
--   * a slot is offered only when EVERY shop in the order is open for the whole hour
--     (by its opening hours; shops without opening hours take orders for now only);
--   * the customer pays now, as for any order;
--   * a shop has until 15 minutes before the slot to accept (never less than the usual time);
--   * a rider is offered the delivery delivery.scheduled_dispatch_lead_minutes before the slot.

ALTER TABLE orders ADD COLUMN scheduled_for timestamptz;   -- slot start (NULL = as soon as possible)
CREATE INDEX orders_scheduled_idx ON orders (scheduled_for) WHERE scheduled_for IS NOT NULL;

-- Opening hours only (not the shop's "open now" switch, which is about now): is this
-- approved, active shop open at p_at by its weekly hours? Hours past midnight count.
CREATE FUNCTION shop_hours_cover(p_shop_id uuid, p_at timestamptz)
RETURNS boolean
LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT (p_at AT TIME ZONE 'Africa/Nairobi') AS local_ts)
  SELECT coalesce((
    SELECT s.deleted_at IS NULL AND s.approval_status = 'APPROVED' AND v.account_status = 'ACTIVE'
       AND EXISTS (
         SELECT 1 FROM shop_operating_hours h
          WHERE h.shop_id = s.id AND NOT h.is_closed
            AND ((h.day_of_week = extract(dow FROM t.local_ts)
                  AND ((h.opens_at < h.closes_at AND t.local_ts::time >= h.opens_at AND t.local_ts::time < h.closes_at)
                    OR (h.opens_at > h.closes_at AND t.local_ts::time >= h.opens_at)))
              OR (h.day_of_week = extract(dow FROM t.local_ts - interval '1 day')
                  AND h.opens_at > h.closes_at AND t.local_ts::time < h.closes_at)))
      FROM shops s JOIN vendors v ON v.user_id = s.vendor_id
     WHERE s.id = p_shop_id), false)
  FROM t
$$;

-- A shop can serve a one-hour slot starting at p_start: open at its start and its last minute.
CREATE FUNCTION shop_open_for_slot(p_shop_id uuid, p_start timestamptz)
RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT shop_hours_cover(p_shop_id, p_start) AND shop_hours_cover(p_shop_id, p_start + interval '59 minutes')
$$;

INSERT INTO settings (key, value, value_type, min_value, max_value, category, description, is_public) VALUES
  ('delivery.schedule_max_days', '7'::jsonb, 'INTEGER', 1, 30, 'Delivery',
   'Customers can schedule a delivery up to this many days ahead.', true),
  ('delivery.schedule_min_lead_minutes', '90'::jsonb, 'INTEGER', 30, 720, 'Delivery',
   'The earliest delivery slot starts at least this long from now.', true),
  ('delivery.scheduled_dispatch_lead_minutes', '45'::jsonb, 'INTEGER', 10, 240, 'Delivery',
   'A rider is offered a scheduled delivery this long before its slot starts.', false)
ON CONFLICT (key) DO NOTHING;
