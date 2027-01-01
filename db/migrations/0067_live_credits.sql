-- One-time credit purchases. A live order never stores a card or changes the plan.
CREATE TABLE live_credit_orders (
  id uuid PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id),
  owner_id text NOT NULL REFERENCES auth_user(id),
  request_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{0,31}$'),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  unit_price integer NOT NULL CHECK (unit_price > 0),
  amount integer NOT NULL CHECK (amount = unit_price * quantity),
  created_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','declined','refunded','review')),
  claimed_at timestamptz,
  order_id text,
  checkout_url text,
  checked_at timestamptz,
  credited_at timestamptz,
  refunded_at timestamptz,
  UNIQUE (workspace_id,request_id),
  UNIQUE (provider,order_id),
  CHECK (state='pending' OR order_id IS NOT NULL),
  CHECK (checkout_url IS NULL OR (state='pending' AND order_id IS NOT NULL)),
  CHECK (state<>'approved' OR credited_at IS NOT NULL),
  CHECK (state<>'refunded' OR refunded_at IS NOT NULL)
);
CREATE UNIQUE INDEX live_credit_inflight ON live_credit_orders(workspace_id) WHERE state='pending';
CREATE INDEX live_credit_history ON live_credit_orders(workspace_id,created_at DESC);
