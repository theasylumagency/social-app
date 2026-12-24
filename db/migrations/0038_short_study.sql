-- Web searches are billed per call, apart from tokens.
ALTER TABLE model_usage ADD COLUMN search_calls integer NOT NULL DEFAULT 0 CHECK (search_calls >= 0);

CREATE OR REPLACE FUNCTION add_model_usage(run_id text, at timestamptz, owner text, brand text, parent text,
  stage_name text, step_name text, model_name text, tokens jsonb, errors jsonb) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO model_usage(id,occurred_at,owner_id,brand_id,stage,step,model,outcome,free_study,metered,
    input_tokens,cached_tokens,cache_write_tokens,output_tokens,search_calls)
  VALUES (run_id, at, owner, brand, stage_name, left(coalesce(nullif(step_name,''),'unknown'),160),
    left(coalesce(nullif(model_name,''),'unknown'),160), model_outcome(errors),
    EXISTS (SELECT 1 FROM free_studies f WHERE f.owner_id=owner AND f.input#>>'{flow,id}'=parent),
    coalesce(jsonb_typeof(tokens->'input_tokens'),'')='number' OR coalesce(jsonb_typeof(tokens->'output_tokens'),'')='number',
    model_token_count(tokens->'input_tokens'),
    model_token_count(tokens#>'{input_tokens_details,cached_tokens}'),
    model_token_count(tokens#>'{input_tokens_details,cache_write_tokens}'),
    model_token_count(tokens->'output_tokens'),
    least(model_token_count(tokens->'web_search_calls'),1000)::integer)
  ON CONFLICT (id) DO NOTHING
$$;

-- One free study and one money-back guarantee per brand. A key is a keyed digest
-- of the site's domain or of a connected page. It outlives a deleted account,
-- otherwise deleting the account would restore both. An administrator can release
-- a claim, for example when the business has a new owner.
CREATE TABLE brand_claims (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('study','refund')),
  brand_key text NOT NULL CHECK (brand_key ~ '^[a-f0-9]{64}$'),
  workspace_id text REFERENCES workspaces(id) ON DELETE SET NULL,
  -- A refund of a test payment never uses up the guarantee of a real one.
  test boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz
);
CREATE UNIQUE INDEX brand_claim_active ON brand_claims(kind,brand_key,test) WHERE released_at IS NULL;
CREATE INDEX brand_claim_key ON brand_claims(brand_key,kind);

ALTER TABLE admin_actions DROP CONSTRAINT admin_actions_action_check;
ALTER TABLE admin_actions ADD CONSTRAINT admin_actions_action_check
  CHECK (action IN ('request.start','request.complete','request.close','payment.reviewed','claim.study','claim.refund'));
