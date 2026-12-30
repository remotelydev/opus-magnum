import assert from "node:assert/strict";
import { test } from "node:test";
import { fromClinicTime } from "./time.ts";
import { dayLabel, dayPlan, formatWeek, mondayOf, siteAt, weekDays } from "./week.ts";

const at = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return fromClinicTime(date, h! * 60 + m!).toISOString();
};
const block = (siteId: string, date: string, from: string, to: string, kind: "work" | "absence" = "work") => ({
  siteId,
  startsAt: at(date, from),
  endsAt: at(date, to),
  kind,
});

test("the week starts on Monday, Sunday shows only when something happens then", () => {
  assert.equal(mondayOf("2026-12-03"), "2026-11-30");
  assert.equal(mondayOf("2026-12-06"), "2026-11-30"); // a Sunday belongs to the week before
  const days = weekDays("2026-11-30", [], []);
  assert.deepEqual(days, ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
  assert.equal(weekDays("2026-11-30", [block("turek", "2026-12-06", "09:00", "12:00")], []).length, 7);
  assert.equal(weekDays("2026-11-30", [], [{ startsAt: at("2026-12-06", "10:00"), status: "booked" }]).length, 7);
  assert.equal(weekDays("2026-11-30", [], [{ startsAt: at("2026-12-06", "10:00"), status: "cancelled" }]).length, 6);
});

test("the week's title names the month once, or both months and years across a boundary", () => {
  assert.equal(formatWeek("2026-12-07"), "7–13 grudnia 2026");
  assert.equal(formatWeek("2026-11-30"), "30 listopada – 6 grudnia 2026");
  assert.equal(formatWeek("2026-12-28"), "28 grudnia 2026 – 3 stycznia 2027");
  assert.equal(dayLabel("2026-12-01"), "wt. 1.12");
  assert.equal(dayLabel("2026-12-06"), "niedz. 6.12");
});

test("a day's plan: the clinic and hours of work, and whether the person is away", () => {
  const blocks = [
    block("poddebice", "2026-12-01", "13:00", "18:00"),
    block("poddebice", "2026-12-01", "08:00", "12:00"),
    block("turek", "2026-12-02", "08:00", "16:00", "absence"),
  ];
  assert.deepEqual(dayPlan("2026-12-01", blocks), { siteId: "poddebice", hours: "8:00–12:00, 13:00–18:00", absent: false });
  assert.deepEqual(dayPlan("2026-12-02", blocks), { siteId: null, hours: "", absent: true });
  assert.deepEqual(dayPlan("2026-12-03", blocks), { siteId: null, hours: "", absent: false });
});

test("a new term goes to the clinic whose hours cover it, else that day's clinic, else the fallback", () => {
  const blocks = [block("poddebice", "2026-12-01", "08:00", "12:00"), block("turek", "2026-12-02", "08:00", "16:00")];
  assert.equal(siteAt("2026-12-01", 9 * 60, blocks, "turek"), "poddebice");
  assert.equal(siteAt("2026-12-01", 17 * 60, blocks, "turek"), "poddebice"); // after hours, same day's clinic
  assert.equal(siteAt("2026-12-02", 12 * 60, blocks, "poddebice"), "turek");
  assert.equal(siteAt("2026-12-03", 10 * 60, blocks, "poddebice"), "poddebice"); // day off: keep the visit's clinic
  assert.equal(siteAt("2026-12-01", 9 * 60, [block("turek", "2026-12-01", "08:00", "12:00", "absence")], "poddebice"), "poddebice");
});

test("a visit moved to a time with hours in both clinics (Higieny on a Turek Friday) keeps its own clinic", () => {
  const friday = [block("poddebice", "2027-01-08", "09:00", "18:00"), block("turek", "2027-01-08", "14:00", "20:00")];
  assert.equal(siteAt("2027-01-08", 15 * 60, friday, "turek"), "turek");
  assert.equal(siteAt("2027-01-08", 15 * 60, friday, "poddebice"), "poddebice");
  assert.equal(siteAt("2027-01-08", 10 * 60, friday, "turek"), "poddebice"); // only Poddębice then
  assert.equal(siteAt("2027-01-08", 8 * 60, friday, "turek"), "turek"); // before hours, works in both that day
});
