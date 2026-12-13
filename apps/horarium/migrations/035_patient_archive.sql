-- "Do archiwizacji": an admin can take a patient off the patient list without deleting anything. The card,
-- its visits, plans, files and change log all stay; "Przywróć" puts the patient back on the list.
ALTER TABLE patients
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived_by integer REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS patients_archived_idx ON patients (archived_at) WHERE archived_at IS NOT NULL;
