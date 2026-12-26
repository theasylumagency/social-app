-- An editorial question may be answered only for a frozen, unseen-by-Meta job.
-- Legacy holds are not made approvable. A week approval never grants this consent.
ALTER TABLE ig_autopilot_items
  ADD COLUMN awaiting_approval boolean NOT NULL DEFAULT false,
  ADD COLUMN owner_approved_version text,
  ADD COLUMN owner_approved_at timestamptz,
  ADD CONSTRAINT ig_single_post_decision CHECK (
    (owner_approved_version IS NULL)=(owner_approved_at IS NULL)
    AND (owner_approved_version IS NULL OR (job_id IS NOT NULL AND owner_approved_version=version))
    AND (NOT awaiting_approval OR (state='held' AND job_id IS NOT NULL
      AND owner_approved_at IS NULL AND acknowledged_at IS NULL AND NOT recheck_requested))
  );

-- Consent cannot follow a disconnected or replaced Instagram grant.
CREATE OR REPLACE FUNCTION stop_ig_delegation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE ig_autopilot SET mode='manual',bound_at=NULL,destination_id=NULL,revision=revision+1
    WHERE owner_id=OLD.owner_id AND brand_id=OLD.brand_id;
  UPDATE ig_autopilot_items SET state='held',awaiting_approval=false,recheck_requested=false,
    updated_at=clock_timestamp(),reason='Instagram-ის კავშირი შეიცვალა. გადაამოწმე ანგარიში და ხელახლა აირჩიე რეჟიმი.'
    WHERE owner_id=OLD.owner_id AND brand_id=OLD.brand_id
      AND (state IN ('queued','review') OR awaiting_approval OR recheck_requested);
  RETURN NULL;
END $$;
