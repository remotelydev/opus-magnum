-- Visits overlapping a period (the calendar, the overlap check, the bot's free times). A btree on starts_at has no
-- lower bound to use for that, as a visit may have any length, so those reads went through every visit ever made.
CREATE INDEX IF NOT EXISTS appointments_time_idx ON appointments USING gist (tstzrange(starts_at, ends_at));
