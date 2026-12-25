-- Existing drafts and receipts have neither new column set. Keep the old
-- claimed_at, published_at, page and metrics checks intact. Only the receipt
-- check changes: a scheduled post has an ID before it has a publication time.
DO $$
DECLARE receipt_check name;
BEGIN
  SELECT c.conname INTO STRICT receipt_check
  FROM pg_constraint c
  WHERE c.conrelid='facebook_posts'::regclass AND c.contype='c'
    AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
         FROM pg_attribute a WHERE a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey))
      = ARRAY['post_id','status'];
  EXECUTE format('ALTER TABLE facebook_posts DROP CONSTRAINT %I', receipt_check);
END $$;

ALTER TABLE facebook_posts
  DROP CONSTRAINT facebook_posts_status_check,
  ADD COLUMN scheduled_at timestamptz,
  ADD COLUMN cards jsonb,
  ADD CONSTRAINT facebook_posts_status_check
    CHECK (status IN ('draft','sending','scheduled','published','unknown','rejected')),
  ADD CONSTRAINT facebook_posts_receipt_check
    CHECK ((status IN ('scheduled','published'))=(post_id IS NOT NULL)),
  ADD CONSTRAINT facebook_posts_scheduled_check
    CHECK (status<>'scheduled' OR scheduled_at IS NOT NULL),
  ADD CONSTRAINT facebook_posts_cards_check
    CHECK (cards IS NULL OR (photo IS NULL AND jsonb_typeof(cards)='array'
      AND jsonb_array_length(cards) BETWEEN 2 AND 5));

DROP INDEX facebook_posts_duplicate;
CREATE INDEX facebook_posts_duplicate ON facebook_posts(space,content_hash)
  WHERE status IN ('sending','unknown','scheduled','published');

-- Only carousel snapshots are addressable by opaque identifier. Neither a
-- draft UUID nor an asset ID from the private visual library is a media key.
CREATE TABLE facebook_card_media (
  image text PRIMARY KEY CHECK (image ~ '^[A-Za-z0-9_-]{43}$'),
  post uuid NOT NULL REFERENCES facebook_posts(id) ON DELETE CASCADE,
  photo bytea NOT NULL CHECK (octet_length(photo) BETWEEN 1 AND 4000000),
  mime text NOT NULL CHECK (mime IN ('image/jpeg','image/png'))
);
CREATE INDEX facebook_card_media_post ON facebook_card_media(post);
