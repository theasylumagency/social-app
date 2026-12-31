-- Append one outcome per run. Only actual edits carry profile text or advance the revision.
CREATE TABLE IF NOT EXISTS public.unda_team_profile_events (
  run_id uuid PRIMARY KEY,
  owner_user_id text NOT NULL CHECK (owner_user_id <> '' AND owner_user_id !~ '[@[:space:]]'),
  member_id text NOT NULL CHECK (member_id IN (
    'materials','business','market','buyer','specialist','brand','independent','growth','strategy',
    'results','editor','creative','facebook','instagram','linkedin','photographer','illustrator',
    'writer','director','edit','art','camera','generation','sound','review'
  )),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expected_revision integer NOT NULL CHECK (expected_revision >= 0),
  revision integer NOT NULL CHECK (revision >= 0),
  decision text NOT NULL CHECK (decision IN ('edited','unchanged','rejected','conflict')),
  previous_name varchar(60),
  previous_skills varchar(400),
  name varchar(60),
  skills varchar(400),
  CHECK (
    (decision = 'edited' AND revision = expected_revision + 1
      AND previous_name IS NOT NULL AND previous_skills IS NOT NULL
      AND name IS NOT NULL AND skills IS NOT NULL
      AND (name <> previous_name OR skills <> previous_skills))
    OR
    (decision <> 'edited' AND (decision = 'conflict') = (revision <> expected_revision)
      AND previous_name IS NULL AND previous_skills IS NULL AND name IS NULL AND skills IS NULL)
  )
);
REVOKE ALL ON TABLE public.unda_team_profile_events FROM PUBLIC;

CREATE UNIQUE INDEX IF NOT EXISTS unda_team_profile_edits
  ON public.unda_team_profile_events (owner_user_id, member_id, revision DESC)
  WHERE decision = 'edited';
