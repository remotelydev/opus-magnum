-- Open calendars learn at once that visits or working hours changed, instead of at their next 30 s refresh.
-- Postgres sends the signal at commit, whoever wrote: a desk, a patient's SMS, the phone bot, an import; a write
-- that is rolled back sends none. It carries no data, so one transaction sends it once however many rows it wrote.
-- The app listens in src/visit-changes.ts.
CREATE OR REPLACE FUNCTION visits_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- A full queue would make the write itself fail at commit. Without the signal the calendars refresh every 30 s.
  IF pg_notification_queue_usage() < 0.5 THEN
    NOTIFY visits_changed;
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE TRIGGER visits_changed AFTER INSERT OR UPDATE OR DELETE ON appointments
  FOR EACH STATEMENT EXECUTE FUNCTION visits_changed();
CREATE OR REPLACE TRIGGER visits_changed AFTER INSERT OR UPDATE OR DELETE ON schedules
  FOR EACH STATEMENT EXECUTE FUNCTION visits_changed();
