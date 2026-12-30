import assert from "node:assert/strict";
import { test } from "node:test";
import type { Staff } from "./api.ts";
import { calendarColumns, clickedSite, onlySite, siteColor, siteMismatch, suggestSite } from "./sites.ts";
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

// ---- Which clinic a new visit gets (29.12.2026: Higieny booked in the Turek week landed in Poddębice) --------
// The cases in docs/test-cases-site.md, one test each. The real Higieny schedule (hygiene-schedule.ts):
// Turek Mon 14–20, Turek Tue 8–14 every other week from 22.12, Turek Fri 14–20 every other week from 18.12,
// Poddębice Fri 9–18. 15.01.2027 is a Turek Friday, 22.01 is not.
const hyg = { id: 9, kind: "calendar" as const };
const turekFriday = [block(9, "poddebice", "2027-01-15", 9, 18), block(9, "turek", "2027-01-15", 14, 20)];
const otherFriday = [block(9, "poddebice", "2027-01-22", 9, 18)];
const hygMonday = [block(9, "turek", "2027-01-11", 14, 20)];
// A doctor: Turek Mon 8–14, Poddębice Tue 12–18.
const doc = { id: 3, kind: "person" as const };
const docWeek = [block(3, "turek", "2027-01-11", 8, 14), block(3, "poddebice", "2027-01-12", 12, 18)];

/** What the booking form shows: the clinic filled in, the "pick one" hint, the warning. */
function form(calendarSite: string, blocks: typeof turekFriday, who: typeof hyg | typeof doc, date: string, hour: number) {
  const hint = suggestSite(blocks, who, date, hour * 60);
  const given = clickedSite(calendarSite);
  const site = given ?? hint.siteId ?? "";
  return { site, mustPick: site === "", mismatch: siteMismatch(site, hint) };
}

test("H1 Higieny, Turek chosen, Turek-week Friday 15:00 (both clinics work): Turek, no warning", () => {
  assert.deepEqual(form("turek", turekFriday, hyg, "2027-01-15", 15), { site: "turek", mustPick: false, mismatch: null });
});

test("H2 Higieny, Turek chosen, Friday 10:00 (only Poddębice works): Turek stays, with a warning", () => {
  assert.deepEqual(form("turek", turekFriday, hyg, "2027-01-15", 10), { site: "turek", mustPick: false, mismatch: ["poddebice"] });
  assert.deepEqual(form("turek", otherFriday, hyg, "2027-01-22", 15), { site: "turek", mustPick: false, mismatch: ["poddebice"] });
});

test("H3 Higieny, Poddębice chosen, Turek-week Friday 19:00 (only Turek works): Poddębice, with a warning", () => {
  assert.deepEqual(form("poddebice", turekFriday, hyg, "2027-01-15", 19), { site: "poddebice", mustPick: false, mismatch: ["turek"] });
});

test("H4 Higieny, Wszystkie, Friday: one clinic at that hour is filled in, both or none must be picked", () => {
  assert.deepEqual(form("all", turekFriday, hyg, "2027-01-15", 10), { site: "poddebice", mustPick: false, mismatch: null });
  assert.deepEqual(form("all", turekFriday, hyg, "2027-01-15", 19), { site: "turek", mustPick: false, mismatch: null });
  assert.equal(form("all", turekFriday, hyg, "2027-01-15", 15).mustPick, true);
  assert.equal(form("all", turekFriday, hyg, "2027-01-15", 8).mustPick, true);
});

test("H5 Higieny, Wszystkie, Monday 9:00 (outside the 14–20 hours): nothing guessed from the day", () => {
  assert.equal(form("all", hygMonday, hyg, "2027-01-11", 9).mustPick, true);
  assert.equal(form("all", hygMonday, hyg, "2027-01-11", 15).site, "turek");
});

test("H6 Higieny, Turek chosen, Wednesday (no hours anywhere): Turek, no warning", () => {
  assert.deepEqual(form("turek", [], hyg, "2027-01-13", 10), { site: "turek", mustPick: false, mismatch: null });
});

test("L1 doctor, Turek chosen, Monday in hours: Turek, no warning", () => {
  assert.deepEqual(form("turek", docWeek, doc, "2027-01-11", 9), { site: "turek", mustPick: false, mismatch: null });
});

test("L2 doctor, Turek chosen, Tuesday when they work in Poddębice: Turek stays, with a warning", () => {
  assert.deepEqual(form("turek", docWeek, doc, "2027-01-12", 13), { site: "turek", mustPick: false, mismatch: ["poddebice"] });
});

test("L3 doctor, Wszystkie: the schedule's clinic, also after hours that day; a day off must be picked", () => {
  assert.equal(form("all", docWeek, doc, "2027-01-12", 13).site, "poddebice");
  assert.equal(form("all", docWeek, doc, "2027-01-11", 16).site, "turek");
  assert.equal(form("all", docWeek, doc, "2027-01-13", 10).mustPick, true);
});

test("the week view shows only the chosen clinic's hours and visits, both with Wszystkie", () => {
  assert.deepEqual(onlySite(turekFriday, "turek").map((b) => b.siteId), ["turek"]);
  assert.deepEqual(onlySite(turekFriday, "poddebice").map((b) => b.siteId), ["poddebice"]);
  assert.equal(onlySite(turekFriday, "all").length, 2);
});
