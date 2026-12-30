import { test } from "node:test";
import assert from "node:assert/strict";
import { filterOptions, fold, matchRanges, moveActive, type ComboboxOption } from "./combobox.ts";

const services: ComboboxOption[] = [
  { value: "1", label: "Ekstrakcja zęba", group: "Chirurgia" },
  { value: "2", label: "Ekstrakcja ósemki", group: "Chirurgia" },
  { value: "3", label: "Wypełnienie kompozytowe", group: "Leczenie zachowawcze" },
  { value: "4", label: "Leczenie kanałowe – ząb trzonowy", group: "Endodoncja" },
  { value: "5", label: "Przegląd stomatologiczny", group: "Profilaktyka" },
  { value: "x", label: "Usługa spoza cennika…", always: true },
];
const values = (list: ComboboxOption[]) => list.map((o) => o.value);

test("fold drops accents, including ł", () => {
  assert.equal(fold("Ząb ŁÓDŹ łuk"), "zab lodz luk");
});

test("an empty query keeps the whole list in order", () => {
  assert.deepEqual(values(filterOptions(services, "  ")), ["1", "2", "3", "4", "5", "x"]);
});

test("typing without accents finds names with them", () => {
  assert.deepEqual(values(filterOptions(services, "zab")), ["4", "x"]);
  assert.deepEqual(values(filterOptions(services, "zeba")), ["1", "x"]);
  assert.deepEqual(values(filterOptions(services, "osemk")), ["2", "x"]);
});

test("every word must fit, in any order, in the name or the group", () => {
  assert.deepEqual(values(filterOptions(services, "zęb ekstr")), ["1", "x"]);
  assert.deepEqual(values(filterOptions(services, "chirurg")), ["1", "2", "x"]);
  assert.deepEqual(values(filterOptions(services, "endo trzon")), ["4", "x"]);
});

test("within a group, names starting with the first word come first", () => {
  const plain = [
    { value: "a", label: "Powtórne leczenie kanałowe" },
    { value: "b", label: "Leczenie kanałowe" },
  ];
  assert.deepEqual(values(filterOptions(plain, "lecz")), ["b", "a"]);
  const oneGroup = [
    { value: "a", label: "Kontrola pozabiegowa", group: "Etapy" },
    { value: "b", label: "Zdjęcie szwów", group: "Etapy" },
  ];
  assert.deepEqual(values(filterOptions(oneGroup, "z")), ["b", "a"]);
});

test("groups stay together, so each heading is shown once", () => {
  // "z" starts "Zdjęcie…" in several groups; ranking them first must not split the groups (30.12.2026: repeated
  // headings with one key left headings without options in the list).
  const list: ComboboxOption[] = [
    { value: "1", label: "Ekstrakcja zęba", group: "Chirurgia" },
    { value: "2", label: "Zdjęcie szwów", group: "Chirurgia" },
    { value: "3", label: "Przegląd", group: "Diagnostyka" },
    { value: "4", label: "Zdjęcie RTG", group: "Diagnostyka" },
  ];
  const groups = filterOptions(list, "z").map((o) => o.group);
  assert.deepEqual(groups, ["Chirurgia", "Chirurgia", "Diagnostyka", "Diagnostyka"]);
  assert.deepEqual(values(filterOptions(list, "z")), ["2", "1", "4", "3"]);
});

test("an option marked always stays when nothing fits", () => {
  assert.deepEqual(values(filterOptions(services, "implant")), ["x"]);
});

test("match ranges point at the typed words in the original text", () => {
  assert.deepEqual(matchRanges("Ekstrakcja zęba", "zeb ekst"), [
    [0, 4],
    [11, 14],
  ]);
  assert.deepEqual(matchRanges("Ekstrakcja", "ekstr ekst"), [[0, 5]]);
  assert.deepEqual(matchRanges("Ekstrakcja", ""), []);
});

test("arrow keys wrap around and an empty list has nothing active", () => {
  assert.equal(moveActive(-1, 3, 1), 0);
  assert.equal(moveActive(-1, 3, -1), 2);
  assert.equal(moveActive(2, 3, 1), 0);
  assert.equal(moveActive(0, 3, -1), 2);
  assert.equal(moveActive(0, 0, 1), -1);
});
