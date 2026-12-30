-- What each doctor specialises in, for the reception bot (Ola): she tells a caller who does implants, orthodontics
-- and so on, and offers that doctor's free times. A doctor marked "tylko wizyty specjalistyczne" is never offered
-- for an ordinary visit (check-up, filling), only for a specialist one.
ALTER TABLE staff ADD COLUMN IF NOT EXISTS specialties text;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS bot_specialist_only boolean NOT NULL DEFAULT false;

-- The clinic's specialists as Bartosz listed them (30.12.2026). Matched by first name and surname, so a database
-- without these people (demo, tests) is left as it is. Editable afterwards on "Pracownicy".
UPDATE staff st SET specialties = v.specialties, bot_specialist_only = v.specialist_only
  FROM (VALUES
    ('%Bartosz%Matusiak%', 'chirurgia stomatologiczna, implantologia, protetyka', true),
    ('%Pawe_%Trumpus%', 'chirurgia śluzówkowo-dziąsłowa, implantologia, protetyka', true),
    ('%Karolina%Trumpus%', 'periodontologia', false),
    ('%Aleksandra%Kaczmarkiewicz%', 'ortodoncja', false),
    ('%Mariusz%Proniak%', 'chirurgia stomatologiczna, endodoncja, protetyka', false),
    ('%Micha_%Trzos%', 'stomatologia estetyczna', false),
    ('%Agata%Rybka%', 'stomatologia estetyczna', false)
  ) AS v(pattern, specialties, specialist_only)
 WHERE st.kind = 'person' AND st.name ILIKE v.pattern AND st.specialties IS NULL;
