-- A subscription can continue discovery on the same session that produced
-- the free report. The report's completion, not the subscription date, ends
-- free attribution. Include failed attempts, retries and the final transaction.
CREATE OR REPLACE FUNCTION add_model_usage(run_id text, at timestamptz, owner text, brand text, parent text,
  stage_name text, step_name text, model_name text, tokens jsonb, errors jsonb) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO model_usage(id,occurred_at,owner_id,brand_id,stage,step,model,outcome,free_study,metered,
    input_tokens,cached_tokens,cache_write_tokens,output_tokens,search_calls)
  VALUES (run_id, at, owner, brand, stage_name, left(coalesce(nullif(step_name,''),'unknown'),160),
    left(coalesce(nullif(model_name,''),'unknown'),160), model_outcome(errors),
    EXISTS (SELECT 1 FROM free_studies f
      WHERE f.owner_id=owner AND f.brand_id=brand AND f.input#>>'{flow,id}'=parent
        AND (f.completed_at IS NULL OR at<=f.completed_at)),
    coalesce(jsonb_typeof(tokens->'input_tokens'),'')='number' OR coalesce(jsonb_typeof(tokens->'output_tokens'),'')='number',
    model_token_count(tokens->'input_tokens'),
    model_token_count(tokens#>'{input_tokens_details,cached_tokens}'),
    model_token_count(tokens#>'{input_tokens_details,cache_write_tokens}'),
    model_token_count(tokens->'output_tokens'),
    least(model_token_count(tokens->'web_search_calls'),1000)::integer)
  ON CONFLICT (id) DO NOTHING
$$;

-- Repair only entries that can be matched to an original run, its parent
-- and a completed free report. Older long reports also shared the flow ID
-- with strategy and planning. Leave intake, detached and ambiguous rows alone.
WITH calls(id,occurred_at,owner_id,brand_id,flow_id,stage) AS (
  SELECT r.id::text,r.created_at,s.owner_user_id,s.brand_id,s.id::text,'study'
    FROM brand_discovery_model_runs r JOIN brand_discovery_sessions s ON s.id=r.session_id
  UNION ALL
  SELECT r.id,r.created_at,s.owner_user_id,s.brand_id,s.id::text,'strategy'
    FROM social_strategy_model_runs r JOIN social_strategies s ON s.id=r.strategy_id
  UNION ALL
  SELECT r.id::text,r.created_at,p.owner_user_id,p.brand_id,p.id::text,weekly_model_stage(r.step)
    FROM weekly_planning_model_runs r JOIN weekly_planning_runs p ON p.id=r.run_id
)
UPDATE model_usage u SET free_study=false
FROM calls c JOIN free_studies f
  ON f.owner_id=c.owner_id AND f.brand_id=c.brand_id AND f.input#>>'{flow,id}'=c.flow_id
WHERE f.status='ready' AND c.occurred_at>f.completed_at
  AND u.free_study AND u.id=c.id AND u.occurred_at=c.occurred_at
  AND u.owner_id=c.owner_id AND u.brand_id=c.brand_id AND u.stage=c.stage;
