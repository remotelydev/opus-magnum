-- A login made with a password someone else chose (scripts/create-user.ts): the person sets their own one
-- right after logging in, and nothing else works until they do.
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;
