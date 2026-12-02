-- Treatment stages ("Etapy leczenia"): steps of a longer treatment that are booked in the calendar but are not
-- items of the price list, e.g. a denture try-in or removing stitches. They live in the same services table so
-- the calendar, treatment plans and statistics treat them like any service, with priced = false: no price, never
-- on the clinic website, and not offered as a line to charge when the visit is closed.
ALTER TABLE services ADD COLUMN IF NOT EXISTS priced boolean NOT NULL DEFAULT true;

-- The stages the doctors asked for. Lengths are a first guess; an admin changes them on "Usługi i cennik".
INSERT INTO services (category, name, duration_minutes, price_min, price_max, show_online, priced, sort_order)
SELECT 'Etapy leczenia', v.name, v.minutes, NULL, NULL, false, false, v.sort
  FROM (VALUES
    ('Wzorniki zwarciowe', 30, 1),
    ('Przymiarka protezy próbnej', 30, 2),
    ('Oddanie protezy', 30, 3),
    ('Przymiarka podbudowy protetycznej', 30, 4),
    ('Usunięcie szwów', 15, 5),
    ('Odsłonięcie implantu', 30, 6),
    ('Kontrola pozabiegowa', 15, 7)
  ) AS v(name, minutes, sort)
 WHERE NOT EXISTS (SELECT 1 FROM services s WHERE lower(s.name) = lower(v.name));
