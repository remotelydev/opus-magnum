-- "Bez SMS" on one visit: reception confirmed it by phone (or the patient asked), so no SMS reminder goes
-- out for this visit, as Versum allowed. Unlike patients.no_reminders it holds for this visit only and can
-- be switched on or off at any time after booking. A reminder already sent is left as it is, but its visit
-- is never cancelled for lack of an answer.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS no_sms boolean NOT NULL DEFAULT false;
