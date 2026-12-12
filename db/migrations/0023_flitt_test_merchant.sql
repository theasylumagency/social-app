-- Existing orders can only be checked with the public trial credentials.
ALTER TABLE sandbox_checkouts
  ADD COLUMN merchant_id text NOT NULL DEFAULT '1549901' CHECK (merchant_id ~ '^[0-9]{5,12}$'),
  ADD COLUMN save_card boolean NOT NULL DEFAULT false,
  ADD COLUMN token_box text,
  ADD COLUMN token_source text REFERENCES sandbox_checkouts(id),
  ADD COLUMN renewal_of text UNIQUE REFERENCES sandbox_checkouts(id),
  ADD COLUMN refund_requested_at timestamptz,
  ADD COLUMN refund_sent_at timestamptz,
  ADD COLUMN last_reconcile_at timestamptz;
CREATE INDEX sandbox_refunds_waiting ON sandbox_checkouts(refund_requested_at)
  WHERE refund_requested_at IS NOT NULL AND demo_refund_at IS NULL;
CREATE INDEX sandbox_renewals_due ON sandbox_checkouts(cycle_end)
  WHERE state='approved' AND demo_renew AND demo_refund_at IS NULL AND demo_expired_at IS NULL;

-- Keep receipts without card fields, callback bodies, signatures or tokens.
CREATE TABLE flitt_test_events (
  event_digest text PRIMARY KEY,
  category text NOT NULL CHECK (category IN ('callback','subscription','chargeback')),
  merchant_id text NOT NULL,
  order_id text NOT NULL,
  event_status text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  needs_review boolean NOT NULL DEFAULT false
);
CREATE INDEX flitt_event_order ON flitt_test_events(order_id);
-- Independent QA orders with no customer, workspace, or rights in the application.
CREATE TABLE flitt_test_checks (
  id text PRIMARY KEY,
  merchant_id text NOT NULL,
  pid text NOT NULL DEFAULT '',
  amount integer NOT NULL CHECK (amount=100),
  scenario text NOT NULL CHECK (scenario IN ('approve','decline','rebill')),
  created_at timestamptz NOT NULL DEFAULT now(),
  url text,
  receipt text NOT NULL DEFAULT 'created',
  callback_seen boolean NOT NULL DEFAULT false
);
ALTER TABLE flitt_test_checks ADD COLUMN batch_id uuid NOT NULL;
CREATE UNIQUE INDEX flitt_one_check ON flitt_test_checks(batch_id,scenario);
