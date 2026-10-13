-- =============================================================================
-- Seed 007  Theme presets and platform system wallets
-- =============================================================================

-- All presets pass WCAG AA contrast (text on background >= 4.5:1, white on button >= 4.5:1).
INSERT INTO theme_presets
  (name, primary_color, secondary_color, accent_color, button_color, text_color, background_color, is_default)
VALUES
  ('AfriCart Green', '#0F7B5F', '#E8F5F0', '#F5A623', '#0F7B5F', '#16211D', '#FFFFFF', true),
  ('Savannah Gold',  '#8A5A00', '#FFF4DC', '#D98E04', '#8A5A00', '#2B1D00', '#FFFDF7', false),
  ('Ocean Blue',     '#0B5CAD', '#E6F0FA', '#00A3C4', '#0B5CAD', '#0E1B2B', '#FFFFFF', false),
  ('Maasai Red',     '#B3261E', '#FDECEA', '#F2B705', '#B3261E', '#2A0F0D', '#FFFFFF', false),
  ('Charcoal',       '#2E3440', '#ECEFF4', '#88C0D0', '#2E3440', '#1B1F27', '#FFFFFF', false)
ON CONFLICT (name) DO NOTHING;

-- More presets (2026-10-10), all passing the readability checks (text 4.5:1, accent 3:1).
INSERT INTO theme_presets
  (name, primary_color, secondary_color, accent_color, button_color, text_color, background_color, is_default)
VALUES
  ('Lake Victoria Teal',  '#00695C', '#E0F2F1', '#C77700', '#00695C', '#102A27', '#FFFFFF', false),
  ('Jacaranda',           '#5E35B1', '#EDE7F6', '#C2185B', '#5E35B1', '#1E1433', '#FFFFFF', false),
  ('Tea Leaf',            '#33691E', '#F1F8E9', '#827717', '#33691E', '#1B2A12', '#FFFFFF', false),
  ('Coffee Bean',         '#5D4037', '#EFEBE9', '#A0522D', '#5D4037', '#2B1D18', '#FFFDF9', false),
  ('Coral Coast',         '#BF360C', '#FBE9E7', '#E65100', '#BF360C', '#2A120C', '#FFFFFF', false),
  ('Midnight Navy',       '#1A237E', '#E8EAF6', '#B8860B', '#1A237E', '#0D1033', '#FFFFFF', false),
  ('Flamingo Pink',       '#AD1457', '#FCE4EC', '#D81B60', '#AD1457', '#2A0A17', '#FFFFFF', false),
  ('Desert Sand',         '#6D4C41', '#FFF3E0', '#B26A00', '#6D4C41', '#2B1C14', '#FFFBF5', false),
  ('Kikoi Stripe',        '#0B5F49', '#F3EDE0', '#C4553A', '#0B5F49', '#16211D', '#FFFDF8', false),
  ('Mt Kenya Sky',        '#01579B', '#E1F5FE', '#0288D1', '#01579B', '#0A1F33', '#FFFFFF', false)
ON CONFLICT (name) DO NOTHING;

-- Platform ledger accounts (vendor and rider wallets are created when they register).
INSERT INTO wallets (owner_type, owner_id)
VALUES ('PLATFORM_REVENUE', NULL), ('PAYMENT_CLEARING', NULL), ('PAYMENT_FEES', NULL), ('CUSTOMER_REFUNDS', NULL),
       ('ORDER_ESCROW', NULL)
ON CONFLICT (owner_type, owner_id) DO NOTHING;
