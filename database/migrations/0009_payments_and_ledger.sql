-- =============================================================================
-- 0009  Payments, refunds, wallets, double-entry ledger, commissions, withdrawals
-- =============================================================================
-- Every money movement is a balanced journal of `transactions` rows
-- (sum of debits = sum of credits), enforced by the database at commit.
-- Ledger rows are append-only: corrections are new reversing journals.
-- Wallet balance convention: balance = credits - debits.

CREATE TYPE payment_provider AS ENUM ('MPESA');
CREATE TYPE refund_status AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');
CREATE TYPE wallet_owner_type AS ENUM (
  'VENDOR', 'RIDER',                   -- money owed to a vendor / rider
  'PLATFORM_REVENUE',                  -- commissions and platform share of fees
  'PAYMENT_CLEARING',                  -- customer money received via the provider
  'PAYMENT_FEES',                      -- provider charges
  'CUSTOMER_REFUNDS');                 -- refunds owed / paid back to customers
CREATE TYPE ledger_direction AS ENUM ('DEBIT', 'CREDIT');
CREATE TYPE ledger_entry_type AS ENUM (
  'CUSTOMER_PAYMENT', 'VENDOR_EARNING', 'RIDER_EARNING', 'PLATFORM_COMMISSION',
  'PLATFORM_DELIVERY_SHARE', 'SERVICE_FEE', 'PAYMENT_CHARGE', 'REFUND', 'WITHDRAWAL', 'REVERSAL', 'ADJUSTMENT');
CREATE TYPE commission_kind AS ENUM ('VENDOR_COMMISSION', 'RIDER_SHARE', 'PLATFORM_DELIVERY_SHARE', 'SERVICE_FEE');
CREATE TYPE withdrawal_status AS ENUM ('REQUESTED', 'APPROVED', 'PROCESSING', 'PAID', 'FAILED', 'REJECTED');

-- -----------------------------------------------------------------------------
CREATE TABLE payments (
  id                           uuid PRIMARY KEY DEFAULT uuidv7(),
  order_id                     uuid NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
  provider                     payment_provider NOT NULL,
  method                       text NOT NULL DEFAULT 'STK_PUSH',
  amount_cents                 money_cents NOT NULL CHECK (amount_cents > 0),
  currency                     char(3) NOT NULL DEFAULT 'KES' CHECK (currency = 'KES'),
  status                       payment_status NOT NULL DEFAULT 'PENDING',
  phone_e164                   phone_ke NOT NULL,
  provider_request_id          text UNIQUE,        -- M-Pesa CheckoutRequestID
  provider_merchant_request_id text,
  provider_receipt             text UNIQUE,        -- M-Pesa receipt number, set only after verification
  provider_result_code         text,
  failure_reason               text,
  initiated_at                 timestamptz,
  confirmed_at                 timestamptz,
  failed_at                    timestamptz,
  last_checked_at              timestamptz,        -- reconciliation (STK query) bookkeeping
  created_at                   timestamptz NOT NULL DEFAULT now(),
  updated_at                   timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'SUCCESSFUL' OR (provider_receipt IS NOT NULL AND confirmed_at IS NOT NULL))
);
SELECT attach_updated_at('payments');
-- One successful payment per order, and one in-flight attempt at a time (no double STK push).
CREATE UNIQUE INDEX payments_one_success ON payments (order_id) WHERE status = 'SUCCESSFUL';
CREATE UNIQUE INDEX payments_one_in_flight ON payments (order_id) WHERE status IN ('PENDING', 'INITIATED');
CREATE INDEX payments_reconcile_idx ON payments (status, initiated_at) WHERE status = 'INITIATED';

-- Raw provider callbacks kept as evidence, whatever their content.
CREATE TABLE payment_callbacks (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider            payment_provider NOT NULL,
  provider_request_id text,
  payload             jsonb NOT NULL,
  source_ip           inet,
  received_at         timestamptz NOT NULL DEFAULT now(),
  processed_at        timestamptz,
  processing_error    text
);
CREATE INDEX payment_callbacks_request_idx ON payment_callbacks (provider_request_id);

