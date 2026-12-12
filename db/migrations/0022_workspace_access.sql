-- A Flitt test payment opens a workspace. It never writes a live charge or grants worker credits.
ALTER TABLE sandbox_checkouts
  ADD COLUMN replaces text REFERENCES sandbox_checkouts(id),
  ADD COLUMN cycle_start timestamptz,
  ADD COLUMN cycle_end timestamptz,
  ADD COLUMN access_plan text CHECK (access_plan IN ('solo','studio','agency')),
  ADD COLUMN access_period text CHECK (access_period IN ('month','year')),
  ADD COLUMN previous_renew boolean,
  ADD COLUMN next_plan text CHECK (next_plan IN ('solo','studio','agency')),
  ADD COLUMN next_period text CHECK (next_period IN ('month','year'));
UPDATE sandbox_checkouts SET cycle_start=checked_at,
  cycle_end=checked_at + CASE WHEN period='year' THEN interval '1 year' ELSE interval '1 month' END,
  access_plan=plan, access_period=period, demo_renew=false WHERE state='approved';
CREATE UNIQUE INDEX one_checkout_pending ON sandbox_checkouts(workspace_id) WHERE state IN ('created','processing');
CREATE UNIQUE INDEX one_access_period ON sandbox_checkouts(workspace_id)
  WHERE state='approved' AND demo_refund_at IS NULL AND demo_expired_at IS NULL;
DROP INDEX sandbox_checkout_open;

CREATE TABLE brand_profiles (
  brand_id text PRIMARY KEY REFERENCES brands(id) ON DELETE CASCADE,
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
  website text NOT NULL DEFAULT '' CHECK(length(website)<=250),
  notes text NOT NULL DEFAULT '' CHECK(length(notes)<=1400),
  archived boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE brand_work_notes (
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  section text NOT NULL CHECK(section IN ('strategy','week','content')),
  period text NOT NULL,
  body text NOT NULL CHECK(length(body) BETWEEN 1 AND 8000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id,section,period)
);
