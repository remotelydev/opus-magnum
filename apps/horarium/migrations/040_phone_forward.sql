-- Reception's "Przekierowanie na komórkę" switch per site (Poddębice): while on, the clinic's Asterisk rings the
-- site's mobile (PHONE_FORWARD in phone/.env) instead of the reception bot; off, the bot answers.
ALTER TABLE sites ADD COLUMN IF NOT EXISTS phone_forward boolean NOT NULL DEFAULT false;
ALTER TABLE sites ADD COLUMN IF NOT EXISTS phone_forward_at timestamptz;
ALTER TABLE sites ADD COLUMN IF NOT EXISTS phone_forward_by integer REFERENCES users(id) ON DELETE SET NULL;
