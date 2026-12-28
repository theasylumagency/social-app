-- Preserve all existing frozen Reel drafts. Originals are separate, immutable
-- assets and must never be counted as generated reels.
DO $$
DECLARE prior text;
BEGIN
  SELECT conname INTO STRICT prior FROM pg_constraint
    WHERE conrelid='direct_channel_jobs'::regclass AND contype='c'
      AND pg_get_constraintdef(oid) LIKE '%source_reel%';
  EXECUTE format('ALTER TABLE direct_channel_jobs DROP CONSTRAINT %I', prior);
END $$;

ALTER TABLE direct_channel_jobs
  ADD COLUMN source_video uuid REFERENCES brand_videos(id),
  ADD COLUMN ai_generated boolean NOT NULL DEFAULT true,
  ADD COLUMN scheduled_at timestamptz,
  ADD COLUMN schedule_revision uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN next_check_at timestamptz,
  ADD CONSTRAINT direct_channel_source CHECK (
    num_nonnulls(source_reel,source_video) = CASE WHEN kind IN ('reel','video_story') THEN 1 ELSE 0 END
  ),
  ADD CONSTRAINT direct_channel_scheduled_original CHECK (
    (scheduled_at IS NULL AND next_check_at IS NULL) OR
    (source_video IS NOT NULL AND scheduled_at IS NOT NULL AND next_check_at IS NOT NULL)
  );

-- Schedule reserves the same destination/fingerprint as immediate approval.
-- A cancelled schedule returns to a draft and releases the reservation.
CREATE UNIQUE INDEX direct_channel_reservation ON direct_channel_jobs(channel,destination_id,fingerprint)
  WHERE state NOT IN ('draft','failed') OR (state='draft' AND scheduled_at IS NOT NULL);
CREATE INDEX direct_channel_due ON direct_channel_jobs(next_check_at,id)
  WHERE scheduled_at IS NOT NULL AND state IN ('draft','waiting','processing');

-- A later reconnect must not reactivate a schedule silently. A request that
-- has already been sent keeps its receipt/status for reconciliation.
CREATE FUNCTION cancel_originals_on_disconnect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='facebook_spaces' THEN
    IF TG_OP='UPDATE' AND NEW.page->>'id' IS NOT DISTINCT FROM OLD.page->>'id'
        AND NEW.page->>'businessId' IS NOT DISTINCT FROM OLD.page->>'businessId' THEN
      RETURN NULL;
    END IF;
  ELSIF TG_OP='UPDATE' AND NEW.account->>'id' IS NOT DISTINCT FROM OLD.account->>'id'
      AND NEW.page_id IS NOT DISTINCT FROM OLD.page_id THEN
    RETURN NULL;
  END IF;
  UPDATE direct_channel_jobs SET state='failed',approved_at=coalesce(approved_at,clock_timestamp()),
      updated_at=clock_timestamp()
    WHERE owner_id=OLD.owner_id AND brand_id=OLD.brand_id AND scheduled_at IS NOT NULL
      AND state IN ('draft','preparing','waiting')
      AND (TG_TABLE_NAME='facebook_spaces' OR channel='instagram');
  RETURN NULL;
END $$;
CREATE TRIGGER original_disconnect_fb AFTER DELETE OR UPDATE OF page ON facebook_spaces
  FOR EACH ROW EXECUTE FUNCTION cancel_originals_on_disconnect();
CREATE TRIGGER original_disconnect_ig AFTER DELETE OR UPDATE OF account,page_id ON ig_trial_connections
  FOR EACH ROW EXECUTE FUNCTION cancel_originals_on_disconnect();
