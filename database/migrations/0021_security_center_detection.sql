-- =============================================================================
-- 0021  Security Center: automatic detection and IP management (Phase 16)
-- =============================================================================

-- Detection looks at recent activity per IP address.
CREATE INDEX login_attempts_failed_ip_idx ON login_attempts (ip, created_at DESC) WHERE NOT success;
CREATE INDEX login_attempts_created_idx ON login_attempts (created_at);
CREATE INDEX consents_ip_idx ON consents (ip, granted_at DESC) WHERE ip IS NOT NULL;
CREATE INDEX security_events_user_idx ON security_events (user_id, created_at DESC) WHERE user_id IS NOT NULL;

-- The Security Center lists rules newest first and looks up an address's history.
CREATE INDEX ip_rules_range_idx ON ip_rules (ip_range, created_at DESC);
