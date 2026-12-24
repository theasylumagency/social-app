-- Short-lived first-party Facebook checks. No publishing account or provider
-- binding is created. Consumed attempts still count towards the start limit.
CREATE TABLE meta_trial_attempts (
  state_hash bytea PRIMARY KEY CHECK (octet_length(state_hash)=32),
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  session_hash bytea NOT NULL CHECK (octet_length(session_hash)=32),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  consumed_at timestamptz
);
CREATE INDEX meta_trial_owner ON meta_trial_attempts(owner_id,created_at);
CREATE INDEX meta_trial_cleanup ON meta_trial_attempts(created_at);

-- The encrypted temporary user token is removed on selection or cancellation.
-- No authorization codes, Page tokens, Page names or privileges are stored.
CREATE TABLE meta_trial_selections (
  id_hash bytea PRIMARY KEY CHECK (octet_length(id_hash)=32),
  state_hash bytea NOT NULL UNIQUE REFERENCES meta_trial_attempts(state_hash) ON DELETE CASCADE,
  ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 1 AND 8192),
  iv bytea NOT NULL CHECK (octet_length(iv)=12),
  tag bytea NOT NULL CHECK (octet_length(tag)=16),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '5 minutes'
);
CREATE INDEX meta_trial_selection_cleanup ON meta_trial_selections(expires_at);
