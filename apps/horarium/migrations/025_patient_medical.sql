-- The doctor's panel on the patient card: what matters before treatment, kept apart from the visit notes so it is
-- always in view. Free text written by the clinic (doctors, hygienists, reception); allergies show in red and
-- anticoagulants are a field of their own, because they change how an extraction or implant is planned.
ALTER TABLE patients ADD COLUMN IF NOT EXISTS general_diseases text;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS medications text;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS anticoagulants text;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS allergies text;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS medical_other text;
-- Last radiographs, so nobody searches the visits and two X-ray programs for them.
ALTER TABLE patients ADD COLUMN IF NOT EXISTS last_cbct_on date;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS last_opg_on date;
-- A discreet staff-only mark (shown as a small symbol; the reason only on hover): codes from a fixed list of
-- organisational or communication difficulties, plus an optional note.
ALTER TABLE patients ADD COLUMN IF NOT EXISTS attention text[] NOT NULL DEFAULT '{}';
ALTER TABLE patients ADD COLUMN IF NOT EXISTS attention_note text;
