-- The dental chart (odontogram) on the patient card: doctors mark pathologies, what is already in the mouth
-- and planned treatment on teeth and surfaces. Marks live next to the entries imported from Versum, in the
-- same table; what a mark may say is defined in src/dental-chart.ts.
--
-- kind is null on rows imported from Versum: the app reads those through classifyVersum() from their
-- diagnosis and treatment, so a re-import keeps working unchanged. Marks are never deleted: a mark added by
-- mistake is removed (removed_at), one that is no longer true (caries filled) is resolved (resolved_at).
ALTER TABLE patient_dental_entries
  ADD COLUMN IF NOT EXISTS kind         text CHECK (kind IN ('pathology', 'existing', 'planned')),
  ADD COLUMN IF NOT EXISTS code         text,
  ADD COLUMN IF NOT EXISTS surfaces     text[],                -- M O D B L; empty = whole tooth
  ADD COLUMN IF NOT EXISTS created_by   integer REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS done_at      timestamptz,           -- a planned treatment carried out
  ADD COLUMN IF NOT EXISTS done_by      integer REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS resolved_at  timestamptz,           -- no longer true of the tooth
  ADD COLUMN IF NOT EXISTS resolved_by  integer REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS removed_at   timestamptz,           -- added by mistake; hidden, kept for the record
  ADD COLUMN IF NOT EXISTS removed_by   integer REFERENCES users(id) ON DELETE SET NULL,
  -- The treatment plan item this planned mark belongs to (treatment_plan_items, added separately).
  ADD COLUMN IF NOT EXISTS plan_item_id integer;
ALTER TABLE patient_dental_entries ALTER COLUMN recorded_at SET DEFAULT now();
