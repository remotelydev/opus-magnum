-- "Blokada": reception closes a doctor's column for a chosen period (a training, a repair, a day off not in the
-- schedule), with an optional note. A row of appointments with kind = 'block': like a note it holds no patient
-- or service, but it does hold the time. The app refuses a visit over it, and the bot never offers that time.
-- It may run over several days. Visits already in the period stay where they are.
ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_kind_check;
ALTER TABLE appointments ADD CONSTRAINT appointments_kind_check
  CHECK (kind IN ('visit', 'note', 'block') AND (kind = 'visit' OR (patient_id IS NULL AND service_id IS NULL)));
