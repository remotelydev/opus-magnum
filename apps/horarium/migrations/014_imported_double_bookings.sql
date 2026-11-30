-- Versum let the clinic book one person for two patients at once (two chairs, an assistant, a squeezed-in
-- check-up): about 10% of the imported history. Those visits are kept and marked; the no-overlap rule still
-- holds for everything booked in Horarium.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS overlap_allowed boolean NOT NULL DEFAULT false;

ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_no_overlap;
ALTER TABLE appointments ADD CONSTRAINT appointments_no_overlap EXCLUDE USING gist (
  staff_id WITH =,
  tstzrange(starts_at, ends_at) WITH &&
) WHERE (status NOT IN ('cancelled', 'no_show', 'deleted') AND NOT overlap_allowed);
