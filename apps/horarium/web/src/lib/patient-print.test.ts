import assert from "node:assert/strict";
import { test } from "node:test";
import type { AppointmentStatus } from "./api.ts";
import { formatAddress, hasPayments, paidTotal, printVisits } from "./patient-print.ts";

const now = Date.parse("2026-12-01T08:00:00Z");
const v = (id: number, startsAt: string, status: AppointmentStatus) => ({ id, startsAt, status });
// Newest first, the way the card's API sends them.
const visits = [
  v(1, "2026-12-10T09:00:00Z", "booked"),
  v(2, "2026-12-05T09:00:00Z", "cancelled"),
  v(3, "2026-12-03T09:00:00Z", "confirmed"),
  v(4, "2026-11-20T09:00:00Z", "done"),
  v(5, "2026-11-10T09:00:00Z", "no_show"),
  v(6, "2026-10-01T09:00:00Z", "cancelled"),
  v(7, "2026-09-01T09:00:00Z", "deleted"),
  v(8, "2026-03-01T09:00:00Z", "done"),
];

test("the printout lists past visits oldest first and leaves out the ones that did not take place", () => {
  const { past, upcoming } = printVisits(visits, now, { withCancelled: false, withUpcoming: true });
  assert.deepEqual(past.map((a) => a.id), [8, 4]);
  assert.deepEqual(upcoming.map((a) => a.id), [3, 1]);
});

test("asked for, cancelled and missed visits are printed too, but never a cancelled one as upcoming", () => {
  const { past, upcoming } = printVisits(visits, now, { withCancelled: true, withUpcoming: true });
  assert.deepEqual(past.map((a) => a.id), [8, 7, 6, 5, 4]);
  assert.deepEqual(upcoming.map((a) => a.id), [3, 1]);
});

test("upcoming visits can be left off", () => {
  assert.deepEqual(printVisits(visits, now, { withCancelled: false, withUpcoming: false }).upcoming, []);
});

test("amounts: present only when the server sent them; the total is rounded to grosze", () => {
  assert.equal(hasPayments([{}, { payments: [] }]), false);
  assert.equal(hasPayments([{ payments: [{ method: "cash", methodLabel: null, amount: 100 }] }]), true);
  assert.equal(
    paidTotal([
      { method: "cash", methodLabel: null, amount: 100.1 },
      { method: "card", methodLabel: "Karta", amount: 200.2 },
    ]),
    300.3,
  );
});

test("address in one line, the country only when not Poland", () => {
  const base = { street: "Kolejowa", houseNumber: "5", unitNumber: "2", postalCode: "62-700", city: "Turek", province: "wielkopolskie", country: "PL" };
  assert.equal(formatAddress(base), "Kolejowa 5/2, 62-700 Turek, wielkopolskie");
  assert.equal(formatAddress({ ...base, unitNumber: null, province: null, country: "DE" }), "Kolejowa 5, 62-700 Turek, DE");
  assert.equal(
    formatAddress({ street: null, houseNumber: null, unitNumber: null, postalCode: null, city: null, province: null, country: null }),
    "",
  );
});
