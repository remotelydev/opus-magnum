import assert from "node:assert/strict";
import { test } from "node:test";
import { author, describeChange, formatTerm, headline } from "./visit-history.ts";

test("terms read in clinic time, with the weekday", () => {
  assert.equal(formatTerm({ startsAt: "2025-03-04T09:00:00.000Z", endsAt: "2025-03-04T09:30:00.000Z" }), "wt., 4.03.2025, 10:00–10:30");
  assert.equal(formatTerm({ startsAt: "2025-07-01T08:00:00.000Z", endsAt: "2025-07-01T08:00:00.000Z" }), "wt., 1.07.2025, 10:00");
});

test("each change in one line, old → new", () => {
  assert.equal(
    describeChange({
      field: "time",
      from: { startsAt: "2025-03-04T09:00:00.000Z", endsAt: "2025-03-04T09:30:00.000Z" },
      to: { startsAt: "2025-03-06T11:00:00.000Z", endsAt: "2025-03-06T11:30:00.000Z" },
    }),
    "Termin: wt., 4.03.2025, 10:00–10:30 → czw., 6.03.2025, 12:00–12:30",
  );
  assert.equal(describeChange({ field: "status", from: "booked", to: "cancelled" }), "Status: Umówiona → Odwołana");
  assert.equal(describeChange({ field: "staff", from: "Jan Kowalski", to: "Anna Nowak" }), "Lekarz: Jan Kowalski → Anna Nowak");
  assert.equal(describeChange({ field: "site", from: null, to: null }), "Zmieniono placówkę");
  assert.equal(describeChange({ field: "tags", added: ["pacjent potwierdzony"], removed: [] }), "Etykiety: dodano „pacjent potwierdzony”");
});

test("headline and author", () => {
  const moved = { at: "", by: null, kind: "changed" as const, changes: [{ field: "time" as const, from: null, to: { startsAt: "", endsAt: "" } }] };
  assert.equal(headline(moved), "Przełożona");
  assert.equal(headline({ ...moved, changes: [{ field: "status", from: "booked", to: "cancelled" }] }), "Odwołana");
  assert.equal(headline({ ...moved, changes: [{ field: "status", from: "confirmed", to: "arrived" }] }), "Pacjent przyszedł");
  assert.equal(headline({ ...moved, changes: [{ field: "status", from: "arrived", to: "confirmed" }] }), "Cofnięto „Obecny”");
  assert.equal(describeChange({ field: "status", from: "booked", to: "arrived" }), "Status: Umówiona → Obecny");
  assert.equal(author({ ...moved, via: "sms", note: "Odpowiedź pacjenta na przypomnienie SMS" }), "pacjent (SMS)");
  assert.equal(author({ ...moved, kind: "created", via: "versum" }), "nie wiadomo kto");
});
