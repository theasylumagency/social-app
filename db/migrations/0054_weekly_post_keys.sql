-- The plan determines how many posts exist. Keep keys canonical and lossless
-- when parsed in JavaScript, including at the Number.MAX_SAFE_INTEGER boundary.
ALTER TABLE weekly_post_assets
  DROP CONSTRAINT weekly_post_assets_post_key_check,
  ADD CONSTRAINT weekly_post_assets_post_key_check CHECK (
    post_key ~ '^p[1-9][0-9]{0,15}$'
    AND (length(post_key) < 17 OR post_key COLLATE "C" <= 'p9007199254740991')
  );

ALTER TABLE social_publication_inputs
  DROP CONSTRAINT social_publication_inputs_post_key_check,
  ADD CONSTRAINT social_publication_inputs_post_key_check CHECK (
    post_key ~ '^p[1-9][0-9]{0,15}$'
    AND (length(post_key) < 17 OR post_key COLLATE "C" <= 'p9007199254740991')
  );
