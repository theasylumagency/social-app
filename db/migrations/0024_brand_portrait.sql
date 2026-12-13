-- The timeline belongs to a single brand. Customer decisions never modify external evidence.
CREATE TABLE brand_portrait_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('voice','topic','profile','site')),
  value text NOT NULL CHECK(length(value) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX portrait_event_history ON brand_portrait_events(brand_id,id DESC);
CREATE INDEX portrait_latest_answer ON brand_portrait_events(brand_id,kind,id DESC);

-- One bounded automatic check per brand. A failed check does not discard good evidence.
CREATE TABLE brand_portrait_sites (
  brand_id text PRIMARY KEY REFERENCES brands(id) ON DELETE CASCADE,
  host text NOT NULL,
  state text NOT NULL CHECK(state IN ('checking','ready','unavailable','insufficient')),
  attempted_at timestamptz NOT NULL DEFAULT now(),
  observed_at timestamptz,
  snapshot jsonb,
  CHECK ((observed_at IS NULL)=(snapshot IS NULL))
);

-- Do not duplicate free-form profile notes in the journal.
CREATE FUNCTION record_portrait_profile() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE changes text[];
BEGIN
  IF TG_OP='INSERT' THEN
    changes:=ARRAY['ბრენდის პროფილი შეიქმნა.'];
  ELSE
    IF OLD.name IS DISTINCT FROM NEW.name THEN changes:=array_append(changes,'სახელი'); END IF;
    IF OLD.website IS DISTINCT FROM NEW.website THEN
      changes:=array_append(changes,'ვებსაიტი');
      UPDATE brand_portrait_sites SET snapshot=NULL, observed_at=NULL, state='unavailable' WHERE brand_id=NEW.brand_id;
    END IF;
    IF OLD.notes IS DISTINCT FROM NEW.notes THEN changes:=array_append(changes,'აღწერა'); END IF;
    IF changes IS NULL THEN RETURN NEW; END IF;
    changes:=ARRAY['პროფილში შეიცვალა '||array_to_string(changes,', ')||'.'];
  END IF;
  INSERT INTO brand_portrait_events(brand_id,kind,value) VALUES(NEW.brand_id,'profile',changes[1]);
  RETURN NEW;
END $$;
CREATE TRIGGER portrait_profile_log AFTER INSERT OR UPDATE OF name,website,notes ON brand_profiles
  FOR EACH ROW EXECUTE FUNCTION record_portrait_profile();
