-- Only confirmed links have a reusable token. No GA reports, email addresses,
-- authorization codes, or plaintext credentials are persisted here.
CREATE TABLE ga_connections (
  brand_id text PRIMARY KEY REFERENCES brands(id) ON DELETE CASCADE,
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  host text NOT NULL,
  link uuid NOT NULL UNIQUE,
  property text NOT NULL CHECK(property ~ '^[1-9][0-9]{0,19}$'),
  stream text NOT NULL CHECK(stream ~ '^[1-9][0-9]{0,19}$'),
  name text NOT NULL,
  token_box text NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ga_intents (
  brand_id text PRIMARY KEY REFERENCES brands(id) ON DELETE CASCADE,
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  host text NOT NULL,
  state_hash text NOT NULL UNIQUE,
  session_hash text NOT NULL,
  phase text NOT NULL CHECK(phase IN ('start','exchange','choice')),
  version uuid NOT NULL UNIQUE,
  choices jsonb NOT NULL DEFAULT '[]'::jsonb,
  cursor_key text NOT NULL DEFAULT '',
  expires_at timestamptz NOT NULL DEFAULT now()+interval '15 minutes'
);
CREATE INDEX ga_expiry ON ga_intents(expires_at);
-- Changing the site or archiving it invalidates even a selection in flight.
CREATE FUNCTION clear_brand_analytics() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR NEW.archived OR OLD.website IS DISTINCT FROM NEW.website THEN
    DELETE FROM ga_intents WHERE brand_id=OLD.brand_id;
    DELETE FROM ga_connections WHERE brand_id=OLD.brand_id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER clear_ga AFTER UPDATE OF website,archived OR DELETE ON brand_profiles
  FOR EACH ROW EXECUTE FUNCTION clear_brand_analytics();
