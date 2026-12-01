-- "Brak przypomnienia" on the patient card: no SMS visit reminders for this patient. A new column with
-- a false default, so every existing patient keeps getting reminders as before; nothing else changes.
-- (sms_consent stays what it was: the answer from the registration form or Versum, not used for sending.)
ALTER TABLE patients ADD COLUMN IF NOT EXISTS no_reminders boolean NOT NULL DEFAULT false;

-- Patients imported from Versum with "Wysyłaj przypomnienia SMS" unticked did not get reminders there
-- either. Read from the record the import kept, so no new import is needed.
UPDATE patients SET no_reminders = true
 WHERE import_data IS NOT NULL
   AND import_data -> 'fields' ->> 'send_reminder_sms' = 'false'
   AND NOT no_reminders;
