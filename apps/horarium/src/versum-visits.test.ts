// Made-up records in the shape the Versum export saves (no real patient data).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { Db } from "./db.js";
import { analyzeAfterImport } from "./import-batches.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";
import { oneChangeEach } from "./test-variants.js";
import { importVisits, normalizeVisit, splitStaffName, type ExportedVisit } from "./versum-visits.js";

const STAFF = [
  { id: 11, name: "Jan  Kowalski Turek" },
  { id: 12, name: "Jan Kowalski Poddębice" },
  { id: 13, name: "Higieny Turek" },
  { id: 14, name: "Rejestracja" },
];
const names = new Map(STAFF.map((s) => [String(s.id), s.name]));

function calendarVisit(id: number, over: Record<string, unknown> = {}): ExportedVisit {
  return {
    id: String(id),
    patient_id: "900",
    calendar: [
      {
        event_id: id,
        start: "2025-03-04T10:00:00.000+01:00",
        end: "2025-03-04T10:45:00.000+01:00",
        customer_id: 900,
        entities: [{ id: 11, type: "employee" }],
        events_services: [{ full_name: "Usługa spoza cennika", employee_ids: [11] }],
        finalized: true,
        canceled: false,
        deleted_at: null,
        description: "Wizyta planowa\n36 wyp. kompozyt",
        tags: [{ id: 137504, title: "pacjent potwierdzony", full_title: "pacjent potwierdzony" }, { id: 516714, title: "sms ", full_title: "sms " }],
        payments: [{ payment_method: "cash", payment_method_name: "gotówka", price: 400 }],
        ...over,
      },
    ],
  };
}

function deletedVisit(id: number, employee = { id: 12, name: "Jan Kowalski Poddębice" }): ExportedVisit {
  return {
    id: String(id),
    patient_id: "900",
    history_row: { cls: "basic_info dark deleted", status: "usunięto", staff: [{ id: String(employee.id), name: employee.name }] },
    screen: {
      events: [
        {
          id,
          customer_id: 900,
          beginning: "2025-03-04T10:00:00.000+01:00",
          end: "2025-03-04T11:00:00.000+01:00",
          finalized: false,
          canceled: false,
          deleted_at: "2025-03-01T09:00:00.000+01:00",
          description: null,
          tags: [],
          services: [{ name: "Usługa spoza cennika", employees: [employee] }],
          payments: [],
        },
      ],
    },
  };
}

test("splitStaffName cuts the clinic off the name", () => {
  assert.deepEqual(splitStaffName("Paweł  Nowak Turek"), { name: "Paweł Nowak", siteId: "turek" });
  assert.deepEqual(splitStaffName("Weronika Nowak  Poddębice"), { name: "Weronika Nowak", siteId: "poddebice" });
  assert.deepEqual(splitStaffName("Laura Orto Turek"), { name: "Laura Orto", siteId: "turek" });
  assert.equal(splitStaffName("Rejestracja"), null);
  assert.deepEqual(splitStaffName("Stanisław  Budecki"), { name: "Stanisław Budecki", siteId: "turek" }, "no suffix, clinic known");
  assert.deepEqual(splitStaffName("Mariusz Drobnik"), { name: "Mariusz Drobnik", siteId: "poddebice" });
  assert.deepEqual(splitStaffName("Paweł Trumpus MIT"), { name: "Paweł Trumpus", siteId: "turek" }, "same person as his Turek calendar");
  assert.deepEqual(splitStaffName("Bartosz Matusiak DentaPlus"), { name: "Bartosz Matusiak", siteId: "poddebice" });
});

