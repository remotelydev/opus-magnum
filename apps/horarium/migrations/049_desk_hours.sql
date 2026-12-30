-- Hours when someone is at a site's reception desk to answer the phone. They can be shorter than the opening
-- hours (Poddębice: doctors work 8-20, the desk is staffed only part of the day). Outside them the phone sends a
-- call that would ring there to the main site's desk (Turek) or takes a callback request. A site with no rows
-- here has no schedule of its own: its desk is taken as staffed whenever the site is open.
CREATE TABLE IF NOT EXISTS desk_hours (
  site_id   text NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  weekday   smallint NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  opens     time NOT NULL,
  closes    time NOT NULL,
  PRIMARY KEY (site_id, weekday),
  CHECK (closes > opens)
);

-- Days that differ: "dziś nie ma rejestracji" (both times null) or other hours on one day.
CREATE TABLE IF NOT EXISTS desk_exceptions (
  site_id   text NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day       date NOT NULL,
  opens     time,
  closes    time,
  note      text,
  PRIMARY KEY (site_id, day),
  CHECK ((opens IS NULL AND closes IS NULL) OR (opens IS NOT NULL AND closes > opens))
);

-- Poddębice's desk as reception gave it on 2026-12-29.
INSERT INTO desk_hours (site_id, weekday, opens, closes)
SELECT 'poddebice', d.weekday, d.opens::time, d.closes::time
  FROM (VALUES (1, '08:00', '20:00'), (2, '08:00', '20:00'), (3, '13:00', '20:30'),
               (4, '10:00', '18:00'), (5, '10:00', '18:00')) AS d(weekday, opens, closes)
 WHERE EXISTS (SELECT 1 FROM sites WHERE id = 'poddebice')
ON CONFLICT DO NOTHING;
