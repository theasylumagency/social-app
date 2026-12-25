-- Existing posts and legacy inserts are feed posts. Only an explicit Story
-- may omit the message. A Story has one private JPEG and no scheduled time.
ALTER TABLE facebook_posts
  ADD COLUMN photo_story boolean NOT NULL DEFAULT false,
  DROP CONSTRAINT facebook_posts_message_check,
  ADD CONSTRAINT facebook_posts_photo_story_check CHECK (
    (NOT photo_story AND char_length(message) BETWEEN 1 AND 5000)
    OR (photo_story AND message = '' AND cards IS NULL AND scheduled_at IS NULL
        AND photo IS NOT NULL AND mime = 'image/jpeg'
        AND substring(photo FROM 1 FOR 3) = decode('ffd8ff', 'hex'))
  );
