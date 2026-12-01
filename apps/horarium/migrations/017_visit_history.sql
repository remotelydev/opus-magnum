-- Visit history: finds the Versum record of an imported visit (import_refs is keyed by the Versum id, the
-- history looks it up by the visit). Only a new index: no visit row changes. import_refs is written by the
-- import scripts only, so the short write lock while it builds does not touch reception.
CREATE INDEX IF NOT EXISTS import_refs_entity_idx ON import_refs (entity, entity_id);
