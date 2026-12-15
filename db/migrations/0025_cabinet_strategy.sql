-- Cabinet decisions are separate from worker jobs. Approval confers no publishing privileges.
CREATE TABLE cabinet_strategy_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  actor_id text NOT NULL REFERENCES auth_user(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK(kind IN ('approved','proposal','kept','review')),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  period_end date NOT NULL CHECK(extract(isodow FROM period_end)=7),
  account_set text NOT NULL,
  plan jsonb NOT NULL CHECK(jsonb_typeof(plan)='object'),
  frame jsonb NOT NULL CHECK(jsonb_typeof(frame)='object'),
  reason text NOT NULL CHECK(length(reason)<=3000),
  assessment jsonb,
  CHECK((kind='review')=(assessment IS NOT NULL))
);
CREATE UNIQUE INDEX cabinet_week_once ON cabinet_strategy_events(brand_id,period_end) WHERE kind='review';
CREATE INDEX cabinet_strategy_log ON cabinet_strategy_events(brand_id,actor_id,id DESC);
