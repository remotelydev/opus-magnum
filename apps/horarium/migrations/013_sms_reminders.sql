-- SMS visit reminders: a text about a day before the visit, the patient answers TAK (confirms) or NIE
-- (cancels), and a clinic-wide rule for when nobody answers ("brak odpowiedzi").

-- One row: the clinic's reminder settings. Off until an admin switches it on.
CREATE TABLE IF NOT EXISTS sms_reminder_settings (
  id                   boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled              boolean NOT NULL DEFAULT false,
  hours_before         smallint NOT NULL DEFAULT 24 CHECK (hours_before BETWEEN 3 AND 72),
  -- Texts go out only between these clinic-local times (no texts at night).
  window_start         time NOT NULL DEFAULT '09:00',
  window_end           time NOT NULL DEFAULT '20:00',
  -- Hours after sending with no answer before a reminder counts as "brak odpowiedzi".
  reply_hours          smallint NOT NULL DEFAULT 6 CHECK (reply_hours BETWEEN 1 AND 24),
  -- Default cancel: the clinic's Versum reminders already said no answer means cancelling.
  -- keep: the visit stays, reception sees it on the "brak odpowiedzi" list to call.
  -- cancel: the visit is cancelled and the patient gets a text saying so (only during the sending
  -- hours and at least 2 hours before the visit; otherwise it falls back to keep).
  no_reply             text NOT NULL DEFAULT 'cancel' CHECK (no_reply IN ('keep', 'cancel')),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (window_end > window_start)
);
INSERT INTO sms_reminder_settings DEFAULT VALUES ON CONFLICT DO NOTHING;

-- One reminder per visit and start time: moving a visit to another time earns it a new reminder.
CREATE TABLE IF NOT EXISTS sms_reminders (
  id              serial PRIMARY KEY,
  appointment_id  integer NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  starts_at       timestamptz NOT NULL,
  phone           text NOT NULL,            -- E.164, as sent; replies are matched by it
  status          text NOT NULL CHECK (status IN (
                    'sending', 'sent', 'failed', 'confirmed', 'cancelled', 'unclear', 'no_reply', 'no_reply_cancelled')),
  reason          text,                     -- why sending failed, in Polish
  attempts        smallint NOT NULL DEFAULT 1,
  sent_at         timestamptz,
  replied_at      timestamptz,
  -- Reception dealt with it (called the patient): it leaves their list.
  handled_by      integer REFERENCES users(id),
  handled_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (appointment_id, starts_at)
);
CREATE INDEX IF NOT EXISTS sms_reminders_phone_idx ON sms_reminders (phone, sent_at DESC);
CREATE INDEX IF NOT EXISTS sms_reminders_status_idx ON sms_reminders (status, starts_at);

-- Texts patients sent to the clinic's number, with what Horarium made of them. Reception sees the
-- ones it could not act on (an unclear answer, or a number with no pending reminder).
CREATE TABLE IF NOT EXISTS sms_inbox (
  id           serial PRIMARY KEY,
  phone        text NOT NULL,
  body         text NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  reminder_id  integer REFERENCES sms_reminders(id) ON DELETE SET NULL,
  outcome      text NOT NULL CHECK (outcome IN ('confirmed', 'cancelled', 'unclear', 'unmatched')),
  handled_by   integer REFERENCES users(id),
  handled_at   timestamptz
);
CREATE INDEX IF NOT EXISTS sms_inbox_received_idx ON sms_inbox (received_at DESC);
