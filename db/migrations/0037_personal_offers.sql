-- An invitation is not an order. Only one verified account may accept it.
CREATE TABLE personal_offers (
  id uuid PRIMARY KEY,
  code uuid UNIQUE NOT NULL,
  created_by text NOT NULL REFERENCES auth_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL CHECK(expires_at>created_at),
  email text CHECK(length(email) BETWEEN 3 AND 254),
  note text CHECK(length(note)<=500),
  plan text NOT NULL CHECK(plan IN ('solo','studio','agency')),
  amount integer NOT NULL CHECK(amount BETWEEN 0 AND 10000000),
  unit text NOT NULL CHECK(unit IN ('months','days')),
  duration integer NOT NULL CHECK(duration BETWEEN 1 AND CASE unit WHEN 'months' THEN 12 ELSE 365 END),
  status text NOT NULL DEFAULT 'open' CHECK(status IN
    ('open','claimed','approved','processing','active','rejected','revoked','refund_pending','refunded','review')),
  workspace_id text REFERENCES workspaces(id),
  claimed_email text,
  approved_by text REFERENCES auth_user(id),
  starts_at timestamptz,
  ends_at timestamptz,
  refund_requested_at timestamptz,
  refunded_at timestamptz,
  CHECK(status IN ('open','revoked') OR workspace_id IS NOT NULL),
  CHECK((starts_at IS NULL AND ends_at IS NULL) OR (starts_at IS NOT NULL AND ends_at IS NOT NULL AND ends_at>starts_at)),
  CHECK(status NOT IN ('active','refund_pending') OR starts_at IS NOT NULL),
  CHECK(starts_at IS NULL OR approved_by IS NOT NULL)
);
CREATE INDEX offers_workspace ON personal_offers(workspace_id,status);
CREATE INDEX offers_pending ON personal_offers(status,expires_at);
CREATE TABLE offer_payments (
  id uuid PRIMARY KEY,
  offer_id uuid NOT NULL REFERENCES personal_offers(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  order_id uuid UNIQUE,
  checkout_url text,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','declined','approved','refunded','partial','review')),
  checked_at timestamptz,
  refund_sent_at timestamptz,
  CHECK(state='pending' OR order_id IS NOT NULL)
);
CREATE UNIQUE INDEX offer_one_payment ON offer_payments(offer_id) WHERE state IN ('pending','approved','partial');
CREATE INDEX offer_payment_history ON offer_payments(offer_id,created_at DESC);
CREATE TABLE offer_events (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  offer_id uuid NOT NULL REFERENCES personal_offers(id),
  actor text,
  event text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- A read-only projection used by cabinet, admin and studio. No real order or
-- token can ever enter the Flitt test merchant's settlement or renewal queue.
CREATE VIEW billing_access AS
 SELECT id, workspace_id, plan, period, amount, state, created_at, checked_at,
   demo_expired_at, demo_refund_at, demo_renew, cycle_start, cycle_end, access_plan,
   access_period, next_plan,next_period,merchant_id,renewal_of,refund_requested_at,replaces
 FROM sandbox_checkouts s
 WHERE NOT (s.state='approved' AND s.demo_expired_at IS NULL AND s.demo_refund_at IS NULL
   AND EXISTS (SELECT 1 FROM personal_offers o WHERE o.workspace_id=s.workspace_id
      AND o.status IN ('active','refund_pending','review') AND o.starts_at<=now() AND o.ends_at>now()))
 UNION ALL
 SELECT 'offer-'||o.id, o.workspace_id, o.plan, t.period, o.amount,
    CASE WHEN o.status='refunded' THEN 'reversed' ELSE 'approved' END,
    o.starts_at, o.starts_at, CASE WHEN o.ends_at<=now() THEN o.ends_at END,
    o.refunded_at, false, o.starts_at, o.ends_at, o.plan, t.period, NULL,NULL,
    CASE WHEN o.amount=0 THEN 'grant' ELSE 'bog' END,NULL,o.refund_requested_at,NULL
 FROM personal_offers o CROSS JOIN LATERAL (
    SELECT CASE WHEN o.unit='months' AND o.duration=12 THEN 'year' ELSE 'month' END AS period) t
 WHERE o.starts_at IS NOT NULL AND o.status IN ('active','refund_pending','review','refunded');
