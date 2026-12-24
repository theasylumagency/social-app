-- Keep existing text-only drafts intact and store ordered generation references,
-- never another copy of image bytes. Only the content section accepts images.
ALTER TABLE brand_work_notes ADD COLUMN visuals text[] NOT NULL DEFAULT '{}'
  CHECK (cardinality(visuals) <= 10 AND (section='content' OR cardinality(visuals)=0));
CREATE INDEX visual_generation_brand_history ON visual_generations(workspace_id,brand_id,created_at DESC,id DESC);
