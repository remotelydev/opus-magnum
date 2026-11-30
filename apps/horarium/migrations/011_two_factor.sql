-- Second factor for every login: a code from an authenticator app (TOTP), ten one-time backup codes,
-- and clinic computers trusted for 30 days. The TOTP secret is stored encrypted with a key that lives
-- on the server (HORARIUM_TOTP_KEY), not in the database, so a database copy alone cannot make codes.

ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending_secret text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled_at timestamptz;
-- The last 30-second step a code was accepted for, so one code cannot be used twice.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step bigint;

-- A session opened by the password alone: it can only finish the second factor, nothing else.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS pending boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS backup_codes (
  id         serial PRIMARY KEY,
  user_id    integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  used_at    timestamptz
);
CREATE INDEX IF NOT EXISTS backup_codes_user_idx ON backup_codes (user_id) WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS trusted_devices (
  token_hash  text PRIMARY KEY,
  user_id     integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip          text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS trusted_devices_user_idx ON trusted_devices (user_id);
