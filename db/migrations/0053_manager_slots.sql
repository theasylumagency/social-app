-- Keep historical and personal receipts immutable. The base is in GEL per
-- month even on an annual contract, and excludes additional brand slots.
ALTER TABLE sandbox_checkouts
  ADD COLUMN manager_extra smallint NOT NULL DEFAULT 0 CHECK (manager_extra BETWEEN 0 AND 6),
  ADD COLUMN next_manager_extra smallint CHECK (next_manager_extra BETWEEN 0 AND 6),
  ADD COLUMN manager_base integer CHECK (manager_base > 0),
  ADD CONSTRAINT manager_extra_access CHECK (manager_extra=0 OR coalesce(access_plan,plan)='studio'),
  ADD CONSTRAINT manager_extra_next CHECK (next_manager_extra IS NULL OR
    (next_plan IS NOT NULL AND next_plan='studio' AND next_period IS NOT NULL));

-- The cardless pilot keeps a stable checkout and wallet anchor. Every
-- increase records the accepted amount alongside the original receipt.
CREATE TABLE sandbox_manager_changes (
  checkout_id text NOT NULL REFERENCES sandbox_checkouts(id),
  cycle_start timestamptz NOT NULL,
  cycle_end timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  old_limit smallint NOT NULL CHECK(old_limit BETWEEN 3 AND 9),
  new_limit smallint NOT NULL CHECK(new_limit BETWEEN 4 AND 10 AND new_limit>old_limit),
  days integer NOT NULL CHECK(days BETWEEN 1 AND 366),
  remaining integer NOT NULL CHECK(remaining BETWEEN 1 AND days),
  amount integer NOT NULL CHECK(amount>0),
  renew boolean NOT NULL,
  PRIMARY KEY(checkout_id,cycle_start,new_limit)
);
