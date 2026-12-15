-- Versioned editorial decisions only. No jobs, schedules, or publish rights.
CREATE TABLE cabinet_week_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  week_start date NOT NULL CHECK(extract(isodow FROM week_start)=1),
  created_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL CHECK(source IN ('suggested','edited','reviewed')),
  reason text NOT NULL CHECK(char_length(reason) BETWEEN 1 AND 1200),
  body jsonb NOT NULL CHECK(jsonb_typeof(body)='object')
);
CREATE INDEX cabinet_week_history ON cabinet_week_versions(brand_id,owner_id,week_start,id DESC);
