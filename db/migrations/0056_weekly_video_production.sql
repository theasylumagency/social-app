-- A new, explicit plan approval is the only source of work. No backfill.
-- An approved brief is separate from the single in-flight render per brand.
CREATE TABLE weekly_video_production (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  week_start date NOT NULL CHECK(extract(isodow FROM week_start)=1),
  due_date date NOT NULL CHECK(due_date BETWEEN week_start AND week_start+6),
  run_id uuid REFERENCES weekly_planning_runs(id) ON DELETE CASCADE,
  revision_id bigint REFERENCES cabinet_week_versions(id) ON DELETE CASCADE,
  CHECK(num_nonnulls(run_id,revision_id)=1),
  post_key text NOT NULL CHECK(post_key ~ '^p[1-9][0-9]*$'),
  fingerprint text NOT NULL,
  title text NOT NULL,
  concept text NOT NULL CHECK(length(concept) BETWEEN 1 AND 3000),
  goal text NOT NULL CHECK(length(goal)<=300),
  fallback text NOT NULL,
  format text NOT NULL CHECK(format IN ('reel','video','video_story')),
  credits integer NOT NULL CHECK(credits>0),
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','waiting','linked','expired','superseded')),
  job_id uuid UNIQUE REFERENCES reel_jobs(id),
  CHECK((state='linked')=(job_id IS NOT NULL)),
  renewal_at timestamptz,
  renewal_confirmed boolean NOT NULL DEFAULT false,
  check_after timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_id,brand_id,week_start,fingerprint)
);
CREATE INDEX weekly_video_pending ON weekly_video_production(owner_id,check_after,due_date)
  WHERE state IN ('pending','waiting');
