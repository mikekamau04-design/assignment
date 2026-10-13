-- =============================================================================
-- 0024  Support chat
-- =============================================================================
-- Customers, sellers and riders write to AfriCart support from their app; admins
-- with support.manage answer from the dashboard's Support inbox. Each
-- conversation belongs to one person in one app.

CREATE TABLE support_conversations (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id            uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  app                app_client NOT NULL CHECK (app <> 'ADMIN'),
  topic              text NOT NULL CHECK (topic IN ('ORDER', 'PAYMENT', 'DELIVERY', 'ACCOUNT', 'SHOP', 'OTHER')),
  subject            text NOT NULL CHECK (char_length(btrim(subject)) BETWEEN 3 AND 120),
  status             text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED')),
  assigned_admin_id  uuid REFERENCES users (id) ON DELETE SET NULL,
  user_last_read_at  timestamptz NOT NULL DEFAULT now(),
  admin_last_read_at timestamptz,
  last_message_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX support_conversations_user_idx ON support_conversations (user_id, app, last_message_at DESC);
CREATE INDEX support_conversations_inbox_idx ON support_conversations (status, last_message_at DESC);

CREATE TABLE support_messages (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  conversation_id uuid NOT NULL REFERENCES support_conversations (id) ON DELETE CASCADE,
  sender          text NOT NULL CHECK (sender IN ('USER', 'SUPPORT')),
  sender_user_id  uuid REFERENCES users (id) ON DELETE SET NULL,
  body            text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX support_messages_conversation_idx ON support_messages (conversation_id, created_at);

-- The new permission. Seeds give it to Admin on a fresh database; on an existing
-- one, Admin and Super Admin get it here once (a Super Admin can remove it later).
INSERT INTO permissions (code, area, description)
VALUES ('support.manage', 'Support', 'Read and answer support conversations')
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'support.manage'
 WHERE r.code IN ('ADMIN', 'SUPER_ADMIN')
ON CONFLICT DO NOTHING;
