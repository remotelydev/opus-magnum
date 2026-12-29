import assert from "node:assert/strict";
import { test } from "node:test";
import type { MergeSide } from "./api.ts";
import { compareCards, fieldText, normName, plural, sameName } from "./duplicates.ts";

test("sameName: case, Polish marks and spaces do not matter, an empty name never matches", () => {
  assert.equal(normName(" Łukasz Żółć-Ćma "), "lukaszzolccma");
  assert.ok(sameName({ firstName: "Anna", lastName: "Zielińska" }, { firstName: "anna ", lastName: "ZIELINSKA" }));
  assert.ok(!sameName({ firstName: "Anna", lastName: "Zielińska" }, { firstName: "Hanna", lastName: "Zielińska" }));
  assert.ok(!sameName({ firstName: "", lastName: "Kos" }, { firstName: "", lastName: "Kos" }));
});

const side = (fields: Partial<MergeSide["fields"]>): MergeSide =>
  ({ id: 1, mergedIntoId: null, archivedAt: null, createdAt: null, hasMedical: false, visits: 0, firstVisit: null, lastVisit: null,
     dentalEntries: 0, files: 0, plans: 0, phoneConsultations: 0, fields }) as MergeSide;

test("compareCards: different values to choose, empty ones filled from the other card", () => {
  const kept = side({ firstName: "Ewa", phone: "+48 600 100 200", email: null, city: "Turek", smsConsent: true });
  const other = side({ firstName: "ewa", phone: "600100200", email: "e@x.pl", city: "Koło", smsConsent: false });
  const { choose, filled } = compareCards(kept, other);
  assert.deepEqual(choose, ["city", "smsConsent"]);
  assert.deepEqual(filled, ["email"]);
});

test("fieldText and plural", () => {
  assert.equal(fieldText("smsConsent", false), "nie");
  assert.equal(fieldText("gender", "female"), "kobieta");
  assert.equal(fieldText("email", null), "—");
  assert.equal(plural(1, "wizyta", "wizyty", "wizyt"), "1 wizyta");
  assert.equal(plural(3, "wizyta", "wizyty", "wizyt"), "3 wizyty");
  assert.equal(plural(12, "wizyta", "wizyty", "wizyt"), "12 wizyt");
  assert.equal(plural(22, "wizyta", "wizyty", "wizyt"), "22 wizyty");
});
