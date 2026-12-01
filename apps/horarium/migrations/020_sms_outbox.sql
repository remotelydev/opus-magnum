-- Every text Horarium sent to a patient (or tried to), for the "Łączność" view on the patient card and
-- the list on the "Przypomnienia SMS" page. Answers from patients are in sms_inbox.
CREATE TABLE IF NOT EXISTS sms_outbox (
  id             serial PRIMARY KEY,
  phone          text NOT NULL,
  body           text NOT NULL,
  -- reminder, moved, confirmed, cancelled, noReplyCancelled, unclear, severalVisits (src/sms-texts.ts)
  kind           text NOT NULL,
  sent           boolean NOT NULL,
  reason         text,
  appointment_id integer REFERENCES appointments(id) ON DELETE SET NULL,
  patient_id     integer REFERENCES patients(id) ON DELETE SET NULL,
  -- Who sent it by hand ("Powiadom pacjenta"); empty for the automatic texts.
  user_id        integer REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sms_outbox_patient ON sms_outbox (patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sms_outbox_created ON sms_outbox (created_at DESC);
