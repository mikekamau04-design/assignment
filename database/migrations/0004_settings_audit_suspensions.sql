-- =============================================================================
-- 0004  Settings (business rules), audit log, admin actions, suspensions
-- =============================================================================

CREATE TYPE setting_value_type AS ENUM ('INTEGER', 'NUMBER', 'BOOLEAN', 'STRING', 'JSON');
CREATE TYPE suspension_subject AS ENUM ('CUSTOMER', 'VENDOR', 'RIDER', 'ADMIN');
CREATE TYPE suspension_status AS ENUM ('ACTIVE', 'LIFTED', 'EXPIRED');

-- -----------------------------------------------------------------------------
-- Settings: every configurable business rule (radius, commissions, fees, ...).
-- `version` increments on each change; settings_history keeps every version so
-- orders can reference the exact rules that applied when they were placed.
-- -----------------------------------------------------------------------------
CREATE TABLE settings (
  key         text PRIMARY KEY CHECK (key ~ '^[a-z_]+(\.[a-z_]+)+$'),
  value       jsonb NOT NULL,
  value_type  setting_value_type NOT NULL,
  min_value   numeric,
  max_value   numeric,
  category    text NOT NULL,
  description text NOT NULL,
  is_public   boolean NOT NULL DEFAULT false,   -- readable by the mobile apps
  version     integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (min_value IS NULL OR max_value IS NULL OR min_value <= max_value),
  -- CASE (not OR) guarantees the numeric cast only runs on numeric values.
  CONSTRAINT settings_value_matches_type CHECK (
    CASE value_type
      WHEN 'BOOLEAN' THEN jsonb_typeof(value) = 'boolean'
      WHEN 'STRING'  THEN jsonb_typeof(value) = 'string'
      WHEN 'JSON'    THEN jsonb_typeof(value) IN ('object', 'array')
      ELSE CASE
        WHEN jsonb_typeof(value) <> 'number' THEN false
        ELSE (min_value IS NULL OR (value #>> '{}')::numeric >= min_value)
         AND (max_value IS NULL OR (value #>> '{}')::numeric <= max_value)
         AND (value_type <> 'INTEGER' OR (value #>> '{}')::numeric = trunc((value #>> '{}')::numeric))
      END
    END
  )
);

CREATE TABLE settings_history (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  setting_key text NOT NULL REFERENCES settings (key) ON DELETE RESTRICT,
  version     integer NOT NULL,
  old_value   jsonb,
  new_value   jsonb NOT NULL,
  changed_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  reason      text,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (setting_key, version)
);
SELECT make_append_only('settings_history');

-- Every change to a setting's value is recorded automatically, so history cannot be skipped.
CREATE FUNCTION settings_track_history() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO settings_history (setting_key, version, old_value, new_value, changed_by, reason)
    VALUES (NEW.key, NEW.version, NULL, NEW.value, NEW.updated_by, 'initial value');
    RETURN NEW;
  END IF;

  IF NEW.value IS DISTINCT FROM OLD.value THEN
    NEW.version := OLD.version + 1;
    NEW.updated_at := now();
    INSERT INTO settings_history (setting_key, version, old_value, new_value, changed_by, reason)
    VALUES (NEW.key, NEW.version, OLD.value, NEW.value, NEW.updated_by,
            current_setting('africart.change_reason', true));
  ELSE
    NEW.version := OLD.version;   -- metadata-only edits (description, limits) keep the version
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER settings_history_insert AFTER INSERT ON settings
  FOR EACH ROW EXECUTE FUNCTION settings_track_history();
CREATE TRIGGER settings_history_update BEFORE UPDATE ON settings
  FOR EACH ROW EXECUTE FUNCTION settings_track_history();

-- -----------------------------------------------------------------------------
-- Audit log: who did what, to what, when, from where. Append-only and
-- hash-chained: each row stores the hash of the previous row, so deleting or
-- editing a row (even directly in the database) breaks verify_audit_chain().
-- -----------------------------------------------------------------------------
CREATE TABLE audit_logs (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_user_id  uuid REFERENCES users (id) ON DELETE RESTRICT,   -- NULL = system
  actor_name     text NOT NULL,                                    -- snapshot at the time
  actor_role     text NOT NULL,
  action         text NOT NULL CHECK (action ~ '^[A-Z][A-Z_]+$'),
  target_type    text NOT NULL,
  target_id      text,
  target_label   text,
  previous_value jsonb,
  new_value      jsonb,
  reason         text,
  ip             inet,
  user_agent     text,
  request_id     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  prev_hash      text,
  row_hash       text NOT NULL
);
CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_user_id, created_at DESC);
CREATE INDEX audit_logs_target_idx ON audit_logs (target_type, target_id);
CREATE INDEX audit_logs_action_idx ON audit_logs (action, created_at DESC);
CREATE INDEX audit_logs_created_idx ON audit_logs (created_at DESC);

CREATE FUNCTION audit_row_hash(a audit_logs) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT encode(sha256(convert_to(concat_ws('|',
    coalesce(a.prev_hash, 'GENESIS'),
    a.id::text,
    coalesce(a.actor_user_id::text, 'SYSTEM'),
    a.actor_name, a.actor_role, a.action, a.target_type,
    coalesce(a.target_id, ''), coalesce(a.target_label, ''),
    coalesce(a.previous_value::text, ''), coalesce(a.new_value::text, ''),
    coalesce(a.reason, ''), coalesce(host(a.ip), ''), coalesce(a.request_id, ''),
    to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  ), 'UTF8')), 'hex')
$$;

CREATE FUNCTION audit_logs_chain() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Serialise writers so two concurrent inserts cannot both link to the same previous row.
  PERFORM pg_advisory_xact_lock(hashtext('africart.audit_logs.chain'));
  SELECT row_hash INTO NEW.prev_hash FROM audit_logs ORDER BY id DESC LIMIT 1;
  NEW.created_at := clock_timestamp();
  NEW.row_hash := audit_row_hash(NEW);
  RETURN NEW;
END
$$;

CREATE TRIGGER audit_logs_chain BEFORE INSERT ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_chain();
SELECT make_append_only('audit_logs');

-- Returns the first row whose hash or link is wrong, or no rows if the chain is intact.
CREATE FUNCTION verify_audit_chain()
RETURNS TABLE (broken_id bigint, problem text)
LANGUAGE sql STABLE AS $$
  WITH ordered AS (
    SELECT a, lag(a.row_hash) OVER (ORDER BY a.id) AS expected_prev
    FROM audit_logs a
  )
  SELECT (o.a).id,
         CASE WHEN (o.a).row_hash <> audit_row_hash(o.a) THEN 'row content does not match its hash'
              ELSE 'row is not linked to the previous row' END
  FROM ordered o
  WHERE (o.a).row_hash <> audit_row_hash(o.a)
     OR (o.a).prev_hash IS DISTINCT FROM o.expected_prev
  ORDER BY (o.a).id
  LIMIT 1
$$;

-- -----------------------------------------------------------------------------
-- Admin actions: operational record of admin work items (approvals,
-- reassignments, refunds). The tamper-evident record is audit_logs.
-- -----------------------------------------------------------------------------
CREATE TABLE admin_actions (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  admin_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  action_type   text NOT NULL,
  target_type   text NOT NULL,
  target_id     text NOT NULL,
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_log_id  bigint REFERENCES audit_logs (id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX admin_actions_admin_idx ON admin_actions (admin_user_id, created_at DESC);
CREATE INDEX admin_actions_target_idx ON admin_actions (target_type, target_id);

-- -----------------------------------------------------------------------------
CREATE TABLE suspensions (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  subject_type  suspension_subject NOT NULL,
  reason        text NOT NULL CHECK (char_length(btrim(reason)) >= 3),
  suspended_by  uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  starts_at     timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz,
  status        suspension_status NOT NULL DEFAULT 'ACTIVE',
  lifted_by     uuid REFERENCES users (id) ON DELETE RESTRICT,
  lifted_at     timestamptz,
  lift_reason   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at IS NULL OR expires_at > starts_at),
  CHECK (status <> 'LIFTED' OR (lifted_by IS NOT NULL AND lifted_at IS NOT NULL))
);
SELECT attach_updated_at('suspensions');
-- At most one active suspension per account per role.
CREATE UNIQUE INDEX suspensions_one_active ON suspensions (user_id, subject_type) WHERE status = 'ACTIVE';
CREATE INDEX suspensions_expiry_idx ON suspensions (expires_at) WHERE status = 'ACTIVE' AND expires_at IS NOT NULL;
