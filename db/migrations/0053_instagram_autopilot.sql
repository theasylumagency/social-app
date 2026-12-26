-- No account is enrolled on migration, on first tick, or on reconnect.
CREATE TABLE ig_autopilot (
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  mode text NOT NULL DEFAULT 'manual' CHECK(mode IN ('manual','weekly','auto')),
  email boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 0,
  since timestamptz NOT NULL DEFAULT clock_timestamp(),
  heartbeat_at timestamptz,
  bound_at timestamptz,
  destination_id text,
  PRIMARY KEY(owner_id,brand_id),
  CHECK((mode='manual')=(bound_at IS NULL)),
  CHECK((mode='manual')=(destination_id IS NULL))
);
CREATE TABLE ig_autopilot_items (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  brand_id text NOT NULL,
  source_run uuid NOT NULL,
  source_key text NOT NULL,
  version text NOT NULL,
  title text NOT NULL,
  due_at timestamptz NOT NULL,
  state text NOT NULL CHECK(state IN ('review','queued','held','sending','published','cancelled','unknown')),
  job_id uuid UNIQUE REFERENCES direct_channel_jobs(id) ON DELETE CASCADE,
  reason text,
  recheck_requested boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  acknowledged_at timestamptz,
  mail_claimed_at timestamptz,
  mail_failed boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(owner_id,brand_id,source_run,source_key),
  FOREIGN KEY(owner_id,brand_id) REFERENCES ig_autopilot(owner_id,brand_id) ON DELETE CASCADE,
  CHECK(job_id IS NOT NULL OR state IN ('held','cancelled')),
  CHECK(NOT recheck_requested OR (state='held' AND job_id IS NULL)),
  CHECK(state NOT IN ('held','unknown') OR reason IS NOT NULL)
);
CREATE INDEX ig_autopilot_queue ON ig_autopilot_items(owner_id,brand_id,state,due_at);
-- Stop a Meta fetch immediately if the user withdraws authority during preparation.
CREATE FUNCTION stop_ig_preparation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state IN ('held','cancelled') AND NEW.job_id IS NOT NULL THEN
    UPDATE direct_channel_jobs SET state='failed',updated_at=clock_timestamp()
      WHERE id=NEW.job_id AND state IN ('preparing','waiting');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER stop_ig_preparation AFTER UPDATE OF state ON ig_autopilot_items
  FOR EACH ROW EXECUTE FUNCTION stop_ig_preparation();

CREATE FUNCTION stop_ig_delegation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE ig_autopilot SET mode='manual',bound_at=NULL,destination_id=NULL,revision=revision+1
    WHERE owner_id=OLD.owner_id AND brand_id=OLD.brand_id;
  UPDATE ig_autopilot_items SET state='held',updated_at=clock_timestamp(),
    reason='Instagram-ის კავშირი შეიცვალა. გადაამოწმე ანგარიში და ხელახლა აირჩიე რეჟიმი.'
    WHERE owner_id=OLD.owner_id AND brand_id=OLD.brand_id AND state IN ('queued','review');
  RETURN NULL;
END $$;
CREATE TRIGGER stop_ig_delegation AFTER DELETE OR UPDATE ON ig_trial_connections
  FOR EACH ROW EXECUTE FUNCTION stop_ig_delegation();
