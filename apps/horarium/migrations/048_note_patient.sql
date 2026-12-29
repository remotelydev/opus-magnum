-- "Notatka w grafiku" about a patient: e.g. a remote check-up a doctor does by phone outside the schedule. The
-- note may name a patient (note_patient_id) and then shows on that patient's card, in the note's own colour.
-- It stays a note: patient_id remains empty, so it never counts as a visit (statistics, first visit, the bot's
-- and the reminders' lists, "ostatnia wizyta") and no SMS goes out for it.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS note_patient_id integer REFERENCES patients(id) ON DELETE SET NULL;
ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_note_patient_check;
ALTER TABLE appointments ADD CONSTRAINT appointments_note_patient_check
  CHECK (note_patient_id IS NULL OR kind = 'note');
CREATE INDEX IF NOT EXISTS appointments_note_patient_idx
  ON appointments (note_patient_id, starts_at DESC) WHERE note_patient_id IS NOT NULL;
