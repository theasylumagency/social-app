-- Editorial conversations never grant publishing permissions. The idempotency
-- key and any resulting revision are written under the same brand row lock.
ALTER TABLE cabinet_week_versions ADD COLUMN accepted boolean NOT NULL DEFAULT false;
CREATE TABLE cabinet_discussions (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  period text NOT NULL CHECK (period='strategy' OR period ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  target text NOT NULL,
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  version text NOT NULL,
  subject text NOT NULL,
  message text NOT NULL CHECK(char_length(message) BETWEEN 1 AND 1200),
  reply text NOT NULL,
  choices jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(choices)='array'),
  before_state jsonb NOT NULL,
  outcome text NOT NULL CHECK(outcome IN ('answered','proposed','clarify','declined','revised','moved','accepted','updated')),
  parent_id uuid,
  followup text CHECK(followup IN ('tone','topic','audience')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_id,brand_id,request_id)
);
CREATE INDEX cabinet_discussions_recent ON cabinet_discussions(owner_id,brand_id,period,seq DESC);
