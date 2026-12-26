-- Private films. A new plan, a render and an optional inspection each require
-- a separate owner action. No social publication input or wallet is created.
CREATE TABLE reel_profiles (
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  signature text NOT NULL DEFAULT '' CHECK(length(signature)<=600),
  voice text NOT NULL DEFAULT '' CHECK(length(voice)<=240),
  flow_voice text NOT NULL DEFAULT '' CHECK(length(flow_voice)<=60),
  PRIMARY KEY(owner_id,brand_id)
);
CREATE TABLE reel_jobs (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  UNIQUE(owner_id,request_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  concept text NOT NULL CHECK(length(concept) BETWEEN 1 AND 3000),
  goal text NOT NULL CHECK(length(goal)<=300),
  photo_id uuid REFERENCES visual_generations(id),
  -- Same-brand snapshot for an already-published reference, inserted only by the pilot CLI.
  reference_jpeg bytea CHECK (reference_jpeg IS NULL OR
    (photo_id IS NULL AND octet_length(reference_jpeg) BETWEEN 1 AND 4000000)),
  profile jsonb NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','directing','script','render','rendering','ready','failed','unknown')),
  direction jsonb, omni_prompt text, flow_prompt text,
  rendered_request_at timestamptz,
  failure text, audio boolean, seconds real,
  cost_usd numeric(20,9) CHECK(cost_usd>=0),
  inspection text CHECK(inspection IN ('queued','running','done','failed','unknown')),
  inspection_at timestamptz, inspection_note text,
  feedback text NOT NULL DEFAULT '' CHECK(length(feedback)<=1000),
  observation text NOT NULL DEFAULT '' CHECK(length(observation)<=1000),
  audience text NOT NULL DEFAULT '' CHECK(length(audience)<=1000),
  CHECK(state NOT IN ('script','render','rendering','ready') OR (direction IS NOT NULL AND omni_prompt IS NOT NULL)),
  CHECK(state NOT IN ('render','rendering','ready') OR rendered_request_at IS NOT NULL),
  CHECK(inspection IS NULL OR (state='ready' AND inspection_at IS NOT NULL)),
  CHECK(inspection IS DISTINCT FROM 'done' OR inspection_note IS NOT NULL)
);
CREATE UNIQUE INDEX reel_busy ON reel_jobs(owner_id,brand_id)
 WHERE state IN ('queued','directing','render','rendering') OR inspection IN ('queued','running');
CREATE INDEX reel_recent ON reel_jobs(owner_id,brand_id,created_at DESC);
CREATE TABLE reel_movies (
  job_id uuid PRIMARY KEY REFERENCES reel_jobs(id) ON DELETE CASCADE,
  content bytea NOT NULL CHECK(octet_length(content) BETWEEN 128 AND 50331648)
);
ALTER TABLE model_usage DROP CONSTRAINT model_usage_stage_check,
  ADD CONSTRAINT model_usage_stage_check CHECK(stage IN ('study','strategy','week','ideas','posts','notes','images','voice','site','videos')),
  ADD COLUMN invoice_usd numeric(20,9) CHECK(invoice_usd IS NULL OR
    (model IN ('gemini-omni-1.2-flash','gemini-3.5-flash-lite') AND stage='videos' AND metered AND invoice_usd>=0));
-- Raw counts only. This is a list-price estimate, not a provider invoice.
ALTER TABLE model_usage ADD COLUMN reel_meter jsonb;

-- The web process sees availability, never the Google credential.
CREATE TABLE reel_worker (
  owner_id text PRIMARY KEY REFERENCES auth_user(id) ON DELETE CASCADE,
  last_seen timestamptz NOT NULL DEFAULT now()
);
