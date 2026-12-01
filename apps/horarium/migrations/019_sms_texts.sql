-- The wording of the texts sent to patients, as admins changed it on the "Przypomnienia SMS" page.
-- One row per changed text; a text with no row uses the default in src/sms-texts.ts.
CREATE TABLE IF NOT EXISTS sms_texts (
  key text PRIMARY KEY,
  body text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
