-- SMS reminders at fixed clinic-local times instead of hours counted back from the visit: the reminder
-- goes out the day before the visit at remind_at (08:00), and a reminder still unanswered at cancel_at
-- (18:00) that same day counts as "brak odpowiedzi" (the visit is cancelled or left for reception, as
-- no_reply says). hours_before and reply_hours are no longer used.
ALTER TABLE sms_reminder_settings
  ADD COLUMN IF NOT EXISTS remind_at time NOT NULL DEFAULT '08:00',
  ADD COLUMN IF NOT EXISTS cancel_at time NOT NULL DEFAULT '18:00';

-- Both times fall inside the sending hours (no texts at night): the 08:00 reminder needs them to start by 08:00.
UPDATE sms_reminder_settings SET window_start = least(window_start, remind_at), window_end = greatest(window_end, cancel_at + interval '1 minute');

ALTER TABLE sms_reminder_settings
  DROP COLUMN IF EXISTS hours_before,
  DROP COLUMN IF EXISTS reply_hours,
  -- Safe to run twice (a test copy may have applied this under its earlier name, 031_...).
  DROP CONSTRAINT IF EXISTS sms_reminder_clock_times,
  ADD CONSTRAINT sms_reminder_clock_times CHECK (
    remind_at >= window_start AND remind_at < cancel_at AND cancel_at < window_end
  );
