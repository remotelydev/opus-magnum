-- The reception bot (Recepcja AI) answers the phone and leaves its requests here: a booking, a callback or
-- anything else, for reception's "Zgłoszenia od bota" list. A booking with a free time the caller agreed to
-- also puts a visit in the calendar with the new status 'tentative' ("do potwierdzenia"): it holds the slot,
-- so nobody books over it and the bot does not offer it twice, and reception confirms it (it becomes 'booked')
-- or cancels it. A tentative visit gets no SMS reminder and counts nowhere in the statistics.
ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_status_check;
ALTER TABLE appointments ADD CONSTRAINT appointments_status_check
  CHECK (status IN ('tentative', 'booked', 'confirmed', 'arrived', 'cancelled', 'no_show', 'done', 'deleted'));

-- Who the bot may offer: doctors and hygienists an admin ticked on "Pracownicy". Nobody until then.
ALTER TABLE staff ADD COLUMN IF NOT EXISTS bot_offers boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS bot_requests (
  id              serial PRIMARY KEY,
  site_id         text NOT NULL REFERENCES sites(id),
  category        text NOT NULL CHECK (category IN ('book', 'callback', 'other')),
  urgent          boolean NOT NULL DEFAULT false,
  returning_patient boolean,                   -- the caller says they have been here before; null: not asked
  name            text NOT NULL,               -- as the caller said it
  phone           text NOT NULL,               -- E.164
  preferred       text,                        -- the time the caller asked for, e.g. "wtorek rano"
  patient_id      integer REFERENCES patients(id) ON DELETE SET NULL,  -- the one card with this phone, if any
  appointment_id  integer REFERENCES appointments(id) ON DELETE SET NULL, -- the tentative visit, if one was made
  call_id         text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  handled_at      timestamptz,
  handled_by      integer REFERENCES users(id) ON DELETE SET NULL,
  outcome         text CHECK (outcome IN ('booked', 'called', 'dismissed')),
  CHECK ((handled_at IS NULL) = (outcome IS NULL))
);
CREATE INDEX IF NOT EXISTS bot_requests_open_idx ON bot_requests (created_at DESC) WHERE handled_at IS NULL;
CREATE INDEX IF NOT EXISTS bot_requests_appointment_idx ON bot_requests (appointment_id);
