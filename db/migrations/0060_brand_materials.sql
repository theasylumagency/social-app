-- The automatic part of Brand-Materials.md is projected from recorded
-- observations, the live profile and retained source snapshots. Never let
-- reanalysis, refreshing a page, or discarding a draft replace human edits.
CREATE TABLE brand_material_revisions (
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  actor_id text NOT NULL REFERENCES auth_user(id),
  body text NOT NULL CHECK (length(body) <= 16000),
  basis text NOT NULL CHECK(length(basis) = 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id,revision)
);
