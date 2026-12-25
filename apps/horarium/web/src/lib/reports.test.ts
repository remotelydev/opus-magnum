import assert from "node:assert/strict";
import { test } from "node:test";
import { currentPeriod, describePeriod, formatCashTime, formatDate, formatDuration, parseDate, percent, periodRange, stepPeriod, switchUnit, toCsv } from "./reports.ts";

test("periodRange: full weeks from Monday, months and years; the running one ends today", () => {
  const today = "2026-12-13";
  assert.deepEqual(periodRange({ unit: "day", anchor: "2026-11-24" }, today), { from: "2026-11-24", to: "2026-11-24" });
  assert.deepEqual(periodRange({ unit: "week", anchor: "2026-11-24" }, today), { from: "2026-11-23", to: "2026-11-29" });
  assert.deepEqual(periodRange({ unit: "week", anchor: "2026-12-10" }, "2026-12-10"), { from: "2026-12-07", to: "2026-12-10" });
  assert.deepEqual(periodRange({ unit: "month", anchor: "2026-02-14" }, today), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(periodRange({ unit: "month", anchor: today }, today), { from: "2026-12-01", to: "2026-12-13" });
  assert.deepEqual(periodRange({ unit: "year", anchor: "2025-06-01" }, today), { from: "2025-01-01", to: "2025-12-31" });
  assert.deepEqual(periodRange({ unit: "year", anchor: today }, today), { from: "2026-01-01", to: "2026-12-13" });
  assert.deepEqual(periodRange({ unit: "range", from: "2026-01-05", to: "2026-03-01" }, today), { from: "2026-01-05", to: "2026-03-01" });
});

test("stepPeriod: by a day, week, month, year, or a typed range by its own length", () => {
  assert.deepEqual(stepPeriod({ unit: "day", anchor: "2026-12-31" }, 1), { unit: "day", anchor: "2027-01-01" });
  assert.deepEqual(stepPeriod({ unit: "week", anchor: "2026-12-13" }, -1), { unit: "week", anchor: "2026-12-06" });
  assert.deepEqual(stepPeriod({ unit: "month", anchor: "2026-03-31" }, -1), { unit: "month", anchor: "2026-02-28" });
  assert.deepEqual(stepPeriod({ unit: "month", anchor: "2026-01-15" }, -1), { unit: "month", anchor: "2025-12-15" });
  assert.deepEqual(stepPeriod({ unit: "year", anchor: "2024-02-29" }, 1), { unit: "year", anchor: "2025-02-28" });
  assert.deepEqual(stepPeriod({ unit: "range", from: "2026-12-01", to: "2026-12-14" }, 1), { unit: "range", from: "2026-12-15", to: "2026-12-28" });
  assert.deepEqual(stepPeriod({ unit: "range", from: "2026-12-10", to: "2026-12-10" }, -1), { unit: "range", from: "2026-12-09", to: "2026-12-09" });
  // Whole months stay whole months: a quarter steps to the next quarter.
  assert.deepEqual(stepPeriod({ unit: "range", from: "2026-01-01", to: "2026-03-31" }, 1), { unit: "range", from: "2026-04-01", to: "2026-06-30" });
  assert.deepEqual(stepPeriod({ unit: "range", from: "2026-02-01", to: "2026-02-28" }, 1), { unit: "range", from: "2026-03-01", to: "2026-03-31" });
});

test("switchUnit and currentPeriod keep the user where they are", () => {
  const today = "2026-12-13";
  assert.deepEqual(switchUnit({ unit: "month", anchor: "2026-05-20" }, "week", today), { unit: "week", anchor: "2026-05-20" });
  assert.deepEqual(switchUnit({ unit: "month", anchor: "2026-05-20" }, "range", today), { unit: "range", from: "2026-05-01", to: "2026-05-31" });
  assert.deepEqual(switchUnit({ unit: "range", from: "2026-05-01", to: "2026-05-31" }, "day", today), { unit: "day", anchor: "2026-05-31" });
  assert.deepEqual(currentPeriod({ unit: "month", anchor: "2025-01-01" }, today), { unit: "month", anchor: today });
  assert.deepEqual(currentPeriod({ unit: "range", from: "2026-01-01", to: "2026-01-07" }, today), { unit: "range", from: "2026-12-07", to: today });
});

test("parseDate: dates as typed in Poland", () => {
  const today = "2026-12-13";
  assert.equal(parseDate("5.12.2026", today), "2026-12-05");
  assert.equal(parseDate(" 05.12.26 ", today), "2026-12-05");
  assert.equal(parseDate("5.3", today), "2026-03-05");
  assert.equal(parseDate("5.3.", today), "2026-03-05");
  assert.equal(parseDate("5 3 2025", today), "2025-03-05");
  assert.equal(parseDate("5/3/2025", today), "2025-03-05");
  assert.equal(parseDate("5-3-2025", today), "2025-03-05");
  assert.equal(parseDate("2025-03-05", today), "2025-03-05");
  assert.equal(parseDate("29.02.2025", today), null);
  assert.equal(parseDate("29.02.2024", today), "2024-02-29");
  assert.equal(parseDate("13.13.2026", today), null);
  assert.equal(parseDate("jutro", today), null);
  assert.equal(parseDate("", today), null);
});

test("describePeriod and formatDate", () => {
  const today = "2026-12-13";
  assert.equal(formatDate("2026-03-05"), "05.03.2026");
  assert.equal(describePeriod({ unit: "day", anchor: today }, today), "dziś");
  assert.equal(describePeriod({ unit: "day", anchor: "2026-12-12" }, today), "sobota");
  assert.equal(describePeriod({ unit: "week", anchor: "2026-12-02" }, today), "30.11 – 06.12.2026");
  assert.equal(describePeriod({ unit: "week", anchor: "2026-12-30" }, today), "28.12.2026 – 03.01.2027");
  assert.equal(describePeriod({ unit: "month", anchor: "2026-10-31" }, today), "październik 2026");
  assert.equal(describePeriod({ unit: "year", anchor: "2025-10-31" }, today), "2025");
  assert.equal(describePeriod({ unit: "range", from: "2026-12-01", to: "2026-12-14" }, today), "14 dni");
});

test("formatDuration and percent read like Versum", () => {
  assert.equal(formatDuration(135), "2 h 15 min");
  assert.equal(formatDuration(120), "2 h");
  assert.equal(formatDuration(45), "45 min");
  assert.equal(percent(1, 8), "12,5%");
  assert.equal(percent(1, 0), "—");
});

test("formatCashTime: the same text as toLocaleString, on days when the clocks change too", () => {
  assert.equal(formatCashTime("2026-12-01T07:30:00.000Z"), "1.12.2026, 08:30");
  for (const day of ["2026-01-01", "2026-03-29", "2026-07-09", "2026-10-25", "2026-12-31"]) {
    for (let min = 0; min < 24 * 60; min += 15) {
      const at = new Date(Date.parse(`${day}T00:00:00Z`) + min * 60_000);
      const expected = at.toLocaleString("pl-PL", { timeZone: "Europe/Warsaw", dateStyle: "short", timeStyle: "short" });
      assert.equal(formatCashTime(at.toISOString()), expected);
    }
  }
});

test("toCsv: semicolons, decimal commas, quoted text, BOM", () => {
  assert.equal(toCsv([["Pracownik", "Utarg"], ["Kowalska; dr", 1250.5]]), '﻿Pracownik;Utarg\r\n"Kowalska; dr";1250,5\r\n');
});
