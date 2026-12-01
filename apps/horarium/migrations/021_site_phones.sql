-- Each clinic's phone number, for the {telefon} placeholder in the texts to patients ("W razie pytań
-- zadzwoń: ..."), so a patient gets the number of the clinic their visit is in.
ALTER TABLE sites ADD COLUMN IF NOT EXISTS phone text;
UPDATE sites SET phone = '690649589' WHERE id = 'turek' AND phone IS NULL;
UPDATE sites SET phone = '690512141' WHERE id = 'poddebice' AND phone IS NULL;
