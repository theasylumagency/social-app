-- One ledger for every paid model call. It keeps token counts and the stage of
-- work, never a prompt, an answer, an email address or a brand name. Deleting an
-- account or a brand clears the link and leaves the cost in the overall totals.
CREATE TABLE model_usage (
  id text PRIMARY KEY,
  occurred_at timestamptz NOT NULL,
  owner_id text REFERENCES auth_user(id) ON DELETE SET NULL,
  brand_id text REFERENCES brands(id) ON DELETE SET NULL,
  stage text NOT NULL CHECK (stage IN ('study','strategy','week','ideas','posts','notes','images','voice','site')),
  step text NOT NULL CHECK (length(step) BETWEEN 1 AND 160),
  model text NOT NULL CHECK (length(model) BETWEEN 1 AND 160),
  -- ok: accepted. rejected: paid for, then refused by our own checks. failed: no usable reply.
  outcome text NOT NULL CHECK (outcome IN ('ok','rejected','failed')),
  free_study boolean NOT NULL DEFAULT false,
  -- false: the provider returned no counts, for example after a timeout.
  metered boolean NOT NULL,
  input_tokens bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  cached_tokens bigint NOT NULL DEFAULT 0 CHECK (cached_tokens >= 0),
  cache_write_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  output_tokens bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  audio_seconds numeric CHECK (audio_seconds >= 0)
);
CREATE INDEX model_usage_time ON model_usage(occurred_at DESC);
CREATE INDEX model_usage_owner ON model_usage(owner_id, occurred_at DESC);
CREATE INDEX model_usage_brand ON model_usage(brand_id) WHERE brand_id IS NOT NULL;

