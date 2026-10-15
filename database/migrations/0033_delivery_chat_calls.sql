-- =============================================================================
-- 0033  Rider <-> customer chat and masked calls (UPDATE-11)
-- =============================================================================
-- Owner's decision (2026-10-15): chat in the apps plus phone calls through a virtual
-- number, so neither the rider nor the customer sees the other's real number.
-- Open while a rider is assigned and for an hour after delivery.
--
-- A masked call: AfriCart's voice provider (Africa's Talking) rings the caller from
-- the virtual number; when they answer, it connects them to the other person, who
-- also sees the virtual number. Real numbers stay on AfriCart's side.

CREATE TABLE delivery_messages (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  delivery_id uuid NOT NULL REFERENCES deliveries (id) ON DELETE CASCADE,
  sender_role text NOT NULL CHECK (sender_role IN ('CUSTOMER', 'RIDER')),
  sender_id   uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  body        text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 1000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  read_at     timestamptz
);
CREATE INDEX delivery_messages_delivery_idx ON delivery_messages (delivery_id, created_at);

CREATE TABLE call_sessions (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  delivery_id         uuid NOT NULL REFERENCES deliveries (id) ON DELETE CASCADE,
  caller_role         text NOT NULL CHECK (caller_role IN ('CUSTOMER', 'RIDER')),
  caller_id           uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  callee_id           uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  provider            text NOT NULL,
  provider_session_id text UNIQUE,
  -- REQUESTED -> CALLING_YOU (the caller's phone rings) -> CONNECTED -> COMPLETED; or FAILED.
  status              text NOT NULL DEFAULT 'REQUESTED'
                      CHECK (status IN ('REQUESTED', 'CALLING_YOU', 'CONNECTED', 'COMPLETED', 'FAILED')),
  duration_seconds    integer CHECK (duration_seconds >= 0),
  failure_reason      text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  ended_at            timestamptz
);
CREATE INDEX call_sessions_delivery_idx ON call_sessions (delivery_id, created_at DESC);
