-- NULL keeps an absent or inconsistent provider breakdown distinct from a
-- measured miss. A 12-hour write is part of cache_write_tokens, never extra.
ALTER TABLE model_usage ADD COLUMN cache_write_12h_tokens bigint
  CHECK (cache_write_12h_tokens BETWEEN 0 AND cache_write_tokens);

CREATE FUNCTION reported_cache_12h(tokens jsonb) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  WITH counts AS (
    SELECT tokens->'input_tokens' AS total,
      tokens#>'{input_tokens_details,cached_tokens}' AS reads,
      tokens#>'{input_tokens_details,cache_write_tokens}' AS writes,
      tokens#>'{input_tokens_details,cache_write_tokens_details}' AS ttl
  )
  SELECT CASE WHEN total=to_jsonb(model_token_count(total))
      AND reads=to_jsonb(model_token_count(reads))
      AND writes=to_jsonb(model_token_count(writes))
      AND model_token_count(total)>=model_token_count(reads)+model_token_count(writes)
    THEN CASE
      -- Older reports precede the TTL breakdown and used only standard writes.
      WHEN ttl IS NULL THEN 0
      WHEN ttl->'ttl_30m_tokens'=to_jsonb(model_token_count(ttl->'ttl_30m_tokens'))
        AND ttl->'ttl_12h_tokens'=to_jsonb(model_token_count(ttl->'ttl_12h_tokens'))
        AND model_token_count(ttl->'ttl_30m_tokens')+model_token_count(ttl->'ttl_12h_tokens')=model_token_count(writes)
      THEN model_token_count(ttl->'ttl_12h_tokens')
    END
  END FROM counts
$$;

-- Keep the paid continuation boundary and idempotency from migration 0044.
CREATE OR REPLACE FUNCTION add_model_usage(run_id text, at timestamptz, owner text, brand text, parent text,
  stage_name text, step_name text, model_name text, tokens jsonb, errors jsonb) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO model_usage(id,occurred_at,owner_id,brand_id,stage,step,model,outcome,free_study,metered,
    input_tokens,cached_tokens,cache_write_tokens,output_tokens,search_calls,cache_write_12h_tokens)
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
    least(model_token_count(tokens->'web_search_calls'),1000)::integer,reported_cache_12h(tokens))
  ON CONFLICT (id) DO NOTHING
$$;

-- Recover only counters from existing provider receipts. Keep old direct
-- calls without an original receipt unknown. No duplicate billing rows.
WITH receipts(id,tokens) AS (
  SELECT id::text,usage FROM brand_discovery_model_runs
  UNION ALL SELECT id::text,usage FROM weekly_planning_model_runs
  UNION ALL SELECT id::text,payload->'usage' FROM social_strategy_model_runs
  UNION ALL SELECT id::text,payload->'usage' FROM contextual_note_model_runs
)
UPDATE model_usage u SET cache_write_12h_tokens=reported_cache_12h(r.tokens)
FROM receipts r WHERE u.id=r.id AND u.metered
  AND u.input_tokens=model_token_count(r.tokens->'input_tokens')
  AND u.cached_tokens=model_token_count(r.tokens#>'{input_tokens_details,cached_tokens}')
  AND u.cache_write_tokens=model_token_count(r.tokens#>'{input_tokens_details,cache_write_tokens}')
  AND reported_cache_12h(r.tokens) IS NOT NULL;
