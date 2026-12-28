-- Keep old jobs and their original first reference. Empty slots are legal for
-- unassigned weekly briefs and legacy scripts, never for a new Omni request.
ALTER TABLE reel_jobs
  ADD COLUMN photo_id_2 uuid REFERENCES visual_generations(id),
  ADD COLUMN photo_id_3 uuid REFERENCES visual_generations(id),
  ADD CONSTRAINT reel_reference_order CHECK (
    (photo_id_2 IS NULL OR (photo_id IS NOT NULL AND photo_id <> photo_id_2))
    AND (photo_id_3 IS NULL OR (photo_id_2 IS NOT NULL AND photo_id_3 NOT IN (photo_id,photo_id_2)))
  );
ALTER TABLE weekly_video_production
  ADD COLUMN photo_id uuid REFERENCES visual_generations(id),
  ADD COLUMN photo_id_2 uuid REFERENCES visual_generations(id),
  ADD COLUMN photo_id_3 uuid REFERENCES visual_generations(id),
  ADD CONSTRAINT weekly_reference_order CHECK (
    (photo_id_2 IS NULL OR (photo_id IS NOT NULL AND photo_id <> photo_id_2))
    AND (photo_id_3 IS NULL OR (photo_id_2 IS NOT NULL AND photo_id_3 NOT IN (photo_id,photo_id_2)))
  );
