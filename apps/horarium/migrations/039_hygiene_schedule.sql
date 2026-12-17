-- Higieny: a calendar column whose hours repeat every second week and that can work in both clinics at once
-- (Fridays: Poddębice 9–18 every week, Turek 14–20 every other week).

-- A range of the weekly pattern can repeat every N weeks, from a given day on. `valid_from` is the first day the
-- range applies; with every_weeks = 2 the week of `valid_from` is a working week, the next one is not, and so on.
ALTER TABLE work_patterns
  ADD COLUMN IF NOT EXISTS every_weeks smallint NOT NULL DEFAULT 1 CHECK (every_weeks BETWEEN 1 AND 4),
  ADD COLUMN IF NOT EXISTS valid_from  date;
ALTER TABLE work_patterns DROP CONSTRAINT IF EXISTS work_patterns_cycle_start;
ALTER TABLE work_patterns ADD CONSTRAINT work_patterns_cycle_start CHECK (every_weeks = 1 OR valid_from IS NOT NULL);

-- Visits of one column clash only within one clinic: a Turek and a Poddębice hygiene visit at the same hour are
-- two chairs. A person still cannot be in both at once: the app refuses that (assertFree checks people across sites).
ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_no_overlap;
ALTER TABLE appointments ADD CONSTRAINT appointments_no_overlap EXCLUDE USING gist (
  staff_id WITH =,
  site_id WITH =,
  tstzrange(starts_at, ends_at) WITH &&
) WHERE (status NOT IN ('cancelled', 'no_show', 'deleted') AND NOT overlap_allowed AND kind = 'visit');
