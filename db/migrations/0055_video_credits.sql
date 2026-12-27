-- Reserve a clip against the same funds as images. No backfill: an existing
-- pilot job without a reservation keeps its original, uncharged terms.
CREATE TABLE reel_credit_reservations (
  job_id uuid NOT NULL REFERENCES reel_jobs(id) ON DELETE CASCADE,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  fund text NOT NULL CHECK (fund IN ('allowance','sandbox','purchase')),
  allowance_start timestamptz,
  credits integer NOT NULL CHECK (credits > 0),
  PRIMARY KEY (job_id,fund),
  CHECK ((fund='allowance')=(allowance_start IS NOT NULL))
);
CREATE INDEX reel_credit_workspace ON reel_credit_reservations(workspace_id);

-- Retain the immutable job identifier even if the private video is removed.
-- One successful clip may consume more than one fund, each at most once.
ALTER TABLE visual_credit_ledger
  ADD COLUMN video_job_id uuid,
  DROP CONSTRAINT visual_credit_ledger_reason_check,
  DROP CONSTRAINT visual_credit_ledger_check,
  ADD CONSTRAINT visual_credit_ledger_reason_check CHECK (reason IN (
    'demo_seed','subscription_allowance','credit_purchase','manual_adjustment','generation_success','video_success'
  )),
  ADD CONSTRAINT visual_credit_ledger_check CHECK (
    (reason='generation_success' AND delta=-1 AND generation_id IS NOT NULL AND video_job_id IS NULL AND grant_key IS NULL)
    OR (reason='video_success' AND delta<0 AND generation_id IS NULL AND video_job_id IS NOT NULL AND grant_key IS NULL
      AND fund IN ('allowance','sandbox','purchase'))
    OR (reason NOT IN ('generation_success','video_success') AND generation_id IS NULL AND video_job_id IS NULL
      AND grant_key IS NOT NULL AND (reason='manual_adjustment' OR delta>0))
  );
CREATE UNIQUE INDEX visual_credit_video_once ON visual_credit_ledger(video_job_id,fund) WHERE video_job_id IS NOT NULL;

-- Worker saves state and bytes in the same transaction. Debit only when the
-- file was actually stored. A failed insert rolls back the entire settlement.
CREATE FUNCTION settle_reel_credits() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM reel_credit_reservations WHERE job_id=NEW.job_id) THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1 FROM reel_credit_reservations r
    JOIN reel_jobs j ON j.id=r.job_id
    JOIN brands b ON b.id=j.brand_id
    JOIN workspaces w ON w.id=b.workspace_id
    WHERE r.job_id=NEW.job_id AND (j.state<>'ready' OR r.workspace_id<>w.id OR j.owner_id<>w.owner_user_id)
  ) THEN
    RAISE EXCEPTION 'Invalid video credit settlement';
  END IF;
  WITH charged AS (
    DELETE FROM reel_credit_reservations WHERE job_id=NEW.job_id
      RETURNING workspace_id,job_id,credits,fund,allowance_start
  )
  INSERT INTO visual_credit_ledger(id,workspace_id,video_job_id,delta,reason,fund,allowance_start)
    SELECT gen_random_uuid(),workspace_id,job_id,-credits,'video_success',fund,allowance_start FROM charged;
  RETURN NEW;
END;
$$;
CREATE TRIGGER settle_reel_credits AFTER INSERT ON reel_movies
  FOR EACH ROW EXECUTE FUNCTION settle_reel_credits();

-- Includes timeouts, unknown provider outcomes and superseded plans.
CREATE FUNCTION release_reel_credits() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM reel_credit_reservations WHERE job_id=NEW.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER release_reel_credits AFTER UPDATE OF state ON reel_jobs
  FOR EACH ROW WHEN (NEW.state IN ('failed','unknown')) EXECUTE FUNCTION release_reel_credits();
