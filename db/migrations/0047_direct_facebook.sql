-- The direct Facebook pilot never writes to the existing provider or publication
-- queue. A member's space survives sessions. A reviewer has one expiring space
-- per sign-in, with neither a customer ID nor a customer brand.
CREATE TABLE facebook_spaces (
  space bytea PRIMARY KEY CHECK(octet_length(space)=32),
  owner_id text REFERENCES auth_user(id) ON DELETE CASCADE,
  brand_id text REFERENCES brands(id) ON DELETE CASCADE,
  expires_at timestamptz,
  page jsonb,
  ciphertext bytea,
  iv bytea,
  tag bytea,
  CHECK ((expires_at IS NULL AND owner_id IS NOT NULL AND brand_id IS NOT NULL)
      OR (expires_at IS NOT NULL AND owner_id IS NULL AND brand_id IS NULL)),
  CHECK (num_nonnulls(page,ciphertext,iv,tag) IN (0,4)),
  CHECK (jsonb_typeof(page)='object' AND page ?& ARRAY['id','name','businessId','businessName']),
  CHECK (octet_length(ciphertext) BETWEEN 1 AND 8192 AND octet_length(iv)=12 AND octet_length(tag)=16)
);
CREATE UNIQUE INDEX facebook_member_brand ON facebook_spaces(owner_id,brand_id) WHERE owner_id IS NOT NULL;
CREATE INDEX facebook_review_expiry ON facebook_spaces(expires_at) WHERE expires_at IS NOT NULL;

-- Keep short-lived, consumed attempts for rate limiting. Clear their encrypted
-- credentials immediately on use, cancellation or supersession.
CREATE TABLE facebook_authorizations (
  state_hash bytea PRIMARY KEY CHECK (octet_length(state_hash)=32),
  space bytea NOT NULL REFERENCES facebook_spaces(space) ON DELETE CASCADE,
  session_hash bytea NOT NULL CHECK (octet_length(session_hash)=32),
  phase text NOT NULL CHECK (phase IN ('pending','exchanging','selecting','binding','done')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '10 minutes',
  choice_hash bytea UNIQUE CHECK (octet_length(choice_hash)=32),
  ciphertext bytea,
  iv bytea,
  tag bytea,
  CHECK (num_nonnulls(choice_hash,ciphertext,iv,tag)=CASE WHEN phase='selecting' THEN 4 ELSE 0 END),
  CHECK (octet_length(ciphertext) BETWEEN 1 AND 8192 AND octet_length(iv)=12 AND octet_length(tag)=16)
);
CREATE INDEX facebook_authorizations_scope ON facebook_authorizations(space,created_at);
CREATE INDEX facebook_authorizations_expiry ON facebook_authorizations(expires_at);

-- One immutable preview per draft. A successful compare-and-set changes draft
-- to sending before the external call. No status ever returns to draft.
CREATE TABLE facebook_posts (
  id uuid PRIMARY KEY,
  space bytea NOT NULL REFERENCES facebook_spaces(space) ON DELETE CASCADE,
  page jsonb NOT NULL CHECK (jsonb_typeof(page)='object' AND page ?& ARRAY['id','name','businessId','businessName']),
  message text NOT NULL CHECK(char_length(message) BETWEEN 1 AND 5000),
  photo bytea CHECK(octet_length(photo) BETWEEN 1 AND 4000000),
  mime text CHECK (mime IN ('image/jpeg','image/png')),
  content_hash bytea NOT NULL CHECK(octet_length(content_hash)=32),
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','sending','published','unknown','rejected')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  claimed_at timestamptz,
  published_at timestamptz,
  post_id text CHECK(post_id ~ '^[1-9][0-9]{0,31}_[1-9][0-9]{0,31}$' AND split_part(post_id,'_',1)=page->>'id'),
  result jsonb CHECK(jsonb_typeof(result)='object'),
  measured_at timestamptz,
  CHECK ((photo IS NULL)=(mime IS NULL)),
  CHECK ((status='draft')=(claimed_at IS NULL)),
  CHECK ((status='published')=(post_id IS NOT NULL)),
  CHECK ((status='published')=(published_at IS NOT NULL)),
  CHECK ((result IS NULL)=(measured_at IS NULL) AND (result IS NULL OR status='published')),
  UNIQUE(space,post_id)
);
CREATE INDEX facebook_posts_recency ON facebook_posts(space,created_at DESC,id DESC);
CREATE INDEX facebook_posts_duplicate ON facebook_posts(space,content_hash)
  WHERE status IN ('sending','unknown','published');
