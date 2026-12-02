import assert from "node:assert/strict";
import { test } from "node:test";
import { attentionText, hasAttention } from "./attention.ts";
import { isMedicalEmpty, radiographDate } from "./medical.ts";
import { clampWidth } from "./useResizableWidth.ts";

test("radiographDate: the date and how long ago, in days, months or years", () => {
  assert.match(radiographDate("2026-12-01", "2026-12-01"), /\(dziś\)$/);
  assert.match(radiographDate("2026-11-30", "2026-12-01"), /\(1 dzień temu\)$/);
  assert.match(radiographDate("2026-11-10", "2026-12-01"), /\(21 dni temu\)$/);
  assert.match(radiographDate("2026-03-12", "2026-12-01"), /\(8 mies\. temu\)$/);
  assert.match(radiographDate("2026-03-02", "2026-12-01"), /\(8 mies\. temu\)$/);
  assert.match(radiographDate("2025-12-01", "2026-12-01"), /\(1 rok temu\)$/);
  assert.match(radiographDate("2023-06-01", "2026-12-01"), /\(3 lata temu\)$/);
  assert.match(radiographDate("2020-06-01", "2026-12-01"), /\(6 lat temu\)$/);
  assert.match(radiographDate("2026-03-12", "2026-12-01"), /^12 mar 2026/);
});

test("isMedicalEmpty: nothing written yet", () => {
  const empty = { generalDiseases: null, medications: null, anticoagulants: null, allergies: null, other: null, lastCbctOn: null, lastOpgOn: null };
  assert.equal(isMedicalEmpty(empty), true);
  assert.equal(isMedicalEmpty({ ...empty, lastOpgOn: "2026-01-02" }), false);
});

test("attention: reasons in the list's order, then the note", () => {
  assert.equal(hasAttention([], null), false);
  assert.equal(hasAttention([], "  "), false);
  assert.equal(hasAttention([], "dzwonić po 16"), true);
  assert.equal(attentionText(["payments", "late"], "dzwonić po 16"), "Często się spóźnia · Zaległości w płatnościach · dzwonić po 16");
});

test("clampWidth: within the limits, leaving room for the calendar", () => {
  assert.equal(clampWidth(500, 280, 960, 1920), 500);
  assert.equal(clampWidth(100, 280, 960, 1920), 280);
  assert.equal(clampWidth(1500, 280, 960, 1920), 960);
  assert.equal(clampWidth(900, 280, 960, 1000), 640);
});
