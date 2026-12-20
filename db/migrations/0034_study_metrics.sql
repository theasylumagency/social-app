-- The invitation URL names only the campaign. No sender, brand, URL or result
-- is encoded in it. Keep totals after the temporary anti-abuse window expires.
CREATE TABLE study_windows (
  kind text NOT NULL CHECK (kind IN ('visit','attempt')),
  browser_hash text NOT NULL CHECK (browser_hash ~ '^[0-9a-f]{64}$'),
  network_hash text CHECK (network_hash ~ '^[0-9a-f]{64}$'),
  actor_hash text CHECK (actor_hash ~ '^[0-9a-f]{64}$'),
  browser_actor_hash text CHECK (browser_actor_hash ~ '^[0-9a-f]{64}$'),
  observed_at timestamptz NOT NULL DEFAULT now(),
  claimed boolean NOT NULL DEFAULT false,
  CHECK ((kind='visit' AND network_hash IS NULL AND actor_hash IS NULL AND browser_actor_hash IS NULL) OR
         (kind='attempt' AND network_hash IS NOT NULL AND actor_hash IS NOT NULL AND browser_actor_hash IS NOT NULL AND NOT claimed))
);
CREATE INDEX study_window_expiry ON study_windows(observed_at);
CREATE INDEX study_window_network ON study_windows(network_hash,observed_at) WHERE kind='attempt';
CREATE INDEX study_window_browser ON study_windows(browser_hash,observed_at) WHERE kind='attempt';
CREATE UNIQUE INDEX study_one_visit ON study_windows(browser_hash) WHERE kind='visit';

-- Keep only the source of a verified registration. The sharer is never stored.
CREATE TABLE study_friend_signups (
  owner_id text PRIMARY KEY REFERENCES auth_user(id) ON DELETE CASCADE,
  registered_at timestamptz NOT NULL
);

CREATE TABLE study_daily_totals (
  day date PRIMARY KEY,
  visit bigint NOT NULL DEFAULT 0,
  click bigint NOT NULL DEFAULT 0,
  share bigint NOT NULL DEFAULT 0,
  copy bigint NOT NULL DEFAULT 0,
  admitted bigint NOT NULL DEFAULT 0,
  slowed bigint NOT NULL DEFAULT 0,
  repeat_browser bigint NOT NULL DEFAULT 0,
  repeat_network bigint NOT NULL DEFAULT 0
);
