# Przypadki testowe: placówka przy zapisie wizyty

Zgłoszenie z 29.12.2026 (Ewelina Gawlak): w widoku tygodnia przy zaznaczonym Turku higieny zapisywały się do
Poddębic. Przyczyna: klik w tygodniu brał placówkę z grafiku obu klinik (w piątek rano higieny pracują w
Poddębicach), a formularz wizyty nie pokazywał pola placówki, więc nie było jej widać ani jak zmienić.

Jak działa teraz:

- Formularz nowej wizyty (także notatki i blokady) zawsze ma pole **Klinika** i zawsze można je zmienić.
- Podpowiedź: placówka wybrana w terminarzu (Turek albo Poddębice). Przy „Wszystkie”: placówka z grafiku,
  jeśli o tej godzinie jest tylko jedna; gdy grafik jest w obu albo nie ma go wcale, pole jest puste i bez
  wyboru wizyta się nie zapisze.
- Gdy wybrana placówka nie ma o tej godzinie grafiku, a druga ma, pod polem jest ostrzeżenie
  „Wg grafiku o tej godzinie: Poddębice. Sprawdź klinikę.” Wybór zostaje taki, jaki jest.
- Widok tygodnia po wybraniu placówki pokazuje tylko jej grafik i jej wizyty. „Wszystkie” pokazuje obie.
- Przeniesienie wizyty na godzinę, w której grafik jest w obu placówkach, zostawia jej placówkę.

Grafik higien (od 17.12.2026): Turek pon. 14–20, Turek wt. 8–14 co 2 tygodnie (5.01, 19.01…),
Turek pt. 14–20 co 2 tygodnie (15.01, 29.01…), Poddębice pt. 9–18 co tydzień.

W podglądzie kalendarz higien nazywa się „Higienizacja”. Automatycznie sprawdzane w
`web/src/lib/sites.test.ts` (H1–H6, L1–L3), `web/src/lib/week.test.ts` i w przeglądarce w
`tools/guardrails/smoke/browser.ts` (przypadek T1).

## Higieny

| # | Terminarz | Gdzie klikam | Oczekiwane |
| --- | --- | --- | --- |
| T1 | Turek, Tydzień, Higienizacja | piątek 22.01, 10:00 (grafik tylko w Poddębicach) | w tygodniu brak pomarańczowego grafiku Poddębic; Klinika: Turek; ostrzeżenie „Wg grafiku… Poddębice” |
| H1 | Turek, Tydzień | piątek 15.01, 15:00 (grafik w obu) | Klinika: Turek, bez ostrzeżenia; po zapisie wizyta w Turku |
| H2 | Turek, Tydzień | piątek 22.01, 15:00 | Klinika: Turek, ostrzeżenie o Poddębicach; można zmienić na Poddębice |
| H3 | Poddębice, Tydzień | piątek 15.01, 19:00 (grafik tylko w Turku) | Klinika: Poddębice, ostrzeżenie o Turku |
| H4 | Wszystkie, Tydzień | piątek 15.01: 10:00 / 19:00 / 15:00 / 8:00 | Poddębice / Turek / puste z podpowiedzią „grafik w obu” / puste „nie ma grafiku”; bez wyboru nie zapisze |
| H5 | Wszystkie, Tydzień | poniedziałek 11.01: 9:00 / 15:00 | puste („nie ma grafiku”) / Turek |
| H6 | Turek, Tydzień | środa 13.01, 10:00 (brak grafiku) | Klinika: Turek, bez ostrzeżenia |
| H7 | Turek, Dzień | piątek 15.01, kolumna higien, 15:00 | Klinika: Turek, pole widoczne i zmienialne |
| H8 | Turek, Tydzień | piątek 15.01, 15:00, druga wizyta obok istniejącej w Turku | obie w Turku; wizyta w Poddębicach o tej samej godzinie nie jest widoczna w tygodniu Turku |
| H9 | Wszystkie, Tydzień | przeciągnij wizytę z Turku na piątek 15.01, 15:00 | zostaje w Turku |
| H10 | Turek, Tydzień | wtorek 5.01 8:00–14:00 i wtorek 12.01 | 5.01 grafik Turku widoczny, 12.01 „wolne” |

## Lekarze

Lekarz pracujący w obu placówkach, np. pon. w Turku 8–14, wt. w Poddębicach 12–18.

| # | Terminarz | Gdzie klikam | Oczekiwane |
| --- | --- | --- | --- |
| L1 | Turek, Tydzień | poniedziałek 9:00 | Klinika: Turek, bez ostrzeżenia |
| L2 | Turek, Tydzień | wtorek 13:00 | wtorek w nagłówku „wolne” (grafik Poddębic ukryty); Klinika: Turek, ostrzeżenie o Poddębicach |
| L3 | Wszystkie, Tydzień | wtorek 13:00 / poniedziałek 16:00 / środa (wolne) | Poddębice / Turek (dzień pracy w Turku) / puste, trzeba wybrać |
| L4 | Turek, Dzień | kolumna lekarza, 9:00 | Klinika: Turek, pole widoczne |
| L5 | Turek, Tydzień | wizyta lekarza w Poddębicach we wtorek | nie widać jej w tygodniu Turku; widać po przełączeniu na Poddębice lub Wszystkie |
| L6 | Turek, Tydzień | lekarz ma wizytę w Poddębicach we wtorek 13:00, zapis w Turku na 13:00 | serwer odmawia („Ten lekarz ma już wizytę w tym czasie”), jak dotąd |
| L7 | karta pacjenta → Umów | dzień wybierany w formularzu | Klinika: placówka z terminarza (przy „Wszystkie” z grafiku); zawsze zmienialna |
