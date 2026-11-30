-- Accounts asked for on a clinic computer ("Załóż konto" on the login screen). They stay switched off
-- (active = false) until an admin approves them on the "Konta" screen.
ALTER TABLE users ADD COLUMN IF NOT EXISTS requested_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS approved_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS approved_by integer REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at timestamptz;
