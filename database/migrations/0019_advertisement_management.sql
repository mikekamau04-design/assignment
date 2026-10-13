-- =============================================================================
-- 0019  Advertisement management
-- =============================================================================
-- The advertisement tables exist since 0010. This adds the bookkeeping the
-- admin screens need and an index for the statistics queries.

ALTER TABLE advertisements
  ADD COLUMN activated_at timestamptz,
  ADD COLUMN archived_at  timestamptz,
  ADD CONSTRAINT advertisements_archived_consistent CHECK ((status = 'ARCHIVED') = (archived_at IS NOT NULL)),
  -- In-app ads have no display time; splash ads always do (0010).
  ADD CONSTRAINT advertisements_in_app_no_seconds CHECK (placement <> 'IN_APP' OR display_seconds IS NULL);

CREATE INDEX advertisements_status_idx ON advertisements (status, created_at DESC);
CREATE INDEX advertisement_events_stats_idx ON advertisement_events (advertisement_id, event, created_at);
