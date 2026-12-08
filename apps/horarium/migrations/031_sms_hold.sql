-- 15 minutes before the first SMS about a new visit: reception sometimes books by mistake and deletes the
-- visit at once, and the patient should not get a text about a visit that never was.
-- sms_hold_until: no SMS about this visit (reminder or booking confirmation) goes out before this time. Set
-- when reception books a visit, confirms one from the bot or swaps the patient; empty for older and imported
-- visits. The send loop reads it from the database, so a restart of the server does not lose a held text.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS sms_hold_until timestamptz;
-- A booking confirmation ("Wyślij SMS" when confirming a visit from the bot) waiting for sms_hold_until: who
-- asked for it. Cleared when it is sent, or dropped when the visit was deleted, cancelled or marked
-- "Bez SMS" in the meantime.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS booked_sms_by integer REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS appointments_booked_sms_idx ON appointments (sms_hold_until) WHERE booked_sms_by IS NOT NULL;
