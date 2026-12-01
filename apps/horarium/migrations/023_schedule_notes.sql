-- "Notatka w grafiku": reception writes a note in a doctor's column (e.g. "oddzwonić do p. Nowak, rezerwacja
-- na leczenie kanałowe") without a patient, so no SMS reminder or confirmation goes out for it. A note is a
-- row of appointments with kind = 'note': it can be moved and resized like a visit, but it holds no patient
-- or service and never blocks the slot, so a visit can still be booked over it (they show side by side).
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'visit';
ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_kind_check;
ALTER TABLE appointments ADD CONSTRAINT appointments_kind_check
  CHECK (kind IN ('visit', 'note') AND (kind = 'visit' OR (patient_id IS NULL AND service_id IS NULL)));

ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_no_overlap;
ALTER TABLE appointments ADD CONSTRAINT appointments_no_overlap EXCLUDE USING gist (
  staff_id WITH =,
  tstzrange(starts_at, ends_at) WITH &&
) WHERE (status NOT IN ('cancelled', 'no_show', 'deleted') AND NOT overlap_allowed AND kind = 'visit');
