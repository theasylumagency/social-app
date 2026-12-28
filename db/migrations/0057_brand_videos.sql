-- Only completed, normalized videos can be selected. Uploading, analyzing and
-- publishing are separate requests. None can reserve generation credits.
CREATE TABLE brand_videos (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  title text NOT NULL CHECK(length(title) BETWEEN 1 AND 100),
  content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 41943040),
  seconds double precision NOT NULL CHECK(seconds BETWEEN 2.9 AND 60.1),
  audio boolean NOT NULL,
  ai_generated boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  rights_confirmed_at timestamptz NOT NULL DEFAULT now(),
  analysis jsonb,
  analysis_state text CHECK(analysis_state IN ('queued','running','ready','failed')),
  review_context text CHECK(length(review_context)<=1000),
  review_consent_at timestamptz,
  analysis_updated_at timestamptz,
  CHECK((analysis IS NOT NULL) = (analysis_state IS NOT DISTINCT FROM 'ready')),
  CHECK((analysis_state IS NULL) = (review_consent_at IS NULL))
);
CREATE INDEX brand_video_gallery ON brand_videos(owner_id,brand_id,created_at DESC);
CREATE FUNCTION freeze_brand_movie() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a saved video cannot be replaced';
END $$;
CREATE TRIGGER brand_movie_frozen BEFORE UPDATE OF id,owner_id,brand_id,content,ai_generated,seconds,audio,rights_confirmed_at
  ON brand_videos FOR EACH ROW EXECUTE FUNCTION freeze_brand_movie();

CREATE TABLE brand_video_uploads (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  title text NOT NULL CHECK(length(title) BETWEEN 1 AND 100),
  ai_generated boolean NOT NULL,
  size_bytes integer NOT NULL CHECK(size_bytes BETWEEN 1 AND 67108864),
  received integer NOT NULL DEFAULT 0 CHECK(received BETWEEN 0 AND size_bytes),
  state text NOT NULL DEFAULT 'uploading' CHECK(state IN ('uploading','queued','running','failed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX brand_video_pending ON brand_video_uploads(owner_id,state,updated_at);
CREATE TABLE brand_video_chunks (
  upload_id uuid NOT NULL REFERENCES brand_video_uploads(id) ON DELETE CASCADE,
  part integer NOT NULL CHECK(part BETWEEN 0 AND 127),
  content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 524288),
  PRIMARY KEY(upload_id,part)
);
