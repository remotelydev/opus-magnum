import assert from "node:assert/strict";
import { test } from "node:test";
import { shortHours, shortName, splitTitle } from "./compact.ts";

test("a narrow column's name leaves the title out and puts the surname under the first name", () => {
  assert.deepEqual(shortName("lek. dent. Anna Wróblewska"), ["Anna", "Wróblewska"]);
  assert.deepEqual(shortName("hig. stom. Natalia Michalak"), ["Natalia", "Michalak"]);
  assert.deepEqual(shortName("Higienizacja"), ["Higienizacja", ""]);
  assert.deepEqual(shortName("Anna Maria Nowak"), ["Anna Maria", "Nowak"]);
});

test("hours drop the ':00' so they fit a narrow column", () => {
  assert.equal(shortHours("8:00–14:00"), "8–14");
  assert.equal(shortHours("8:30–14:00, 15:00–18:15"), "8:30–14, 15–18:15");
});

test("a column head puts the title above the name", () => {
  assert.deepEqual(splitTitle("lek. dent. Anna Wróblewska"), ["lek. dent.", "Anna Wróblewska"]);
  assert.deepEqual(splitTitle("Higienizacja"), ["", "Higienizacja"]);
  assert.deepEqual(splitTitle("dr n. med."), ["", "dr n. med."]);
});