test("normalizeVisit maps Versum statuses and tags", () => {
  const done = normalizeVisit(calendarVisit(1), names)!;
  assert.equal(done.status, "done");
  assert.deepEqual(done.tags, ["sms"]);
  assert.equal(done.payments[0].amount, 400);
  assert.equal(done.staff[0].name, "Jan  Kowalski Turek");

  assert.equal(normalizeVisit(calendarVisit(2, { tags: [{ id: 521798, title: "odwołano" }] }), names)!.status, "cancelled");
  assert.equal(normalizeVisit(calendarVisit(3, { finalized: false }), names)!.status, "confirmed");
  assert.equal(normalizeVisit(calendarVisit(4, { finalized: false, tags: [] }), names)!.status, "booked");
  const arrived = normalizeVisit(calendarVisit(6, { finalized: false, tags: [{ id: 1, title: "obecny" }, { id: 2, title: "sms" }] }), names)!;
  assert.equal(arrived.status, "arrived", "tag \"obecny\" on an open visit: the patient came in");
  assert.deepEqual(arrived.tags, ["sms"]);
  assert.equal(normalizeVisit(calendarVisit(7, { tags: [{ id: 1, title: "obecny" }] }), names)!.status, "done", "closed wins");
  assert.equal(normalizeVisit(deletedVisit(5), names)!.status, "deleted");
});

