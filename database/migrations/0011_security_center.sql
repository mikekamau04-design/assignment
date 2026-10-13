-- =============================================================================
-- 0011  Security Center: security events and IP allow/block rules
-- =============================================================================

CREATE TYPE security_severity AS ENUM ('INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL');
-- Careful wording: nothing is called an attack until a human confirms it.
CREATE TYPE security_classification AS ENUM ('SECURITY_EVENT', 'SUSPICIOUS', 'POTENTIAL_THREAT', 'CONFIRMED_INCIDENT');
CREATE TYPE security_event_status AS ENUM ('OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'FALSE_POSITIVE');
CREATE TYPE ip_rule_list AS ENUM ('BLOCK', 'ALLOW');
CREATE TYPE ip_rule_source AS ENUM ('MANUAL', 'AUTOMATIC');

CREATE TABLE security_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type            text NOT NULL CHECK (type ~ '^[A-Z][A-Z_]+$'),
  severity        security_severity NOT NULL,
  classification  security_classification NOT NULL DEFAULT 'SECURITY_EVENT',
  source_ip       inet,
  method          text,
  endpoint        text,
  user_id         uuid REFERENCES users (id) ON DELETE SET NULL,
  description     text NOT NULL,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  action_taken    text,
  classified_by   uuid REFERENCES users (id) ON DELETE RESTRICT,   -- NULL = automatic classification
  status          security_event_status NOT NULL DEFAULT 'OPEN',
  resolved_by     uuid REFERENCES users (id) ON DELETE RESTRICT,
  resolved_at     timestamptz,
  resolution_note text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- Only a person may confirm an incident.
  CHECK (classification <> 'CONFIRMED_INCIDENT' OR classified_by IS NOT NULL),
  CHECK (status NOT IN ('RESOLVED', 'FALSE_POSITIVE') OR (resolved_by IS NOT NULL AND resolved_at IS NOT NULL))
);
CREATE INDEX security_events_created_idx ON security_events (created_at DESC);
CREATE INDEX security_events_ip_idx ON security_events (source_ip, created_at DESC);
CREATE INDEX security_events_open_idx ON security_events (severity, created_at DESC) WHERE status = 'OPEN';
CREATE INDEX security_events_type_idx ON security_events (type, created_at DESC);

-- The facts of an event are immutable; only its triage fields may change.
CREATE FUNCTION security_events_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Security events cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.type, NEW.severity, NEW.source_ip, NEW.method, NEW.endpoint, NEW.user_id,
      NEW.description, NEW.metadata, NEW.action_taken, NEW.created_at)
     IS DISTINCT FROM
     (OLD.type, OLD.severity, OLD.source_ip, OLD.method, OLD.endpoint, OLD.user_id,
      OLD.description, OLD.metadata, OLD.action_taken, OLD.created_at) THEN
    RAISE EXCEPTION 'Only the status, classification and resolution of a security event can change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER security_events_guard BEFORE UPDATE OR DELETE ON security_events
  FOR EACH ROW EXECUTE FUNCTION security_events_guard();

CREATE TABLE ip_rules (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  ip_range       cidr NOT NULL,                 -- single IP = /32 (IPv4) or /128 (IPv6)
  list           ip_rule_list NOT NULL,
  source         ip_rule_source NOT NULL DEFAULT 'MANUAL',
  reason         text NOT NULL CHECK (char_length(btrim(reason)) >= 3),
  expires_at     timestamptz,                   -- NULL = permanent (manual, authorised only)
  created_by     uuid REFERENCES users (id) ON DELETE RESTRICT,   -- NULL = automatic protection
  created_at     timestamptz NOT NULL DEFAULT now(),
  removed_by     uuid REFERENCES users (id) ON DELETE RESTRICT,
  removed_at     timestamptz,
  removal_reason text,
  -- Automatic blocks are always temporary.
  CHECK (source = 'MANUAL' OR expires_at IS NOT NULL),
  CHECK ((source = 'MANUAL') = (created_by IS NOT NULL)),
  CHECK (expires_at IS NULL OR expires_at > created_at)
);
CREATE INDEX ip_rules_active_gix ON ip_rules USING gist (ip_range inet_ops) WHERE removed_at IS NULL;
CREATE INDEX ip_rules_created_idx ON ip_rules (created_at DESC);
