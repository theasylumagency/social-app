-- Test credit orders deliberately never appear in billing_access or paid revenue.
CREATE TABLE sandbox_credit_settings (
  workspace_id text PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  merchant_id text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  threshold integer NOT NULL CHECK (threshold BETWEEN 0 AND 100000),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  unit_price integer NOT NULL CHECK (unit_price > 0),
  monthly_limit integer NOT NULL CHECK (monthly_limit BETWEEN 1 AND 100000000),
  revision uuid NOT NULL,
  membership_id text,
  source_id text,
  token_box text,
  issue text,
  changed_at timestamptz NOT NULL DEFAULT now(),
  CHECK (merchant_id <> 'pilot' OR (source_id IS NULL AND token_box IS NULL)),
  CHECK (NOT enabled OR (membership_id IS NOT NULL AND
    (merchant_id = 'pilot' OR (source_id IS NOT NULL AND token_box IS NOT NULL)))),
  CHECK (monthly_limit >= unit_price * quantity)
);
CREATE TABLE sandbox_credit_orders (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  merchant_id text NOT NULL,
  request_id uuid NOT NULL,
  automatic boolean NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  unit_price integer NOT NULL CHECK (unit_price > 0),
  amount integer NOT NULL CHECK (amount = unit_price * quantity),
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL CHECK (period_end > period_start),
  revision uuid,
  state text NOT NULL CHECK (state IN ('queued','created','processing','approved','declined','expired','reversed','cancelled')),
  pid text NOT NULL DEFAULT '',
  url text,
  save_card boolean NOT NULL DEFAULT false,
  token_box text,
  created_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz,
  claimed_at timestamptz,
  UNIQUE (workspace_id,automatic,request_id),
  CHECK (automatic = (revision IS NOT NULL)),
  CHECK (NOT automatic OR NOT save_card),
  CHECK (merchant_id <> 'pilot' OR
    (state='approved' AND NOT save_card AND token_box IS NULL AND url IS NULL AND pid=''))
);
CREATE UNIQUE INDEX sandbox_credit_inflight ON sandbox_credit_orders(workspace_id)
  WHERE state IN ('queued','created','processing');
CREATE INDEX sandbox_credit_orders_history ON sandbox_credit_orders(workspace_id,created_at DESC);
CREATE INDEX sandbox_credit_poll ON sandbox_credit_orders(checked_at NULLS FIRST)
  WHERE state IN ('created','processing','queued');
