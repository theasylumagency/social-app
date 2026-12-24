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
