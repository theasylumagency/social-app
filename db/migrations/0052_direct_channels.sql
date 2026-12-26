-- Isolated Instagram grant. Does not replace or reuse the Facebook Page token.
CREATE TABLE ig_trial_connections (
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  page_id text NOT NULL CHECK(page_id ~ '^[1-9][0-9]{0,31}$'),
  account jsonb NOT NULL, ciphertext bytea NOT NULL, iv bytea NOT NULL, tag bytea NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,brand_id),
  CHECK(octet_length(iv)=12 AND octet_length(tag)=16 AND octet_length(ciphertext) BETWEEN 1 AND 8192)
);
CREATE TABLE ig_trial_attempts (
  state_hash bytea PRIMARY KEY,
  session_id text NOT NULL REFERENCES auth_session(id) ON DELETE CASCADE,
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  page_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(owner_id,brand_id)
);
-- Store exact private bytes. Only keys for explicitly submitted Instagram jobs
-- are usable by the Instagram fetcher, and only while the container loads.
CREATE TABLE direct_channel_jobs (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK(channel IN ('instagram','facebook')),
  destination_id text NOT NULL,
  label text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('image','carousel','reel','story','video_story')),
  caption text NOT NULL CHECK(length(caption)<=2200),
  source_reel uuid REFERENCES reel_jobs(id) ON DELETE CASCADE,
  fingerprint bytea NOT NULL CHECK(octet_length(fingerprint)=32),
  state text NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','preparing','waiting','publishing','processing','published','unknown','failed')),
  created_at timestamptz NOT NULL DEFAULT now(), approved_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  container_id text, media_id text, permalink text, results jsonb, measured_at timestamptz,
  CHECK((state='draft')=(approved_at IS NULL)),
  CHECK(state<>'published' OR media_id IS NOT NULL),
  CHECK(channel='instagram' OR kind='reel'),
  CHECK((source_reel IS NOT NULL)=(kind IN ('reel','video_story'))),
  CHECK(kind NOT IN ('story','video_story') OR caption='')
);
CREATE INDEX direct_channel_recent ON direct_channel_jobs(owner_id,brand_id,created_at DESC);
CREATE UNIQUE INDEX direct_channel_once ON direct_channel_jobs(channel,destination_id,fingerprint)
  WHERE state NOT IN ('draft','failed');
CREATE TABLE direct_channel_files (
  job_id uuid NOT NULL REFERENCES direct_channel_jobs(id) ON DELETE CASCADE,
  slot smallint NOT NULL CHECK(slot>=0 AND slot<5),
  link_key text NOT NULL UNIQUE CHECK(link_key ~ '^[A-Za-z0-9_-]{43}$'),
  image bytea CHECK(octet_length(image) BETWEEN 1 AND 8388608),
  child_id text,
  PRIMARY KEY(job_id,slot)
);
CREATE TABLE direct_channel_measures (
  job_id uuid NOT NULL REFERENCES direct_channel_jobs(id) ON DELETE CASCADE,
  measured_at timestamptz NOT NULL DEFAULT clock_timestamp(), results jsonb NOT NULL,
  PRIMARY KEY(job_id,measured_at)
);

-- A Page disconnect must also retire the IG token and any pending callback
-- for that Page. A Page token refresh for the same Page leaves IG alone.
CREATE FUNCTION retire_instagram_grant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.owner_id IS NOT NULL AND OLD.page IS NOT NULL AND
      (TG_OP='DELETE' OR OLD.page->>'id' IS DISTINCT FROM NEW.page->>'id'
       OR OLD.page->>'businessId' IS DISTINCT FROM NEW.page->>'businessId') THEN
    DELETE FROM ig_trial_attempts WHERE owner_id=OLD.owner_id AND brand_id=OLD.brand_id;
    DELETE FROM ig_trial_connections WHERE owner_id=OLD.owner_id AND brand_id=OLD.brand_id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER retire_instagram_on_page_change AFTER DELETE OR UPDATE OF page ON facebook_spaces
  FOR EACH ROW EXECUTE FUNCTION retire_instagram_grant();
