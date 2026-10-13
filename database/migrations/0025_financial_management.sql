-- =============================================================================
-- 0025  Financial management: versioned pricing rules, corrections, adjustments
-- =============================================================================
-- 1. Pricing rules (vendor commission brackets, rider share, delivery formula,
--    service fee) become VERSIONS with an effective date. Checkout uses the
--    version in force at that moment and freezes it on the order; later versions
--    never change past orders.
-- 2. Corrections and wallet adjustments are requests that may need a second
--    Super Admin's approval. When applied they post NEW ledger journals linked to
--    the request; original entries are never changed (the ledger stays
--    append-only).
-- 3. Sensitive money actions need a recent password check (re-authentication).

-- ---- 1. Pricing rules ------------------------------------------------------------------------
CREATE TABLE pricing_rule_versions (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  version          integer NOT NULL UNIQUE CHECK (version > 0),
  config           jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  effective_from   timestamptz NOT NULL,
  reason           text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 5 AND 500),
  reference        text CHECK (char_length(reference) <= 100),
  restored_from    integer REFERENCES pricing_rule_versions (version) ON DELETE RESTRICT,
  created_by       uuid REFERENCES users (id) ON DELETE SET NULL,   -- NULL = installed by a migration
  created_at       timestamptz NOT NULL DEFAULT now(),
  -- A version that has not started yet can be cancelled (recorded, never deleted).
  cancelled_at     timestamptz,
  cancelled_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  cancel_reason    text,
  CHECK ((cancelled_at IS NULL) = (cancel_reason IS NULL))
);
CREATE INDEX pricing_rule_versions_effective_idx ON pricing_rule_versions (effective_from DESC) WHERE cancelled_at IS NULL;

