-- Preserve only saved text and ordered image references. No backfill: a legacy
-- value is available as the "before" side only on the first subsequent edit.
CREATE TABLE editorial_revisions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('content','week','strategy','reel_feedback','reel_inspection')),
  period text,
  reel_id uuid REFERENCES reel_jobs(id) ON DELETE CASCADE,
  before_state jsonb CHECK(jsonb_typeof(before_state)='object'),
  after_state jsonb NOT NULL CHECK(jsonb_typeof(after_state)='object'),
  reason text CHECK(length(reason) BETWEEN 1 AND 1200),
  CHECK ((kind IN ('reel_feedback','reel_inspection')) = (reel_id IS NOT NULL)),
  CHECK ((period IS NULL) = (reel_id IS NOT NULL)),
  CHECK (kind <> 'reel_inspection' OR reason IS NULL),
  CHECK (before_state IS DISTINCT FROM after_state)
);
CREATE INDEX editorial_revisions_brand ON editorial_revisions(owner_id,brand_id,id DESC);
CREATE INDEX editorial_revisions_film ON editorial_revisions(reel_id) WHERE reel_id IS NOT NULL;

-- The workspace account is the access scope. It is not proof of individual
-- authorship: a user, teammate or an assistant could have used that account.
CREATE FUNCTION log_editorial_note() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account text; prior jsonb; saved jsonb;
BEGIN
  IF TG_OP='UPDATE' AND (OLD.brand_id,OLD.section,OLD.period)=(NEW.brand_id,NEW.section,NEW.period) THEN
    prior := jsonb_build_object('body',OLD.body,'visuals',OLD.visuals);
  END IF;
  saved := jsonb_build_object('body',NEW.body,'visuals',NEW.visuals);
  IF saved IS NOT DISTINCT FROM prior THEN RETURN NEW; END IF;
  SELECT w.owner_user_id INTO account FROM brands b JOIN workspaces w ON w.id=b.workspace_id WHERE b.id=NEW.brand_id;
  IF account IS NOT NULL THEN
    INSERT INTO editorial_revisions(owner_id,brand_id,kind,period,before_state,after_state,reason)
    VALUES(account,NEW.brand_id,NEW.section,NEW.period,prior,saved,
      NULLIF(left(btrim(current_setting('unda.editorial_reason',true)),1200),''));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER editorial_note_history AFTER INSERT OR UPDATE OF body,visuals ON brand_work_notes
  FOR EACH ROW EXECUTE FUNCTION log_editorial_note();

-- Keep the machine's comparison distinct from every manually saved field.
-- Do not copy media, prompts, credentials, or any actor inferred from the text.
CREATE FUNCTION log_editorial_reel() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prior jsonb; saved jsonb; previous_note text;
BEGIN
  IF TG_OP='UPDATE' AND (OLD.owner_id,OLD.brand_id,OLD.id)=(NEW.owner_id,NEW.brand_id,NEW.id) THEN
    prior := jsonb_build_object('observation',OLD.observation,'feedback',OLD.feedback,'audience',OLD.audience);
    previous_note := OLD.inspection_note;
  END IF;
  saved := jsonb_build_object('observation',NEW.observation,'feedback',NEW.feedback,'audience',NEW.audience);
  IF saved IS DISTINCT FROM prior AND (prior IS NOT NULL OR NEW.observation<>'' OR NEW.feedback<>'' OR NEW.audience<>'') THEN
    INSERT INTO editorial_revisions(owner_id,brand_id,kind,reel_id,before_state,after_state,reason)
    VALUES(NEW.owner_id,NEW.brand_id,'reel_feedback',NEW.id,prior,saved,
      NULLIF(left(btrim(current_setting('unda.editorial_reason',true)),1200),''));
  END IF;
  IF NEW.inspection_note IS DISTINCT FROM previous_note AND NEW.inspection_note IS NOT NULL THEN
    INSERT INTO editorial_revisions(owner_id,brand_id,kind,reel_id,before_state,after_state)
    VALUES(NEW.owner_id,NEW.brand_id,'reel_inspection',NEW.id,
      CASE WHEN previous_note IS NOT NULL THEN jsonb_build_object('inspection',previous_note) END,
      jsonb_build_object('inspection',NEW.inspection_note));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER editorial_reel_history AFTER INSERT OR UPDATE OF observation,feedback,audience,inspection_note ON reel_jobs
  FOR EACH ROW EXECUTE FUNCTION log_editorial_reel();
