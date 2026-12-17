import assert from "node:assert/strict";
import { test } from "node:test";
import type { Staff } from "./api.ts";
import { calendarColumns, siteColor, suggestSite } from "./sites.ts";
import { fromClinicTime } from "./time.ts";

const person = (id: number, sites: string[]): Staff => ({
  id,
  name: `Osoba ${id}`,
  kind: "person",
  title: null,
  phone: null,
  email: null,
  active: true,
  sortOrder: id,
  color: null,
  sites,
});

test("one column per ticked person, every clinic's visits in it", () => {
  const cols = calendarColumns([person(1, ["turek"]), person(2, ["turek", "poddebice"])]);
  assert.deepEqual(
    cols.map((c) => [c.key, c.siteId]),
    [
      ["1", null],
      ["2", null],
    ],
  );
});

test("each clinic has its own colour", () => {
  assert.notEqual(siteColor("turek"), siteColor("poddebice"));
});

// Higieny on Friday 18.12.2026: Poddębice 9–18, Turek 14–20 (a Turek week).
const block = (staffId: number, siteId: string, date: string, from: number, to: number) => ({
  id: from,
  staffId,
  siteId,
  startsAt: fromClinicTime(date, from * 60).toISOString(),
  endsAt: fromClinicTime(date, to * 60).toISOString(),
  kind: "work" as const,
});
const friday = [block(9, "poddebice", "2026-12-18", 9, 18), block(9, "turek", "2026-12-18", 14, 20)];
const higieny = { id: 9, kind: "calendar" as const };

test("suggestSite: the clinic is filled in only when the schedule names one clinic at that time", () => {
  assert.deepEqual(suggestSite(friday, higieny, "2026-12-18", 10 * 60), { siteId: "poddebice", reason: "schedule" });
  assert.deepEqual(suggestSite(friday, higieny, "2026-12-18", 18 * 60), { siteId: "turek", reason: "schedule" });
  // 14:00–18:00 both clinics: nothing filled in.
  assert.deepEqual(suggestSite(friday, higieny, "2026-12-18", 15 * 60), { siteId: null, reason: "both", sites: ["poddebice", "turek"] });
  // Outside the schedule: nothing filled in either, also for a calendar working in one clinic that day.
  assert.equal(suggestSite(friday, higieny, "2026-12-18", 8 * 60).siteId, null);
  assert.equal(suggestSite([block(9, "turek", "2026-12-21", 14, 20)], higieny, "2026-12-21", 9 * 60).reason, "outside");
});

test("suggestSite: a person outside their hours gets the clinic they work in that day", () => {
  const ewa = { id: 2, kind: "person" as const };
  const monday = [block(2, "turek", "2026-12-21", 8, 14), block(9, "poddebice", "2026-12-21", 8, 14)];
  assert.deepEqual(suggestSite(monday, ewa, "2026-12-21", 16 * 60), { siteId: "turek", reason: "day" });
  assert.deepEqual(suggestSite(monday, ewa, "2026-12-22", 9 * 60), { siteId: null, reason: "outside", sites: [] });
});
