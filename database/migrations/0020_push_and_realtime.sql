-- =============================================================================
-- 0020  Push delivery, app targeting and proximity alerts (Phase 15)
-- =============================================================================
-- Notifications are an OUTBOX: rows are written inside the transaction of the
-- event they describe, and a background job pushes committed rows to the
-- person's devices (Firebase Cloud Messaging). A push is never sent for
-- something that was rolled back.

ALTER TABLE notifications
  -- Which app a notification belongs to; NULL = every app the person uses.
  ADD COLUMN app           app_client,
  ADD COLUMN push_status   text NOT NULL DEFAULT 'PENDING'
                           CHECK (push_status IN ('PENDING', 'SENT', 'NO_DEVICE', 'FAILED', 'SKIPPED')),
  ADD COLUMN push_attempts smallint NOT NULL DEFAULT 0 CHECK (push_attempts >= 0),
  ADD COLUMN push_error    text;

-- History from before push existed is not pushed now.
UPDATE notifications SET push_status = 'SKIPPED';

CREATE INDEX notifications_push_queue_idx ON notifications (created_at) WHERE push_status = 'PENDING';
CREATE INDEX notifications_user_app_idx ON notifications (user_id, app, created_at DESC);

-- "Your rider is nearby" (customer) and "Rider approaching" (shop) are sent once each.
ALTER TABLE deliveries ADD COLUMN customer_nearby_notified_at timestamptz;
ALTER TABLE delivery_stops
  ADD COLUMN approach_notified_at timestamptz,
  ADD COLUMN pickup_reminded_at   timestamptz;
