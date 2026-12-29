-- A live price belongs to a verified account AND its workspace. No public
-- request can enroll a user. A clean deployment has no assignments.
CREATE TABLE bog_plan_access (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  owner_id text NOT NULL REFERENCES auth_user(id),
  workspace_id text NOT NULL REFERENCES workspaces(id),
  divisor integer NOT NULL DEFAULT 100 CHECK (divisor IN (1, 100)),
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Store the approved list price separately from the settlement, both in
-- tetri. Historical invitations continue to have a NULL catalog_amount.
ALTER TABLE personal_offers
  ADD COLUMN catalog_amount integer,
  ADD COLUMN manager_extra smallint NOT NULL DEFAULT 0 CHECK (manager_extra BETWEEN 0 AND 6),
  ADD COLUMN parent_plan_id uuid REFERENCES personal_offers(id),
  ADD CONSTRAINT bog_plan_terms CHECK (
    (catalog_amount IS NULL AND manager_extra=0 AND parent_plan_id IS NULL)
    OR (catalog_amount IS NOT NULL AND catalog_amount > 0 AND amount > 0
      AND (amount=catalog_amount OR amount=round(catalog_amount::numeric/100))
      AND (plan='studio' OR manager_extra=0)
      AND workspace_id IS NOT NULL AND claimed_email IS NOT NULL
      AND unit='months' AND duration IN (1,12)
      AND (parent_plan_id IS NULL OR parent_plan_id<>id)));
CREATE UNIQUE INDEX bog_one_pending ON personal_offers(workspace_id)
  WHERE catalog_amount IS NOT NULL AND status='processing';
CREATE INDEX bog_plan_parent ON personal_offers(parent_plan_id) WHERE parent_plan_id IS NOT NULL;

-- A paid upgrade retains its original allowance period. Hide the predecessor
-- while its upgrade is effective. A fully refunded upgrade restores it.
CREATE OR REPLACE VIEW billing_access AS
 SELECT id, workspace_id, plan, period, amount, state, created_at, checked_at,
   demo_expired_at, demo_refund_at, demo_renew, cycle_start, cycle_end, access_plan,
   access_period, next_plan,next_period,merchant_id,renewal_of,refund_requested_at,replaces,s.manager_extra
 FROM sandbox_checkouts s
 WHERE NOT (s.state='approved' AND s.demo_expired_at IS NULL AND s.demo_refund_at IS NULL
   AND EXISTS (SELECT 1 FROM personal_offers o WHERE o.workspace_id=s.workspace_id
      AND o.status IN ('active','refund_pending','review') AND o.starts_at<=now() AND o.ends_at>now()))
 UNION ALL
 SELECT 'offer-'||o.id, o.workspace_id, o.plan, t.period, o.amount,
    CASE WHEN o.status='refunded' THEN 'reversed' ELSE 'approved' END,
    o.starts_at, o.starts_at, CASE WHEN o.ends_at<=now() THEN o.ends_at END,
    o.refunded_at, false, o.starts_at, o.ends_at, o.plan, t.period, NULL,NULL,
    CASE WHEN o.amount=0 THEN 'grant' ELSE 'bog' END,NULL,o.refund_requested_at,NULL,o.manager_extra
 FROM personal_offers o CROSS JOIN LATERAL (
    SELECT CASE WHEN o.unit='months' AND o.duration=12 THEN 'year' ELSE 'month' END AS period) t
 WHERE o.starts_at IS NOT NULL AND o.status IN ('active','refund_pending','review','refunded')
   AND NOT EXISTS (SELECT 1 FROM personal_offers child WHERE child.parent_plan_id=o.id
      AND child.workspace_id=o.workspace_id AND child.starts_at IS NOT NULL
      AND child.status IN ('active','refund_pending','review'));
