-- People added by the Versum import had no colour, so the calendar fell back to eight colours by id
-- and neighbouring doctors could share one. Everyone without a colour gets the Settings palette in
-- column order, so the combined calendar tells doctors apart (visit stripe, column header, hours).
UPDATE staff s
   SET color = (ARRAY['#5b9bd5','#5fc4ad','#3a9ea5','#b18cd9','#7f95e0','#5fb88a',
                      '#e89ab5','#c08a3e','#e57373','#e3b341','#8bc34a','#9c6b8e'])[((r.n - 1) % 12) + 1]
  FROM (SELECT id, row_number() OVER (ORDER BY active DESC, sort_order, id) AS n FROM staff WHERE color IS NULL) r
 WHERE s.id = r.id;
