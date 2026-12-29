-- "Scal karty": two cards of one person (e.g. a new card set up after a change of phone number) become one. The card
-- kept gets the other's visits, chart, files, plans and the rest; the other card is not deleted but archived and
-- points to the card kept, so an old link still leads to the patient. Every merge can be undone.

ALTER TABLE patients
  ADD COLUMN IF NOT EXISTS merged_into_id  integer REFERENCES patients(id) ON DELETE SET NULL,
  -- Numbers of the cards merged into this one, other than its own: still found by the search on the patient list.
  ADD COLUMN IF NOT EXISTS previous_phones text[] NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS patients_merged_into_idx ON patients (merged_into_id) WHERE merged_into_id IS NOT NULL;

-- One row per merge: which rows moved from the merged card to the kept one (ids per table), and which columns of the
-- kept card changed (before and after), so "Cofnij scalenie" puts back exactly that and nothing added since.
CREATE TABLE IF NOT EXISTS patient_merges (
  id             serial PRIMARY KEY,
  kept_id        integer NOT NULL REFERENCES patients(id),
  merged_id      integer NOT NULL REFERENCES patients(id),
  merged_by      integer REFERENCES users(id) ON DELETE SET NULL,
  merged_at      timestamptz NOT NULL DEFAULT now(),
  moved          jsonb NOT NULL,
  changed        jsonb NOT NULL,
  -- The merged card's archive mark before the merge, put back by an undo.
  was_archived_at timestamptz,
  was_archived_by integer,
  undone_at      timestamptz,
  undone_by      integer REFERENCES users(id) ON DELETE SET NULL,
  CHECK (kept_id <> merged_id)
);
CREATE INDEX IF NOT EXISTS patient_merges_kept_idx ON patient_merges (kept_id) WHERE undone_at IS NULL;

-- "To różne osoby": a proposed pair someone checked; it is not proposed again. Smaller id first.
CREATE TABLE IF NOT EXISTS patient_duplicate_dismissals (
  low_id       integer NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  high_id      integer NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  dismissed_by integer REFERENCES users(id) ON DELETE SET NULL,
  dismissed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (low_id, high_id),
  CHECK (low_id < high_id)
);
