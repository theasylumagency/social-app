-- One durable ledger. The generation reservation survives month boundaries, and a
-- sandbox purchase can never be spent as if settled through a live merchant.
ALTER TABLE visual_credit_ledger
  ADD COLUMN fund text NOT NULL DEFAULT 'purchase' CHECK(fund IN ('purchase','sandbox','allowance','demo')),
  ADD COLUMN allowance_start timestamptz,
  ADD CONSTRAINT visual_ledger_period CHECK((fund='allowance')=(allowance_start IS NOT NULL));
ALTER TABLE visual_generations
  ADD COLUMN sandbox_order boolean,
  ADD COLUMN credit_fund text NOT NULL DEFAULT 'purchase' CHECK(credit_fund IN ('purchase','sandbox','allowance','demo')),
  ADD COLUMN allowance_start timestamptz,
  ADD CONSTRAINT visual_reservation_period CHECK((credit_fund='allowance')=(allowance_start IS NOT NULL));

-- Preserve historical rows, assigning past debits to demo credits first. No
-- legacy grant becomes a permanent purchase, or stacks with the first refill.
UPDATE visual_credit_ledger SET fund='demo' WHERE reason IN ('demo_seed','subscription_allowance');
WITH history AS (
  SELECT id,workspace_id,created_at,delta,sum(CASE WHEN fund='demo' OR delta<0 THEN delta ELSE 0 END)
     OVER (PARTITION BY workspace_id ORDER BY created_at,delta DESC,id) AS provisional
    FROM visual_credit_ledger
), available AS (
  SELECT id, provisional - least(0,min(provisional) OVER (
    PARTITION BY workspace_id ORDER BY created_at,delta DESC,id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
  )) AS after_demo FROM history
)
UPDATE visual_credit_ledger l SET fund='demo' FROM available a
  WHERE l.id=a.id AND l.delta<0 AND a.after_demo>=0;
-- An old manual correction may straddle both sources. Two immutable
-- compensating rows preserve the recorded total without a negative bucket.
WITH split AS (
  SELECT workspace_id, -sum(delta) AS n FROM visual_credit_ledger WHERE fund='purchase'
  GROUP BY workspace_id HAVING sum(delta)<0
)
INSERT INTO visual_credit_ledger(id,workspace_id,delta,reason,grant_key,fund)
 SELECT gen_random_uuid(),workspace_id,(CASE WHEN k='demo' THEN -n ELSE n END)::integer,
   'manual_adjustment','wallet:legacy-adjust:'||k,k
 FROM split CROSS JOIN (VALUES('demo'),('purchase')) AS funds(k);
UPDATE visual_generations g SET credit_fund='demo' FROM visual_credit_ledger l
  WHERE g.id=l.generation_id AND l.fund='demo';
WITH pending AS (
  SELECT id, workspace_id, row_number() OVER (PARTITION BY workspace_id ORDER BY created_at,id) AS position
  FROM visual_generations WHERE status='pending'
), available AS (
  SELECT workspace_id,sum(delta) AS n FROM visual_credit_ledger WHERE fund='demo' GROUP BY workspace_id
)
UPDATE visual_generations g SET credit_fund='demo' FROM pending p JOIN available a USING(workspace_id)
  WHERE g.id=p.id AND p.position<=a.n;
CREATE INDEX visual_wallet_history ON visual_credit_ledger(workspace_id,created_at DESC,id DESC);
