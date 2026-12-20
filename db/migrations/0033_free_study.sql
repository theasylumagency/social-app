-- A reservation is not a subscription. The published result and its brand are
-- committed together, independently of payment and publication authority.
CREATE TABLE free_studies (
  owner_id text PRIMARY KEY REFERENCES auth_user(id) ON DELETE CASCADE,
  workspace_id text NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE,
  brand_id text UNIQUE REFERENCES brands(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('running','ready','failed')),
  input jsonb NOT NULL CHECK (jsonb_typeof(input)='object'),
  result jsonb CHECK (jsonb_typeof(result)='object'),
  error text NOT NULL DEFAULT '' CHECK (error IN ('','unavailable','insufficient','busy','technical')),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  attempt_id uuid NOT NULL,
  attempts integer NOT NULL DEFAULT 1 CHECK(attempts>0),
  lease_until timestamptz,
  duration_ms integer CHECK(duration_ms>=0),
  CHECK ((status='running')=(lease_until IS NOT NULL)),
  CHECK ((status='ready')=(result IS NOT NULL)),
  CHECK ((status='ready')=(completed_at IS NOT NULL)),
  CHECK ((status='failed')=(error<>''))
);
CREATE INDEX free_study_created ON free_studies(created_at DESC);
