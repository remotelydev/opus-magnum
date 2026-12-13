-- "Pomysły i uwagi": everyone on the staff writes an idea or a problem, with screenshots or a short screen
-- recording, and everyone reads the list. An admin answers each post: in progress, done ("Wdrożone"), or
-- rejected ("Nie będziemy robić") with a reason the author reads.
CREATE TABLE IF NOT EXISTS feedback_posts (
  id            serial PRIMARY KEY,
  kind          text NOT NULL DEFAULT 'idea' CHECK (kind IN ('idea', 'problem')),
  body          text NOT NULL CHECK (length(btrim(body)) > 0),
  author_id     integer REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_progress', 'done', 'rejected')),
  -- The admin's answer: required for 'rejected' (why not), optional otherwise ("w wersji z piątku").
  answer        text,
  answered_by   integer REFERENCES users(id) ON DELETE SET NULL,
  answered_at   timestamptz,
  CHECK (status <> 'rejected' OR length(btrim(coalesce(answer, ''))) > 0)
);
CREATE INDEX IF NOT EXISTS feedback_posts_created_idx ON feedback_posts (created_at DESC);

CREATE TABLE IF NOT EXISTS feedback_attachments (
  id            serial PRIMARY KEY,
  post_id       integer NOT NULL REFERENCES feedback_posts(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('photo', 'video', 'file')),
  name          text NOT NULL,
  content_type  text NOT NULL,
  size          integer NOT NULL,
  data          bytea NOT NULL,
  added_by      integer REFERENCES users(id) ON DELETE SET NULL,
  added_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS feedback_attachments_post_idx ON feedback_attachments (post_id, id);
