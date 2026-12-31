-- Rebuildable internal projections only. Brand dossiers and signed strategies
-- remain authoritative. An older worker can never replace another revision.
CREATE TABLE team_context_cache (
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  slot text NOT NULL CHECK (slot IN ('brand','strategy','week','facebook','instagram','linkedin')),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  content text NOT NULL CHECK (octet_length(content) BETWEEN 2 AND 131072),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  PRIMARY KEY (owner_id,brand_id,slot,fingerprint)
);
CREATE INDEX team_context_expiry ON team_context_cache(expires_at);
