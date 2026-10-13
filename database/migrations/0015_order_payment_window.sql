-- =============================================================================
-- 0015  Order payment window
-- =============================================================================
-- An unpaid order holds stock only until payment_due_at; after that a background
-- job fails the order and releases the stock for other customers.

ALTER TABLE orders ADD COLUMN payment_due_at timestamptz;

CREATE INDEX orders_payment_due_idx ON orders (payment_due_at) WHERE status = 'PENDING_PAYMENT';