describe("importVisits", { skip: !TEST_DATABASE_URL }, () => {
  let db: Db;
  before(async () => {
    db = await freshDb();
    const p = await db.query("INSERT INTO patients (first_name, last_name) VALUES ('Anna', 'Testowa') RETURNING id");
    await db.query("INSERT INTO import_refs (source, entity, source_id, entity_id) VALUES ('versum', 'patient', '900', $1)", [p.rows[0].id]);
  });
  after(async () => db?.end());

  test("imports visits once, merges a person's two Versum entries and keeps the clinic", async () => {
    const records = [
      calendarVisit(1),
      calendarVisit(2, { start: "2025-03-05T10:00:00.000+01:00", end: "2025-03-05T10:30:00.000+01:00", entities: [{ id: 12, type: "employee" }], events_services: [{ full_name: "Usługa spoza cennika", employee_ids: [12] }], tags: [{ name: "odwołano" }] }),
      deletedVisit(3), // same time as visit 1, but deleted, so it does not clash
      calendarVisit(4, { customer_id: 999 }), // patient not imported yet
      calendarVisit(5, { start: "2025-03-06T10:00:00.000+01:00", end: "2025-03-06T10:30:00.000+01:00", entities: [{ id: 14, type: "employee" }], events_services: [{ full_name: "x", employee_ids: [14] }] }),
      calendarVisit(6, { start: "2025-03-04T10:15:00.000+01:00", end: "2025-03-04T10:30:00.000+01:00" }), // double booking with 1
    ];
    const report = await importVisits(db, records, STAFF);
    assert.equal(report.inserted, 4);
    assert.equal(report.missingPatients, 1);
    assert.deepEqual(report.staffWithoutSite, { Rejestracja: 1 });
    assert.deepEqual(report.overlaps, ["6"]);
    assert.deepEqual(report.staffCreated, ["Jan Kowalski"]);

    const staff = await db.query("SELECT s.id, array_agg(ss.site_id ORDER BY ss.site_id) AS sites FROM staff s JOIN staff_sites ss ON ss.staff_id = s.id GROUP BY s.id");
    assert.equal(staff.rows.length, 1);
    assert.deepEqual(staff.rows[0].sites, ["poddebice", "turek"]);

    const rows = (
      await db.query(
        `SELECT r.source_id, a.site_id, a.status, a.overlap_allowed, a.treatment_notes, a.tags, a.title, a.source,
                (SELECT sum(amount)::float FROM appointment_payments WHERE appointment_id = a.id) AS paid
           FROM appointments a JOIN import_refs r ON r.entity = 'appointment' AND r.entity_id = a.id ORDER BY r.source_id`,
      )
    ).rows;
    assert.deepEqual(
      rows.map((r) => [r.source_id, r.site_id, r.status]),
      [
        ["1", "turek", "done"],
        ["2", "poddebice", "cancelled"],
        ["3", "poddebice", "deleted"],
        ["6", "turek", "done"],
      ],
    );
    assert.deepEqual(rows.map((r) => r.overlap_allowed), [false, false, false, true], "only the double booking is marked");
    assert.equal(rows[0].treatment_notes, "Wizyta planowa\n36 wyp. kompozyt");
    assert.deepEqual(rows[0].tags, ["sms"]);
    assert.equal(rows[0].title, "Usługa spoza cennika");
    assert.equal(rows[0].source, "import");
    assert.equal(rows[0].paid, 400);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM import_raw")).rows[0].n, 4);

    // A second run updates in place: no duplicates, payments replaced, not added.
    const again = await importVisits(db, [calendarVisit(1, { description: "poprawione" })], STAFF);
    assert.equal(again.updated, 1);
    assert.equal(again.inserted, 0);
    const one = (await db.query("SELECT a.treatment_notes, (SELECT count(*)::int FROM appointment_payments p WHERE p.appointment_id = a.id) AS n FROM appointments a JOIN import_refs r ON r.entity_id = a.id AND r.entity = 'appointment' AND r.source_id = '1'")).rows[0];
    assert.equal(one.treatment_notes, "poprawione");
    assert.equal(one.n, 1);

    // The same record again is not rewritten; with force it is.
    const same = await importVisits(db, [calendarVisit(1, { description: "poprawione" })], STAFF);
    assert.deepEqual([same.updated, same.unchanged], [0, 1]);
    const forced = await importVisits(db, [calendarVisit(1, { description: "poprawione" })], STAFF, { force: true });
    assert.deepEqual([forced.updated, forced.unchanged], [1, 0]);

    // The double booking survives a re-run, and the rule still holds for visits booked in Horarium.
    const rerun = await importVisits(db, [calendarVisit(6, { start: "2025-03-04T10:15:00.000+01:00", end: "2025-03-04T10:30:00.000+01:00" })], STAFF, { force: true });
    assert.deepEqual([rerun.updated, rerun.overlaps], [1, ["6"]]);
    const first = (await db.query("SELECT site_id, staff_id, starts_at, ends_at FROM appointments a JOIN import_refs r ON r.entity_id = a.id AND r.entity = 'appointment' AND r.source_id = '1'")).rows[0];
    await assert.rejects(
      db.query("INSERT INTO appointments (site_id, staff_id, starts_at, ends_at, status) VALUES ($1, $2, $3, $4, 'booked')", [first.site_id, first.staff_id, first.starts_at, first.ends_at]),
      (e: { code?: string }) => e.code === "23P01",
    );
  });

  test("the check in batches gives the same result as one visit at a time", async () => {
    const visit = (id: number, description = "opis") => {
      const start = new Date(Date.UTC(2024, 0, 1) + id * 3600000);
      return calendarVisit(id, { start: start.toISOString(), end: new Date(+start + 1800000).toISOString(), description });
    };
    const notes = async (id: number) =>
      (await db.query("SELECT a.treatment_notes AS n FROM appointments a JOIN import_refs r ON r.entity_id = a.id AND r.entity = 'appointment' AND r.source_id = $1", [String(id)])).rows[0]?.n;
    const all = Array.from({ length: 501 }, (_, i) => visit(1000 + i));
    assert.equal((await importVisits(db, all, STAFF)).inserted, 501);
    const rerun = await importVisits(db, all.map((v, i) => (i === 500 ? visit(1500, "zmiana") : v)), STAFF);
    assert.deepEqual([rerun.read, rerun.unchanged, rerun.updated], [501, 500, 1]);
    assert.equal(await notes(1500), "zmiana");

    // Twice in one file: the last record wins, also when it is the one already stored.
    const twice = await importVisits(db, [visit(1000, "inny"), visit(1000), visit(1000)], STAFF);
    assert.deepEqual([twice.updated, twice.unchanged], [2, 1]);
    assert.equal(await notes(1000), "opis");

    // A record Postgres cannot store, or a file that breaks off: the visits before it are saved.
    await assert.rejects(importVisits(db, [visit(1000), visit(2000), visit(2001, "\0")], STAFF));
    assert.equal(await notes(2000), "opis");
    await assert.rejects(
      importVisits(db, (function* () { yield visit(2002); throw new Error("koniec pliku"); })(), STAFF),
      /koniec pliku/,
    );
    assert.equal(await notes(2002), "opis");
  });

  test("any change in the Versum record is written", async () => {
    const at = { start: "2025-06-02T10:00:00.000+02:00", end: "2025-06-02T10:30:00.000+02:00" };
    const visit = { ...calendarVisit(3000, at), versions: "<p>1</p>" };
    const deleted = deletedVisit(3001);
    await importVisits(db, [visit, deleted], STAFF);
    assert.equal((await importVisits(db, [visit, deleted], STAFF)).unchanged, 2);
    let changes = 0;
    for (const original of [visit, deleted]) {
      for (const { change, record: changed } of oneChangeEach<ExportedVisit>(original)) {
        const report = await importVisits(db, [changed], STAFF).catch(() => null); // a value the mapping cannot read
        assert.notEqual(report?.unchanged, 1, change);
        if (!report?.updated) continue;
        changes++;
        const { rows } = await db.query("SELECT data FROM import_raw WHERE entity = 'appointment' AND source_id = $1", [original.id]);
        assert.deepEqual(rows[0].data, changed, change);
        assert.equal((await importVisits(db, [original], STAFF)).updated, 1, `back from ${change}`);
      }
    }
    assert.ok(changes > 300, String(changes));
  });

  test("ANALYZE after an import refreshes the statistics and never fails it", async () => {
    await db.query("CREATE TABLE never_analyzed AS SELECT 1 AS n");
    await analyzeAfterImport(db, ["never_analyzed"]);
    assert.equal((await db.query("SELECT reltuples FROM pg_class WHERE relname = 'never_analyzed'")).rows[0].reltuples, 1);
    await analyzeAfterImport(db, ["no_such_table"]);
  });

  test("history-only refreshes the raw record and leaves appointments changed in Horarium alone", async () => {
    await importVisits(db, [calendarVisit(20, { start: "2025-04-01T10:00:00.000+02:00", end: "2025-04-01T10:30:00.000+02:00" })], STAFF);
    const ref = "SELECT a.* FROM appointments a JOIN import_refs r ON r.entity_id = a.id AND r.entity = 'appointment' AND r.source_id = '20'";
    const id = (await db.query(ref)).rows[0].id;
    // Changed in Horarium after go-live: moved, notes edited, marked present.
    await db.query(
      "UPDATE appointments SET starts_at = '2025-04-01T12:00:00+02', ends_at = '2025-04-01T12:30:00+02', status = 'confirmed', treatment_notes = 'z Horarium', tags = '{obecny}' WHERE id = $1",
      [id],
    );
    await db.query("INSERT INTO appointment_payments (appointment_id, method, amount, source) VALUES ($1, 'cash', 50, 'desk')", [id]);
    const before = (await db.query(ref)).rows[0];
    const paymentsBefore = (await db.query("SELECT method, amount, source FROM appointment_payments WHERE appointment_id = $1 ORDER BY id", [id])).rows;

    const report = await importVisits(
      db,
      [
        { ...calendarVisit(20, { description: "z Versum" }), versions: "<div class='inner event_versions'></div>" },
        calendarVisit(21, { start: "2025-04-02T10:00:00.000+02:00", end: "2025-04-02T10:30:00.000+02:00" }), // not in Horarium
      ],
      STAFF,
      { historyOnly: true },
    );
    assert.equal(report.historyUpdated, 1);
    assert.deepEqual([report.inserted, report.updated], [0, 0]);
    assert.deepEqual(report.skipped, { "wizyty nie ma w Horarium (tryb tylko historia)": 1 });

    assert.deepEqual((await db.query(ref)).rows[0], before, "the appointment is untouched");
    assert.deepEqual((await db.query("SELECT method, amount, source FROM appointment_payments WHERE appointment_id = $1 ORDER BY id", [id])).rows, paymentsBefore);
    const raw = (await db.query("SELECT data FROM import_raw WHERE source = 'versum' AND entity = 'appointment' AND source_id = '20'")).rows[0].data;
    assert.equal(raw.versions, "<div class='inner event_versions'></div>");
    assert.equal((await db.query("SELECT count(*)::int AS n FROM import_refs WHERE entity = 'appointment' AND source_id = '21'")).rows[0].n, 0);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM import_raw WHERE source_id = '21'")).rows[0].n, 0);
  });
});
