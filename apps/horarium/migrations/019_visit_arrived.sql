-- "Obecny": reception marks that the patient has come in. A new allowed value of appointments.status, so
-- only the check is replaced: no visit row changes and every existing status stays valid. An arrived
-- visit holds its slot like a booked one, so the no-overlap rule stays as it is.
ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_status_check;
ALTER TABLE appointments ADD CONSTRAINT appointments_status_check
  CHECK (status IN ('booked', 'confirmed', 'arrived', 'cancelled', 'no_show', 'done', 'deleted'));
