-- Preserve the retired review ID for historical events. Existing profile
-- names, skill edits and revisions do not change when the team grows.
ALTER TABLE public.unda_team_profile_events
  DROP CONSTRAINT unda_team_profile_events_member_id_check,
  ADD CONSTRAINT unda_team_profile_events_member_id_check CHECK (member_id IN (
    'assistant','materials','business','market','buyer','specialist','brand','independent','growth','strategy',
    'results','editor','creative','facebook','instagram','linkedin','photographer','illustrator',
    'writer','director','edit','art','camera','generation','sound','review'
  ));
