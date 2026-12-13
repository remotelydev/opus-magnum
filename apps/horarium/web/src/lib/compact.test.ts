import assert from "node:assert/strict";
import { test } from "node:test";
import { compactAxis, compactDayLabel, compactDays, compactWeek, workingInWeek } from "./compact.ts";
import { fromClinicTime } from "./time.ts";

const at = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return fromClinicTime(date, h! * 60 + m!).toISOString();
};
const work = (staffId: number, date: string, from: string, to: string, siteId = "turek", kind: "work" | "absence" = "work") => ({
  staffId,
  siteId,
  startsAt: at(date, from),
  endsAt: at(date, to),
  kind,
});
const visit = (staffId: number, date: string, from: string, to: string, status = "booked", kind?: string) =>
  ({ staffId, siteId: "turek", startsAt: at(date, from), endsAt: at(date, to), status, kind }) as never;

const MON = "2026-12-14";
const TUE = "2026-12-15";

test("each chosen person gets their hours, visits and how full the hours are", () => {
  const [day] = compactDays(
    [MON],
    [1, 2, 3],
    [work(1, MON, "08:00", "12:00"), work(1, MON, "13:00", "16:00", "poddebice"), work(2, MON, "09:00", "17:00")],
    [visit(1, MON, "08:00", "09:00"), visit(1, MON, "08:30", "09:30"), visit(1, MON, "13:00", "14:00"), visit(2, MON, "10:00", "11:00", "cancelled")],
  );
  assert.deepEqual(day!.off, [3]);
  const [a, b] = day!.rows;
  assert.equal(a!.hours, "8:00–12:00, 13:00–16:00");
  assert.deepEqual(a!.work.map((w) => w.siteId), ["turek", "poddebice"]);
  assert.equal(a!.visits.length, 3);
  // 2.5 h of 7 h booked, the overlapping visits counted once.
  assert.equal(Math.round(a!.booked! * 100), 36);
  assert.equal(b!.visits.length, 0, "a cancelled visit is not shown");
  assert.equal(b!.booked, 0);
});

test("a visit outside the schedule and an absence still give the person a row", () => {
  const [day] = compactDays([MON], [1, 2], [work(2, MON, "00:00", "23:59", "turek", "absence")], [visit(1, MON, "18:00", "18:30")]);
  assert.equal(day!.rows.length, 2);
  assert.equal(day!.rows[0]!.hours, "");
  assert.equal(day!.rows[0]!.booked, null);
  assert.equal(day!.rows[1]!.absent, true);
});

test("notes in the calendar are not visits", () => {
  const [day] = compactDays([MON], [1], [], [visit(1, MON, "10:00", "10:15", "booked", "note")]);
  assert.deepEqual(day!.off, [1]);
});

test("the week drops Sunday when nobody chosen has anything then", () => {
  assert.equal(compactWeek(MON, [1], [work(1, TUE, "08:00", "16:00")], []).length, 6);
  assert.equal(compactWeek(MON, [1], [work(1, "2026-12-20", "08:00", "12:00")], []).length, 7);
});

test("the bars span at least 8–18, widened to whole hours", () => {
  assert.deepEqual(compactAxis([]), { from: 480, to: 1080 });
  const days = compactDays([MON], [1], [work(1, MON, "07:30", "19:15")], []);
  assert.deepEqual(compactAxis(days), { from: 420, to: 1200 });
});

test("'wg grafiku' for a week is anyone working or booked on any of its days", () => {
  const ids = workingInWeek(
    MON,
    [work(1, TUE, "08:00", "16:00"), work(2, "2026-12-21", "08:00", "16:00"), work(3, MON, "00:00", "23:59", "turek", "absence")],
    [visit(4, "2026-12-19", "10:00", "11:00"), visit(5, MON, "10:00", "11:00", "cancelled")],
  );
  assert.deepEqual([...ids].sort(), [1, 4]);
});

test("a day's heading is short enough for a phone", () => {
  assert.equal(compactDayLabel(MON), "Pon 14.12");
  assert.equal(compactDayLabel("2026-12-20"), "Niedz 20.12");
});
