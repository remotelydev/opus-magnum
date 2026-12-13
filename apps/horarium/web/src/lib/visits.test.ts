import assert from "node:assert/strict";
import { test } from "node:test";
import { appointmentLabel, isNote, splitVisits, statusActionLabel, statusActions } from "./visits.ts";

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

test("a note in the calendar is named by its text, a visit by the patient, a patientless block as such", () => {
  const base = { notes: null, patientName: null, title: null };
  assert.equal(appointmentLabel({ ...base, kind: "note", notes: "  Oddzwonić do p. Nowak " }), "Oddzwonić do p. Nowak");
  assert.equal(appointmentLabel({ ...base, kind: "note" }), "Notatka");
  assert.equal(appointmentLabel({ ...base, kind: "visit", patientName: "Jan Kowalski", notes: "x" }), "Jan Kowalski");
  assert.equal(appointmentLabel({ ...base, title: "Przerwa" }), "Przerwa");
  assert.equal(appointmentLabel(base), "Blokada");
  assert.equal(isNote({ kind: "note" }), true);
  assert.equal(isNote({}), false);
});

test("a visit from the bot is confirmed in its own box; the status buttons only cancel it", () => {
  assert.deepEqual(statusActions("tentative", true, true), ["cancelled"]);
  assert.deepEqual(statusActions("tentative", false, false), ["cancelled"]);
});

test("status buttons say what they do, not the status they set", () => {
  assert.equal(statusActionLabel("cancelled", "confirmed"), "Odwołaj");
  assert.equal(statusActionLabel("confirmed", "booked"), "Potwierdź");
  assert.equal(statusActionLabel("booked", "confirmed"), "Cofnij potwierdzenie");
  assert.equal(statusActionLabel("booked", "cancelled"), "Przywróć wizytę");
  assert.equal(statusActionLabel("booked", "no_show"), "Przywróć wizytę");
  assert.equal(statusActionLabel("arrived", "booked"), "Pacjent przyszedł");
});
