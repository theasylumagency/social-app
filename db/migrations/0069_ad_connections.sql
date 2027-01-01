-- Ad discovery uses the Page's existing rate limit and row lock. The explicit
-- discriminator lets unlink invalidate ads receipts without touching Page OAuth.
ALTER TABLE facebook_authorizations
  ADD COLUMN ad_attempt boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT ad_attempt_no_credential CHECK (NOT ad_attempt OR phase <> 'selecting');

-- A space identifies a single owner and brand. Accounts may be shared by
-- different Pages in the same portfolio. Only the confirmed selection persists.
CREATE TABLE ad_connections (
  space bytea PRIMARY KEY REFERENCES facebook_spaces(space) ON DELETE CASCADE,
  page_id text NOT NULL CHECK (page_id ~ '^[1-9][0-9]{0,31}$'),
  business_id text NOT NULL CHECK (business_id ~ '^[1-9][0-9]{0,31}$'),
  account_id text NOT NULL CHECK (account_id ~ '^[1-9][0-9]{0,31}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 300 AND btrim(name) <> ''),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  timezone text NOT NULL CHECK (timezone ~ '^[A-Za-z0-9_+./-]{1,128}$'),
  status smallint NOT NULL CHECK (status=1),
  revision uuid NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Even a same-Page renewal invalidates in-flight selections. A changed or
-- disconnected Page also retires the saved account, including on older builds.
CREATE FUNCTION retire_ad_connection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE facebook_authorizations SET phase='done'
    WHERE space=OLD.space AND ad_attempt AND phase<>'done';
  IF OLD.owner_id IS DISTINCT FROM NEW.owner_id OR OLD.brand_id IS DISTINCT FROM NEW.brand_id
    OR OLD.page->>'id' IS DISTINCT FROM NEW.page->>'id'
    OR OLD.page->>'businessId' IS DISTINCT FROM NEW.page->>'businessId' THEN
    DELETE FROM ad_connections WHERE space=OLD.space;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER retire_ad_on_page_change AFTER UPDATE OF page,owner_id,brand_id ON facebook_spaces
  FOR EACH ROW EXECUTE FUNCTION retire_ad_connection();
