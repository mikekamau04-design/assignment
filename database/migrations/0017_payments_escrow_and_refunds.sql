-- =============================================================================
-- 0017  Payments: escrow, settlement and refund bookkeeping
-- =============================================================================
-- Money flow (all in the double-entry ledger):
--   customer pays         PAYMENT_CLEARING  -> ORDER_ESCROW        (held for the order)
--   order delivered       ORDER_ESCROW      -> vendor / rider wallets + PLATFORM_REVENUE
--   part refunded         ORDER_ESCROW      -> CUSTOMER_REFUNDS    (owed to the customer)
--   refund paid out       CUSTOMER_REFUNDS  -> PAYMENT_CLEARING    (money leaves via M-Pesa)
--   withdrawal paid out   vendor/rider      -> PAYMENT_CLEARING

ALTER TYPE wallet_owner_type ADD VALUE IF NOT EXISTS 'ORDER_ESCROW';

-- Set once the delivered order's money has been split; guards against settling twice.
ALTER TABLE orders ADD COLUMN settled_at timestamptz;

-- What a refund is for, so automatic refunds can never be created twice:
--   PART   one rejected/cancelled shop part (its items)
--   FEES   delivery + service fees of a fully cancelled order
--   MANUAL issued by an admin
ALTER TABLE refunds
  ADD COLUMN kind text NOT NULL DEFAULT 'MANUAL' CHECK (kind IN ('PART', 'FEES', 'MANUAL')),
  ADD COLUMN phone_e164 phone_ke;
CREATE UNIQUE INDEX refunds_one_per_part ON refunds (order_vendor_id) WHERE kind = 'PART';
CREATE UNIQUE INDEX refunds_fees_once ON refunds (payment_id) WHERE kind = 'FEES';
CREATE INDEX refunds_open_idx ON refunds (status, created_at) WHERE status IN ('PENDING', 'PROCESSING');

-- Payout bookkeeping for withdrawals and refunds paid by M-Pesa B2C.
ALTER TABLE withdrawals ADD COLUMN provider_conversation_id text UNIQUE;
ALTER TABLE refunds ADD COLUMN provider_conversation_id text UNIQUE;
CREATE INDEX withdrawals_open_idx ON withdrawals (status, created_at) WHERE status IN ('REQUESTED', 'APPROVED', 'PROCESSING');
