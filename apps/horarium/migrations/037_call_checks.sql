-- A caller asked the reception bot to cancel a visit and the call ended before they confirmed it (hung up, line
-- dropped). When the number has exactly one upcoming visit, the patient gets an SMS asking whether that visit is
-- still on: TAK keeps it, NIE cancels it, as with reminders. No answer never cancels anything: after a while
-- reception gets an urgent callback request on "Od bota" instead (bot_request_id).
CREATE TABLE IF NOT EXISTS call_checks (
  id              serial PRIMARY KEY,
  appointment_id  integer NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  starts_at       timestamptz NOT NULL,     -- the visit's time when asked: a moved visit ends the check
  phone           text NOT NULL,            -- E.164, as sent; the answer is matched by it
  call_id         text,
  status          text NOT NULL CHECK (status IN ('sent', 'kept', 'cancelled', 'unclear', 'no_reply', 'closed')),
  sent_at         timestamptz NOT NULL DEFAULT now(),
  replied_at      timestamptz,
  bot_request_id  integer REFERENCES bot_requests(id) ON DELETE SET NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS call_checks_open_idx ON call_checks (phone) WHERE status = 'sent';
CREATE INDEX IF NOT EXISTS call_checks_call_idx ON call_checks (call_id);