CREATE FUNCTION model_token_count(value jsonb) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN jsonb_typeof(value)='number' AND (value#>>'{}')::numeric BETWEEN 0 AND 1000000000000
    THEN trunc((value#>>'{}')::numeric)::bigint ELSE 0 END
$$;

-- A transport failure is stored as one JSON object. Contract violations are plain sentences.
CREATE FUNCTION model_outcome(errors jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN coalesce(jsonb_typeof(errors),'')<>'array' OR jsonb_array_length(errors)=0 THEN 'ok'
    WHEN errors->>0 LIKE '{"kind":%' THEN 'failed' ELSE 'rejected' END
$$;

CREATE FUNCTION weekly_model_stage(step text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN step IN ('weekly_strategy','objective','focus','directions','adaptation','experiment','review') THEN 'week'
    WHEN step LIKE 'post\_%' OR step='contextual_post_revision' THEN 'posts'
    ELSE 'ideas' END
$$;

CREATE FUNCTION add_model_usage(run_id text, at timestamptz, owner text, brand text, parent text,
  stage_name text, step_name text, model_name text, tokens jsonb, errors jsonb) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO model_usage(id,occurred_at,owner_id,brand_id,stage,step,model,outcome,free_study,metered,
    input_tokens,cached_tokens,cache_write_tokens,output_tokens)
  VALUES (run_id, at, owner, brand, stage_name, left(coalesce(nullif(step_name,''),'unknown'),160),
    left(coalesce(nullif(model_name,''),'unknown'),160), model_outcome(errors),
    EXISTS (SELECT 1 FROM free_studies f WHERE f.owner_id=owner AND f.input#>>'{flow,id}'=parent),
    coalesce(jsonb_typeof(tokens->'input_tokens'),'')='number' OR coalesce(jsonb_typeof(tokens->'output_tokens'),'')='number',
    model_token_count(tokens->'input_tokens'),
    model_token_count(tokens#>'{input_tokens_details,cached_tokens}'),
    model_token_count(tokens#>'{input_tokens_details,cache_write_tokens}'),
    model_token_count(tokens->'output_tokens'))
  ON CONFLICT (id) DO NOTHING
$$;

-- The original audit rows stay the source. Accounting must never fail a paid
-- request, so any error here is a warning and the original insert proceeds.
CREATE FUNCTION copy_model_usage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner text; brand text;
BEGIN
  IF TG_TABLE_NAME='brand_discovery_model_runs' THEN
    SELECT owner_user_id,brand_id INTO owner,brand FROM brand_discovery_sessions WHERE id=NEW.session_id;
    PERFORM add_model_usage(NEW.id::text,NEW.created_at,owner,brand,NEW.session_id::text,'study',NEW.step,NEW.model,NEW.usage,NEW.validation_errors);
  ELSIF TG_TABLE_NAME='weekly_planning_model_runs' THEN
    SELECT owner_user_id,brand_id INTO owner,brand FROM weekly_planning_runs WHERE id=NEW.run_id;
    PERFORM add_model_usage(NEW.id::text,NEW.created_at,owner,brand,NEW.run_id::text,weekly_model_stage(NEW.step),NEW.step,NEW.model,NEW.usage,NEW.validation_errors);
  ELSIF TG_TABLE_NAME='social_strategy_model_runs' THEN
    SELECT owner_user_id,brand_id INTO owner,brand FROM social_strategies WHERE id=NEW.strategy_id;
    PERFORM add_model_usage(NEW.id,NEW.created_at,owner,brand,NEW.strategy_id::text,'strategy',NEW.payload->>'step',NEW.payload->>'model',NEW.payload->'usage',NEW.payload->'validationErrors');
  ELSIF TG_TABLE_NAME='contextual_note_model_runs' THEN
    SELECT owner_user_id,brand_id INTO owner,brand FROM contextual_notes WHERE id=NEW.note_id;
    PERFORM add_model_usage(NEW.id::text,NEW.created_at,owner,brand,NULL,'notes',NEW.payload->>'step',NEW.payload->>'model',NEW.payload->'usage',NEW.payload->'validationErrors');
  ELSIF TG_TABLE_NAME='visual_generations' THEN
    SELECT owner_user_id INTO owner FROM workspaces WHERE id=NEW.workspace_id;
    PERFORM add_model_usage(NEW.id::text,coalesce(NEW.completed_at,now()),owner,NEW.brand_id,NULL,'images','image_'||NEW.quality,NEW.model,NEW.metadata->'usage',
      CASE WHEN NEW.status='failed' THEN '["{\"kind\":\"image\"}"]'::jsonb ELSE '[]'::jsonb END);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'UNDA model usage was not recorded: %', SQLSTATE;
  RETURN NULL;
END $$;

CREATE TRIGGER model_usage_discovery AFTER INSERT ON brand_discovery_model_runs FOR EACH ROW EXECUTE FUNCTION copy_model_usage();
CREATE TRIGGER model_usage_weekly AFTER INSERT ON weekly_planning_model_runs FOR EACH ROW EXECUTE FUNCTION copy_model_usage();
CREATE TRIGGER model_usage_strategy AFTER INSERT ON social_strategy_model_runs FOR EACH ROW EXECUTE FUNCTION copy_model_usage();
CREATE TRIGGER model_usage_notes AFTER INSERT ON contextual_note_model_runs FOR EACH ROW EXECUTE FUNCTION copy_model_usage();
-- A generation that never reached the provider has no started_at and no cost.
CREATE TRIGGER model_usage_images AFTER UPDATE OF status ON visual_generations FOR EACH ROW
  WHEN (OLD.status='pending' AND NEW.status<>'pending' AND NEW.started_at IS NOT NULL) EXECUTE FUNCTION copy_model_usage();

-- Bring in everything already paid for.
SELECT count(add_model_usage(r.id::text,r.created_at,s.owner_user_id,s.brand_id,r.session_id::text,'study',r.step,r.model,r.usage,r.validation_errors))
  FROM brand_discovery_model_runs r JOIN brand_discovery_sessions s ON s.id=r.session_id;
SELECT count(add_model_usage(r.id::text,r.created_at,p.owner_user_id,p.brand_id,r.run_id::text,weekly_model_stage(r.step),r.step,r.model,r.usage,r.validation_errors))
  FROM weekly_planning_model_runs r JOIN weekly_planning_runs p ON p.id=r.run_id;
SELECT count(add_model_usage(r.id,r.created_at,s.owner_user_id,s.brand_id,r.strategy_id::text,'strategy',r.payload->>'step',r.payload->>'model',r.payload->'usage',r.payload->'validationErrors'))
  FROM social_strategy_model_runs r JOIN social_strategies s ON s.id=r.strategy_id;
SELECT count(add_model_usage(r.id::text,r.created_at,n.owner_user_id,n.brand_id,NULL,'notes',r.payload->>'step',r.payload->>'model',r.payload->'usage',r.payload->'validationErrors'))
  FROM contextual_note_model_runs r JOIN contextual_notes n ON n.id=r.note_id;
SELECT count(add_model_usage(g.id::text,coalesce(g.completed_at,g.created_at),w.owner_user_id,g.brand_id,NULL,'images','image_'||g.quality,g.model,g.metadata->'usage',
    CASE WHEN g.status='failed' THEN '["{\"kind\":\"image\"}"]'::jsonb ELSE '[]'::jsonb END))
  FROM visual_generations g JOIN workspaces w ON w.id=g.workspace_id WHERE g.status<>'pending' AND g.started_at IS NOT NULL;

-- What an administrator changed, when and why. Kept after the account is gone.
CREATE TABLE admin_actions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_email text NOT NULL CHECK (length(actor_email) BETWEEN 3 AND 320),
  action text NOT NULL CHECK (action IN ('request.start','request.complete','request.close','payment.reviewed')),
  target text NOT NULL CHECK (length(target) BETWEEN 1 AND 128),
  owner_id text REFERENCES auth_user(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX admin_actions_time ON admin_actions(created_at DESC);
