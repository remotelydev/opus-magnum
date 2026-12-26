-- Texts sent in the background: the request answers after about a second, while the gateway may need minutes to
-- confirm. The text is stored here before it is sent, so none is lost without a trace (src/patient-texts.ts).
-- sending: no result yet. `sent` is false and `reason` says so, which an older version of the app shows as it is.
ALTER TABLE sms_outbox ADD COLUMN IF NOT EXISTS sending boolean NOT NULL DEFAULT false;
-- Reception was told "jest wysyłany" and the text then failed, or nobody knows whether it went out: it is on
-- "Do obsłużenia" ("Przypomnienia SMS") until someone ticks it off. Never set for the automatic texts.
ALTER TABLE sms_outbox ADD COLUMN IF NOT EXISTS needs_attention boolean NOT NULL DEFAULT false;
ALTER TABLE sms_outbox ADD COLUMN IF NOT EXISTS handled_by integer REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE sms_outbox ADD COLUMN IF NOT EXISTS handled_at timestamptz;
CREATE INDEX IF NOT EXISTS sms_outbox_attention ON sms_outbox (created_at) WHERE needs_attention;
