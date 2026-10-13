-- =============================================================================
-- 0016  Delivery handover codes and dispatch bookkeeping
-- =============================================================================
-- Pickup code: shown in the VENDOR app; the rider types it in at the shop, which
--   proves the rider was physically there to collect.
-- Delivery PIN: shown in the CUSTOMER app; the rider types it in at the door,
--   which proves the hand-over.
-- Both must be shown to a person later, so they are stored encrypted (AES-256-GCM),
-- not hashed. Wrong attempts are counted and limited.

ALTER TABLE order_vendors
  DROP COLUMN pickup_code_hash,
  ADD COLUMN pickup_code_encrypted bytea,
  ADD COLUMN pickup_code_attempts smallint NOT NULL DEFAULT 0 CHECK (pickup_code_attempts >= 0);

ALTER TABLE deliveries
  DROP COLUMN delivery_pin_hash,
  ADD COLUMN delivery_pin_encrypted bytea,
  ADD COLUMN delivery_pin_attempts smallint NOT NULL DEFAULT 0 CHECK (delivery_pin_attempts >= 0),
  ADD COLUMN assigned_at timestamptz,
  ADD COLUMN no_rider_alerted_at timestamptz;

-- An assignment can also end because the order itself was cancelled.
ALTER TYPE assignment_status ADD VALUE IF NOT EXISTS 'ORDER_CANCELLED';

-- History rows record which workflow they belong to, so the customer's timeline shows
-- order steps only (delivery and per-shop steps are kept for admins and disputes).
ALTER TABLE order_status_history
  ADD COLUMN scope text NOT NULL DEFAULT 'ORDER' CHECK (scope IN ('ORDER', 'ORDER_VENDOR', 'DELIVERY'));
-- One-off back-fill of the new column: the append-only guard is paused for this statement only,
-- inside this migration's transaction.
ALTER TABLE order_status_history DISABLE TRIGGER append_only;
UPDATE order_status_history SET scope = 'ORDER_VENDOR' WHERE order_vendor_id IS NOT NULL;
ALTER TABLE order_status_history ENABLE TRIGGER append_only;

-- Dispatch queue and offer expiry.
CREATE INDEX deliveries_dispatch_idx ON deliveries (created_at) WHERE status = 'PENDING_ASSIGNMENT';
CREATE INDEX rider_assignments_open_offer_idx ON rider_assignments (offer_expires_at) WHERE status = 'OFFERED';
-- A rider is offered one delivery at a time.
CREATE UNIQUE INDEX rider_assignments_one_offer_per_rider ON rider_assignments (rider_id) WHERE status = 'OFFERED';
