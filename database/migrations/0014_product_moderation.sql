-- =============================================================================
-- 0014  Product moderation
-- =============================================================================
-- approved_at is cleared whenever a vendor changes what customers see (name,
-- description, category, photos), so edited products are re-checked. A vendor
-- can only switch a product back to ACTIVE if it is currently approved.

ALTER TABLE products
  ADD COLUMN approved_at timestamptz,
  ADD COLUMN approved_by uuid REFERENCES users (id) ON DELETE RESTRICT;

-- The admin moderation queue.
CREATE INDEX products_moderation_idx ON products (status, updated_at) WHERE deleted_at IS NULL;