-- Versions are append-only, except that a FUTURE version may be cancelled once.
CREATE FUNCTION pricing_rule_versions_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Pricing rule versions cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.cancelled_at IS NOT NULL
     OR OLD.effective_from <= now()
     OR NEW.cancelled_at IS NULL
     OR (to_jsonb(NEW) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason')
        IS DISTINCT FROM (to_jsonb(OLD) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason') THEN
    RAISE EXCEPTION 'Only a pricing version that has not started can be cancelled' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER pricing_rule_versions_guard BEFORE UPDATE OR DELETE ON pricing_rule_versions
  FOR EACH ROW EXECUTE FUNCTION pricing_rule_versions_guard();

-- Version 1: the rules used until now, copied from the settings in force (or the
-- shipped defaults on a fresh database, where the settings are seeded later).
WITH s AS (
  SELECT
    coalesce((SELECT (value #>> '{}')::int FROM settings WHERE key = 'commission.vendor_default_bps'), 1000) AS vendor_bps,
    coalesce((SELECT (value #>> '{}')::int FROM settings WHERE key = 'commission.rider_share_bps'), 8000) AS rider_bps,
    coalesce((SELECT (value #>> '{}')::int FROM settings WHERE key = 'delivery.fee.base_cents'), 10000) AS base,
    coalesce((SELECT (value #>> '{}')::int FROM settings WHERE key = 'delivery.fee.per_km_cents'), 3000) AS per_km,
    coalesce((SELECT (value #>> '{}')::int FROM settings WHERE key = 'delivery.fee.per_extra_stop_cents'), 5000) AS per_stop,
    coalesce((SELECT (value #>> '{}')::int FROM settings WHERE key = 'delivery.fee.min_cents'), 10000) AS min_fee,
    coalesce((SELECT (value #>> '{}')::int FROM settings WHERE key = 'delivery.fee.max_cents'), 150000) AS max_fee,
    coalesce((SELECT (value #>> '{}')::int FROM settings WHERE key = 'fees.service_fee_bps'), 0) AS svc_bps,
    coalesce((SELECT (value #>> '{}')::int FROM settings WHERE key = 'fees.service_fee_flat_cents'), 0) AS svc_flat
)
INSERT INTO pricing_rule_versions (version, config, effective_from, reason)
SELECT 1,
  jsonb_build_object(
    'vendorCommission', jsonb_build_object(
      'brackets', jsonb_build_array(jsonb_build_object('upToCents', NULL, 'bps', vendor_bps)),
      'categoryOverrides', true),
    'riderShareBps', rider_bps,
    'delivery', jsonb_build_object(
      'baseCents', base, 'includedKm', 0, 'perKmCents', per_km,
      'extraStopEnabled', true, 'perExtraStopCents', per_stop,
      'limitsEnabled', true, 'minCents', min_fee, 'maxCents', max_fee,
      'roundToCents', 100, 'rounding', 'NEAREST'),
    'serviceFee', jsonb_build_object('enabled', true, 'bps', svc_bps, 'flatCents', svc_flat)),
  '2020-01-01T00:00:00Z',
  'Rules in use before versioned pricing (copied from the platform settings).'
FROM s;

-- Version 2: the rules agreed on 2026-10-10, in force from this migration.
--   Vendor commission per shop part: 10% up to KSh 999, 8.7% above (a category's own rate still wins).
--   Rider: 80% of the delivery fee (AfriCart keeps 20%).
--   Delivery: KSh 60 covers the first 3 km, then KSh 18 per km; KSh 50 per extra shop;
--             KSh 60 minimum, KSh 1,500 maximum; rounded to the nearest KSh 10.
INSERT INTO pricing_rule_versions (version, config, effective_from, reason, reference)
SELECT 2,
  jsonb_build_object(
    'vendorCommission', jsonb_build_object(
      'brackets', jsonb_build_array(
        jsonb_build_object('upToCents', 99900, 'bps', 1000),
        jsonb_build_object('upToCents', NULL, 'bps', 870)),
      'categoryOverrides', true),
    'riderShareBps', 8000,
    'delivery', jsonb_build_object(
      'baseCents', 6000, 'includedKm', 3, 'perKmCents', 1800,
      'extraStopEnabled', true, 'perExtraStopCents', 5000,
      'limitsEnabled', true, 'minCents', 6000, 'maxCents', 150000,
      'roundToCents', 1000, 'rounding', 'NEAREST'),
    'serviceFee', jsonb_build_object('enabled', (config #>> '{serviceFee,enabled}')::boolean,
                                      'bps', (config #>> '{serviceFee,bps}')::int,
                                      'flatCents', (config #>> '{serviceFee,flatCents}')::int)),
  now(),
  'Commission brackets (10% up to KSh 999, 8.7% above) and new delivery formula agreed by the owner.',
  'Owner decision 2026-10-10'
FROM pricing_rule_versions WHERE version = 1;

-- Which pricing version priced each order (older orders: none, their snapshot holds the settings).
ALTER TABLE orders ADD COLUMN pricing_version integer REFERENCES pricing_rule_versions (version) ON DELETE RESTRICT;
ALTER TABLE commissions ADD COLUMN pricing_version integer REFERENCES pricing_rule_versions (version) ON DELETE RESTRICT;

-- The old money settings stay (their history is referenced by past commissions) but are retired.
UPDATE settings SET category = 'Retired'
 WHERE key IN ('commission.vendor_default_bps', 'commission.rider_share_bps', 'delivery.fee.base_cents',
               'delivery.fee.per_km_cents', 'delivery.fee.per_extra_stop_cents', 'delivery.fee.min_cents',
               'delivery.fee.max_cents', 'fees.service_fee_bps', 'fees.service_fee_flat_cents');

-- ---- 2. Corrections and adjustments ----------------------------------------------------------
CREATE SEQUENCE financial_adjustment_seq;

CREATE TABLE financial_adjustments (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  reference          text NOT NULL UNIQUE,              -- ADJ-000123, shown to admins
  kind               text NOT NULL CHECK (kind IN (
                       'VENDOR_COMMISSION',     -- a shop part's commission (and so its payable) was wrong
                       'RIDER_EARNING',         -- a delivery's rider earning (and AfriCart's share) was wrong
                       'DUPLICATE_JOURNAL',     -- an internal ledger journal was recorded twice: reverse it
                       'PENDING_SETTLEMENT',    -- a delivered, paid order was never settled: settle it
                       'CUSTOMER_REFUND',       -- the customer was overcharged (e.g. delivery fee): refund via M-Pesa
                       'PAYMENT_RECONCILIATION',-- status / reference differs from M-Pesa: ask M-Pesa and record
                       'WALLET_ADJUSTMENT')),   -- credit or debit a vendor or rider wallet
  category           text NOT NULL CHECK (char_length(category) BETWEEN 3 AND 60),
  order_id           uuid REFERENCES orders (id) ON DELETE RESTRICT,
  target_id          uuid,                               -- order part, delivery, journal, payment or wallet
  details            jsonb NOT NULL,                     -- original, proposed, difference, resulting balances
  amount_cents       bigint NOT NULL CHECK (amount_cents >= 0),   -- size of the money movement (for approval rules)
  reason             text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 10 AND 1000),
  evidence_reference text CHECK (char_length(evidence_reference) <= 200),
  evidence_key       text,                               -- optional uploaded file (private storage)
  status             text NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'REJECTED', 'COMPLETED', 'FAILED', 'CANCELLED')),
  approval_required  boolean NOT NULL,
  approval_reason    text,
  requested_by       uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  requested_at       timestamptz NOT NULL DEFAULT now(),
  decided_by         uuid REFERENCES users (id) ON DELETE RESTRICT,
  decided_at         timestamptz,
  decision_note      text,
  applied_journal_id uuid,
  refund_id          uuid REFERENCES refunds (id) ON DELETE RESTRICT,
  result             jsonb,                              -- what happened (balances after, provider answer, error)
  completed_at       timestamptz,
  idempotency_key    text NOT NULL,
  UNIQUE (requested_by, idempotency_key),
  CHECK (decided_by IS NULL OR decided_by <> requested_by)   -- nobody approves their own request
);
CREATE INDEX financial_adjustments_status_idx ON financial_adjustments (status, requested_at DESC);
CREATE INDEX financial_adjustments_order_idx ON financial_adjustments (order_id);
CREATE INDEX financial_adjustments_target_idx ON financial_adjustments (target_id);
-- Only one open request per thing being corrected (no conflicting approvals).
CREATE UNIQUE INDEX financial_adjustments_one_pending ON financial_adjustments (kind, target_id)
  WHERE status = 'PENDING_APPROVAL';

-- History cannot be rewritten: only the decision / outcome columns may change, and
-- a finished request never changes again.
CREATE FUNCTION financial_adjustments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Financial adjustments cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'PENDING_APPROVAL' THEN
    RAISE EXCEPTION 'Adjustment % is final', OLD.reference USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'decided_by', 'decided_at', 'decision_note', 'applied_journal_id',
                           'refund_id', 'result', 'completed_at'])
     IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['status', 'decided_by', 'decided_at', 'decision_note', 'applied_journal_id',
                           'refund_id', 'result', 'completed_at']) THEN
    RAISE EXCEPTION 'Only the decision and outcome of an adjustment can be recorded' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER financial_adjustments_guard BEFORE UPDATE OR DELETE ON financial_adjustments
  FOR EACH ROW EXECUTE FUNCTION financial_adjustments_guard();

-- Ledger lines posted by an adjustment point back to it.
ALTER TABLE transactions ADD COLUMN adjustment_id uuid REFERENCES financial_adjustments (id) ON DELETE RESTRICT;
CREATE INDEX transactions_adjustment_idx ON transactions (adjustment_id) WHERE adjustment_id IS NOT NULL;

-- ---- 3. Re-authentication and permissions -------------------------------------------------
ALTER TABLE user_sessions ADD COLUMN reauthenticated_at timestamptz;

INSERT INTO permissions (code, area, description) VALUES
  ('finance.view',    'Finance', 'View financial transactions, analytics and pricing rules'),
  ('finance.correct', 'Finance', 'Request transaction corrections and wallet adjustments'),
  ('finance.approve', 'Finance', 'Approve or reject corrections and adjustments requested by another admin'),
  ('finance.audit',   'Finance', 'View and export the financial audit history')
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code LIKE 'finance.%' WHERE r.code = 'SUPER_ADMIN'
ON CONFLICT DO NOTHING;
-- Money controls are Super Admin only: remove them from any other role.
DELETE FROM role_permissions rp USING roles r, permissions p
 WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.code <> 'SUPER_ADMIN'
   AND (p.code LIKE 'finance.%' OR p.code = 'commissions.edit');
