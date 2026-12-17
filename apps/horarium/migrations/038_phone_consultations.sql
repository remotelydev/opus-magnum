-- "Porada telefoniczna": a phone call with a patient written into the medical record, as the clinic asked.
-- Its own table, not a row of appointments: it takes no time in the calendar or the working hours, holds
-- no slot, sends no SMS and so never counts in the statistics (visits, revenue, hours worked). It shows on
-- the patient card among the earlier visits and on the printed card.
-- Never deleted: one written by mistake is removed (removed_at), hidden and kept for the record.
CREATE TABLE IF NOT EXISTS patient_phone_consultations (
  id           serial PRIMARY KEY,
  patient_id   integer NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  called_at    timestamptz NOT NULL DEFAULT now(),          -- when the call took place
  staff_id     integer REFERENCES staff(id) ON DELETE SET NULL, -- who spoke with the patient
  description  text NOT NULL,
  created_by   integer REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   integer REFERENCES users(id) ON DELETE SET NULL,
  updated_at   timestamptz,
  removed_at   timestamptz,
  removed_by   integer REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS patient_phone_consultations_patient_idx
  ON patient_phone_consultations (patient_id, called_at DESC) WHERE removed_at IS NULL;