CREATE TABLE refunds (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  payment_id         uuid NOT NULL REFERENCES payments (id) ON DELETE RESTRICT,
  order_vendor_id    uuid REFERENCES order_vendors (id) ON DELETE RESTRICT,   -- NULL = whole order
  amount_cents       money_cents NOT NULL CHECK (amount_cents > 0),
  reason             text NOT NULL,
  status             refund_status NOT NULL DEFAULT 'PENDING',
  provider_reference text UNIQUE,
  initiated_by       uuid REFERENCES users (id) ON DELETE RESTRICT,           -- NULL = system
  completed_at       timestamptz,
  failure_reason     text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
SELECT attach_updated_at('refunds');
CREATE INDEX refunds_payment_idx ON refunds (payment_id);

ALTER TABLE disputes
  ADD CONSTRAINT disputes_refund_fk FOREIGN KEY (refund_id) REFERENCES refunds (id) ON DELETE RESTRICT;

-- -----------------------------------------------------------------------------
-- Wallets (ledger accounts)
-- -----------------------------------------------------------------------------
CREATE TABLE wallets (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  owner_type    wallet_owner_type NOT NULL,
  owner_id      uuid REFERENCES users (id) ON DELETE RESTRICT,
  currency      char(3) NOT NULL DEFAULT 'KES' CHECK (currency = 'KES'),
  -- Cached balance maintained ONLY by the ledger trigger below.
  balance_cents bigint NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  -- Vendor / rider wallets have an owner; platform system accounts do not.
  CHECK ((owner_type IN ('VENDOR', 'RIDER')) = (owner_id IS NOT NULL)),
  UNIQUE NULLS NOT DISTINCT (owner_type, owner_id)
);
SELECT attach_updated_at('wallets');

CREATE TABLE withdrawals (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  wallet_id          uuid NOT NULL REFERENCES wallets (id) ON DELETE RESTRICT,
  amount_cents       money_cents NOT NULL CHECK (amount_cents > 0),
  phone_e164         phone_ke NOT NULL,
  status             withdrawal_status NOT NULL DEFAULT 'REQUESTED',
  provider_reference text UNIQUE,
  requested_by       uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  approved_by        uuid REFERENCES users (id) ON DELETE RESTRICT,
  approved_at        timestamptz,
  paid_at            timestamptz,
  failure_reason     text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
SELECT attach_updated_at('withdrawals');
CREATE INDEX withdrawals_wallet_idx ON withdrawals (wallet_id, created_at DESC);
CREATE INDEX withdrawals_status_idx ON withdrawals (status, created_at);

-- -----------------------------------------------------------------------------
-- The ledger
-- -----------------------------------------------------------------------------
CREATE TABLE transactions (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  journal_id      uuid NOT NULL,
  line_no         smallint NOT NULL CHECK (line_no >= 1),
  wallet_id       uuid NOT NULL REFERENCES wallets (id) ON DELETE RESTRICT,
  direction       ledger_direction NOT NULL,
  amount_cents    money_cents NOT NULL CHECK (amount_cents > 0),
  type            ledger_entry_type NOT NULL,
  reference       text NOT NULL,                 -- e.g. M-Pesa receipt or order number
  description     text,
  order_id        uuid REFERENCES orders (id) ON DELETE RESTRICT,
  order_vendor_id uuid REFERENCES order_vendors (id) ON DELETE RESTRICT,
  payment_id      uuid REFERENCES payments (id) ON DELETE RESTRICT,
  refund_id       uuid REFERENCES refunds (id) ON DELETE RESTRICT,
  withdrawal_id   uuid REFERENCES withdrawals (id) ON DELETE RESTRICT,
  reverses_id     uuid REFERENCES transactions (id) ON DELETE RESTRICT,
  created_by      uuid REFERENCES users (id) ON DELETE RESTRICT,   -- NULL = system
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (journal_id, line_no)
);
SELECT make_append_only('transactions');
CREATE INDEX transactions_wallet_idx ON transactions (wallet_id, created_at DESC);
CREATE INDEX transactions_order_idx ON transactions (order_id);
CREATE INDEX transactions_journal_idx ON transactions (journal_id);
CREATE INDEX transactions_type_idx ON transactions (type, created_at DESC);
CREATE INDEX transactions_reference_idx ON transactions (reference);

CREATE FUNCTION transactions_apply_to_wallet() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE wallets
     SET balance_cents = balance_cents + CASE NEW.direction WHEN 'CREDIT' THEN NEW.amount_cents
                                                           ELSE -NEW.amount_cents END
   WHERE id = NEW.wallet_id;
  RETURN NULL;
END
$$;
CREATE TRIGGER transactions_apply_to_wallet AFTER INSERT ON transactions
  FOR EACH ROW EXECUTE FUNCTION transactions_apply_to_wallet();

-- Checked at COMMIT, so a journal's lines can be inserted one by one inside a transaction.
CREATE FUNCTION transactions_assert_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  diff bigint;
BEGIN
  SELECT coalesce(sum(CASE direction WHEN 'DEBIT' THEN amount_cents ELSE -amount_cents END), 0)
    INTO diff
    FROM transactions
   WHERE journal_id = NEW.journal_id;
  IF diff <> 0 THEN
    RAISE EXCEPTION 'Ledger journal % is unbalanced by % cents', NEW.journal_id, diff
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER transactions_balanced AFTER INSERT ON transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION transactions_assert_balanced();

-- -----------------------------------------------------------------------------
-- Commissions: the rates and amounts applied to each order, frozen at the time.
-- -----------------------------------------------------------------------------
CREATE TABLE commissions (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  order_id            uuid NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
  order_vendor_id     uuid REFERENCES order_vendors (id) ON DELETE RESTRICT,
  delivery_id         uuid REFERENCES deliveries (id) ON DELETE RESTRICT,
  kind                commission_kind NOT NULL,
  base_cents          money_cents NOT NULL,
  rate_bps            rate_bps,
  amount_cents        money_cents NOT NULL,
  settings_history_id bigint REFERENCES settings_history (id) ON DELETE RESTRICT,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (amount_cents <= base_cents)
);
SELECT make_append_only('commissions');
CREATE INDEX commissions_order_idx ON commissions (order_id);
CREATE INDEX commissions_kind_idx ON commissions (kind, created_at DESC);

-- -----------------------------------------------------------------------------
-- Idempotency: replay the stored response when a client retries the same request.
-- -----------------------------------------------------------------------------
CREATE TABLE idempotency_keys (
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  endpoint     text NOT NULL,
  key          text NOT NULL CHECK (char_length(key) BETWEEN 8 AND 128),
  request_hash text NOT NULL,
  status_code  smallint,
  response     jsonb,
  locked_until timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, endpoint, key)
);
CREATE INDEX idempotency_keys_created_idx ON idempotency_keys (created_at);
