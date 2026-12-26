-- Missed calls, the phone bot's requests and patients' texts reach reception's screen at once too, not at its next
-- poll (20-30 s). The same guarded function and channel as for visits (migration 044); the trigger's argument goes
-- along as the kind of change, still without any data, so the calendars do not reload for a request.
CREATE OR REPLACE FUNCTION visits_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- A full queue would make the write itself fail at commit. Without the signal the screens refresh every 20-30 s.
  IF pg_notification_queue_usage() < 0.5 THEN
    PERFORM pg_notify('visits_changed', coalesce(TG_ARGV[0], ''));
  END IF;
  RETURN NULL;
END $$;

-- Per row, not per statement: every edit of a visit runs an UPDATE of bot_requests that mostly finds nothing.
CREATE OR REPLACE TRIGGER requests_changed AFTER INSERT OR UPDATE OR DELETE ON bot_requests
  FOR EACH ROW EXECUTE FUNCTION visits_changed('requests');
CREATE OR REPLACE TRIGGER requests_changed AFTER INSERT OR UPDATE OR DELETE ON sms_inbox
  FOR EACH ROW EXECUTE FUNCTION visits_changed('requests');
