-- The patient list's search by the start of a name. The database sorts by language rules, so the ordinary index on
-- the names cannot serve LIKE 'kow%'; text_pattern_ops can. The last one is the few double surnames, for a word
-- that starts their second part ("Kowal" finds "Nowak-Kowalska").
CREATE INDEX IF NOT EXISTS patients_last_name_prefix_idx ON patients (lower(last_name) text_pattern_ops);
CREATE INDEX IF NOT EXISTS patients_first_name_prefix_idx ON patients (lower(first_name) text_pattern_ops);
CREATE INDEX IF NOT EXISTS patients_double_surname_idx ON patients (id) WHERE last_name LIKE '%-%';
