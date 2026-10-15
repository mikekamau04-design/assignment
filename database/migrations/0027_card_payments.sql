-- =============================================================================
-- 0027  Card payments (Visa, Mastercard) through Flutterwave, next to M-Pesa
-- =============================================================================
-- The card is typed on Flutterwave's own secure page: AfriCart never sees or
-- stores card numbers. Only the brand and last four digits are kept (to show
-- "Visa •••• 4242" on receipts), which card rules allow.
--
-- Decisions (2026-10-13):
--   * AfriCart absorbs the card fee: the customer pays the same total by card or
--     M-Pesa. The fee is booked on the PAYMENT_FEES account (AfriCart's expense).
--   * Refunds of card payments go back to the same card (Flutterwave refund API).
--
-- Money flow for a card payment of X with fee F:
--   PAYMENT_CLEARING -> ORDER_ESCROW      X  (as for M-Pesa: the order's money is held in full)
--   PAYMENT_FEES     -> PAYMENT_CLEARING  F  (Flutterwave keeps F; AfriCart bears it)

ALTER TYPE payment_provider ADD VALUE IF NOT EXISTS 'FLUTTERWAVE';
-- Money that arrived for an order already paid another way (e.g. a card page paid
-- after the customer switched to M-Pesa). It is refunded in full automatically.
ALTER TYPE payment_status ADD VALUE IF NOT EXISTS 'DUPLICATE';

ALTER TABLE payments
  ALTER COLUMN phone_e164 DROP NOT NULL,
  ADD CONSTRAINT payments_method_check CHECK (method IN ('STK_PUSH', 'CARD')),
  ADD CONSTRAINT payments_mpesa_phone CHECK (method <> 'STK_PUSH' OR phone_e164 IS NOT NULL),
  -- Flutterwave's own id for the charge, needed to refund it.
  ADD COLUMN provider_transaction_id text UNIQUE,
  ADD COLUMN checkout_url text,
  ADD COLUMN card_brand text,
  ADD COLUMN card_last4 char(4) CHECK (card_last4 ~ '^[0-9]{4}$'),
  ADD COLUMN fee_cents bigint CHECK (fee_cents >= 0),
  -- Money and receipt are required for a duplicate too.
  ADD CONSTRAINT payments_duplicate_receipt CHECK (status::text <> 'DUPLICATE' OR provider_receipt IS NOT NULL);

-- Where a refund is paid: M-Pesa (B2C to the phone) or back to the card.
ALTER TABLE refunds ADD COLUMN method text NOT NULL DEFAULT 'MPESA' CHECK (method IN ('MPESA', 'CARD'));
UPDATE refunds SET method = 'MPESA';

-- Every way of creating a refund (automatic, admin, finance corrections) pays it the
-- way the customer paid: set from the payment, never chosen by the caller.
CREATE FUNCTION refunds_method_from_payment() RETURNS trigger AS $$
BEGIN
  NEW.method := CASE (SELECT method FROM payments WHERE id = NEW.payment_id) WHEN 'CARD' THEN 'CARD' ELSE 'MPESA' END;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER refunds_method BEFORE INSERT ON refunds FOR EACH ROW EXECUTE FUNCTION refunds_method_from_payment();

-- Card checkout (including the bank's 3-D Secure check) takes longer than an M-Pesa PIN.
INSERT INTO settings (key, value, value_type, min_value, max_value, category, description, is_public)
VALUES ('payments.card_window_seconds', '600'::jsonb, 'INTEGER', 120, 1800, 'Payments',
        'After the card payment page is opened, the order is held at least this long so the customer can finish paying.', false)
ON CONFLICT (key) DO NOTHING;
