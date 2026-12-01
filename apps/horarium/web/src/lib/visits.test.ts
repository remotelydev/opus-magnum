import assert from "node:assert/strict";
import { test } from "node:test";
import { splitVisits, statusActions } from "./visits.ts";

const now = Date.parse("2026-12-01T08:00:00Z");
const v = (id: number, startsAt: string, status: "booked" | "confirmed" | "done" | "no_show" | "cancelled") => ({ id, startsAt, status });

test("a visit closed before its booked time is history, not upcoming", () => {
  const { upcoming, past } = splitVisits(
    [
      v(1, "2026-12-01T10:00:00Z", "confirmed"),
      v(2, "2026-12-01T09:15:00Z", "done"),
      v(3, "2026-12-01T09:00:00Z", "no_show"),
      v(4, "2026-11-20T09:00:00Z", "confirmed"),
    ],
    now,
  );
  assert.deepEqual(upcoming.map((a) => a.id), [1]);
  assert.deepEqual(past.map((a) => a.id), [2, 3, 4]);
});

test("\"Pacjent przyszedł\" is offered on the visit's day for a booked or confirmed patient visit, first in the row", () => {
  assert.deepEqual(statusActions("booked", true, true), ["arrived", "confirmed", "done", "no_show", "cancelled"]);
  assert.deepEqual(statusActions("confirmed", true, true)[0], "arrived");
  assert.ok(!statusActions("confirmed", true, false).includes("arrived"), "not ahead of the visit's day");
  assert.ok(!statusActions("booked", false, true).includes("arrived"), "not on a block without a patient");
  assert.ok(!statusActions("done", true, true).includes("arrived"));
  assert.ok(!statusActions("no_show", true, true).includes("arrived"));
  // Once in: close the visit or cancel it; "Cofnij „Obecny”" is its own button.
  assert.deepEqual(statusActions("arrived", true, true), ["done", "cancelled"]);
});
