-- Keep account, schedule and delivery history, widening only the channel checks.
DO $$
DECLARE
  relation_name text;
  column_name text;
  check_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'social_publish_attempts', 'social_publishing_accounts', 'social_provider_account_bindings',
    'social_connection_intents', 'social_publish_reconciliations', 'social_publication_inputs',
    'social_content_schedules', 'brand_channel_operating_policies', 'brand_channel_operating_policy_events'
  ] LOOP
    column_name := CASE WHEN relation_name = 'social_connection_intents' THEN 'requested_channel' ELSE 'channel' END;
    check_name := relation_name || '_' || column_name || '_check';
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%I IN (''facebook'', ''instagram'', ''linkedin''))',
                   relation_name, check_name, check_name, column_name);
  END LOOP;
END $$;

-- Unfinished v1 OAuth state cannot be redeemed on v2.
UPDATE social_connection_intents SET flow_step='failed', consumed_at=now(), updated_at=now(),
  selection_options='[]', provider_context_ciphertext=NULL, provider_context_iv=NULL, provider_context_tag=NULL
 WHERE provider='zernio' AND consumed_at IS NULL AND flow_step IN ('initiated','select_page');

-- Bootstrap using v2's changedSince cursor. Keep existing observations.
UPDATE social_analytics_cursors SET cursor=NULL, bootstrapped_at=NULL, updated_at=now() WHERE provider='zernio';

-- Up to five independent placements per channel, across three channels.
ALTER TABLE weekly_post_assets DROP CONSTRAINT weekly_post_assets_post_key_check,
  ADD CONSTRAINT weekly_post_assets_post_key_check CHECK (post_key ~ '^p([1-9]|1[0-5])$');
ALTER TABLE social_publication_inputs DROP CONSTRAINT social_publication_inputs_post_key_check,
  ADD CONSTRAINT social_publication_inputs_post_key_check CHECK (post_key ~ '^p([1-9]|1[0-5])$');
