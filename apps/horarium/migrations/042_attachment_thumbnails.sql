-- A small JPEG of a photo on the patient card, made in the browser (web/src/lib/thumbnails.ts), so the card does
-- not download every original. Null (Versum photos, older uploads): the card shows the original. `data` stays the photo itself.
ALTER TABLE patient_attachments ADD COLUMN IF NOT EXISTS thumbnail bytea;
