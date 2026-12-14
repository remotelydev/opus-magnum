-- Comments under a post on "Pomysły i uwagi": the admin asks what exactly was meant, the author and anyone else
-- answers. feedback_read_at is when this login last opened the page: comments others wrote after it are
-- "new replies", a number on the menu item for the people taking part in that post.
CREATE TABLE IF NOT EXISTS feedback_comments (
  id          serial PRIMARY KEY,
  post_id     integer NOT NULL REFERENCES feedback_posts(id) ON DELETE CASCADE,
  author_id   integer REFERENCES users(id) ON DELETE SET NULL,
  body        text NOT NULL CHECK (length(btrim(body)) > 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS feedback_comments_post_idx ON feedback_comments (post_id, id);

ALTER TABLE users ADD COLUMN IF NOT EXISTS feedback_read_at timestamptz;
