-- Bartosz (30.12.2026): Aleksandra Kaczmarkiewicz, like Paweł Trumpus and Bartosz Matusiak, gets only specialist
-- consultations from the reception bot, never an ordinary visit. Matched by name, so other databases are left as
-- they are. Editable afterwards on "Pracownicy" ("Tylko wizyty specjalistyczne").
UPDATE staff SET bot_specialist_only = true
 WHERE kind = 'person' AND name ILIKE '%Aleksandra%Kaczmarkiewicz%' AND NOT bot_specialist_only;
