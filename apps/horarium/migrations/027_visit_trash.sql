-- "Kosz": anyone at the desk or in the surgery can delete a patient's visit, and bring it back from the
-- bin (as in Versum). A deleted visit keeps status 'deleted' (hidden everywhere, as before for notes and
-- visits removed in Versum); these columns say when and by whom, and what it was before, so "Przywróć"
-- puts it back as it was. Rows deleted in Versum before the move have no deleted_at and stay out of the bin.
ALTER TABLE appointments
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by integer REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN deleted_from_status text;

CREATE INDEX appointments_trash_idx ON appointments (deleted_at DESC) WHERE status = 'deleted' AND deleted_at IS NOT NULL;
