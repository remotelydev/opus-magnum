-- Texts sent in the background: reception's request answers after about a second, while the gateway may need
-- minutes to confirm. The text is stored here before it is sent (sent = NULL: no result yet), so none is lost
-- without a trace: one still without a result when the server starts was cut off by a restart (src/patient-texts.ts).
ALTER TABLE sms_outbox ALTER COLUMN sent DROP NOT NULL;
-- Reception was told "jest wysyłany" and the text then failed, or nobody knows whether it went out: it is on
-- "Do obsłużenia" ("Przypomnienia SMS") until someone ticks it off. Never set for the automatic texts.
ALTER TABLE sms_outbox ADD COLUMN IF NOT EXISTS needs_attention boolean NOT NULL DEFAULT false;
ALTER TABLE sms_outbox ADD COLUMN IF NOT EXISTS handled_by integer REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE sms_outbox ADD COLUMN IF NOT EXISTS handled_at timestamptz;
CREATE INDEX IF NOT EXISTS sms_outbox_attention ON sms_outbox (created_at) WHERE needs_attention;
