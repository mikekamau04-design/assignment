-- =============================================================================
-- 0018  Review moderation
-- =============================================================================
-- Ratings (stars) stay permanent and append-only (0010). The written review can
-- be flagged (by the vendor or rider it is about, or automatically when it
-- contains a phone number, email or link) and then hidden or restored by an
-- admin. Hiding a review hides its TEXT only; the stars still count, because
-- they are a genuine rating of a delivered order.

ALTER TABLE reviews
  ADD COLUMN flag_reason text CHECK (char_length(flag_reason) <= 500),
  ADD COLUMN flagged_by  uuid REFERENCES users (id) ON DELETE RESTRICT,   -- NULL + flag_reason = automatic
  ADD COLUMN flagged_at  timestamptz,
  ADD CONSTRAINT reviews_flag_consistent CHECK (status <> 'FLAGGED' OR flagged_at IS NOT NULL);

CREATE INDEX reviews_status_idx ON reviews (status, created_at DESC);
CREATE INDEX ratings_order_idx ON ratings (order_id);
CREATE INDEX ratings_customer_idx ON ratings (customer_id, created_at DESC);
