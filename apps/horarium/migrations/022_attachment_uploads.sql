-- Files reception adds to the patient card themselves (scans, X-rays, consents), next to the photos and
-- files imported from Versum. Who added a file: they (or an admin) may delete it again; imported files
-- have no author and stay.
ALTER TABLE patient_attachments ADD COLUMN IF NOT EXISTS added_by integer REFERENCES users(id) ON DELETE SET NULL;
