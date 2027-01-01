// Made-up Versum version pages and visits (no real patient data).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";
import { clinicTime, parseVersumVersions, versumEvents } from "./visit-history.js";

function version(n: number, o: { updated: string; term: string; status: string; staff: string; by: string; tags?: string[]; opis?: string; paid?: string }) {
  const tags = o.tags?.length ? o.tags.map((t) => `<span class='tag t10'>${t}</span>`).join(" ") : "\nbrak\n";
  return `<div>
<h2>Wersja ${n}, zaktualizowana ${o.updated}</h2>
<table class='info_table compact'>
<tr>
<td class='key'>Termin:</td>
<td class='value'>
${o.term}
</td>
</tr>
<tr>
<td class='key'>Status wizyty:</td>
<td class='value'>${o.status}</td>
</tr>
<tr>
<td class='key'>Pacjent:</td>
<td class='value'>Jan Testowy</td>
</tr>
<tr>
<td class='key'>Wybrane usługi:</td>
<td class='value services'>
<ol>
<li>
Usługa spoza cennika (30 min)
<br>
Pracownik:
${o.staff}
${o.paid ? `<br>\nZapłacono: ${o.paid}` : ""}
</li>
</ol>
</td>
</tr>
<tr>
<td class='key'>Etykiety:</td>
<td class='value'>
${tags}
</td>
</tr>
<tr>
<td class='key'>Dodatkowy opis:</td>
<td class='value'>
${o.opis ?? "brak"}
</td>
</tr>
${o.paid ? `<tr>\n<td class='key'>Zapłacono:</td>\n<td class='value'>\n${o.paid}, metoda płatności: gotówka\n<br>\n</td>\n</tr>` : ""}
<tr>
<td class='key'>Ostatnia aktualizacja:</td>
<td class='value'>
Wprowadzone: ${o.updated}
przez ${o.by}
</td>
</tr>
</table>
</div>
<br>`;
}

// Newest first, as Versum shows them: booked, moved to another day and doctor, confirmed, finalised.
const VERSIONS = `<div class='inner event_versions'>
<a class="button" href="/x/calendar?date=2025-03-06">Pokaż termin w kalendarzu</a>
${version(4, { updated: "06.03.2025 13:05", term: "czwartek, 6 marca 2025\nod\n12:00\ndo\n12:30", status: "Sfinalizowana", staff: "Anna  Nowak Poddębice", by: "Anna Nowak Poddębice", tags: ["pacjent potwierdzony"], opis: "<p>36 wypełnienie</p>", paid: "200,00 zł" })}
${version(3, { updated: "05.03.2025 09:00", term: "czwartek, 6 marca 2025\nod\n12:00\ndo\n12:30", status: "Oczekująca", staff: "Anna  Nowak Poddębice", by: "Rejestracja", tags: ["pacjent potwierdzony"] })}
${version(2, { updated: "03.03.2025 16:20", term: "czwartek, 6 marca 2025\nod\n12:00\ndo\n12:30", status: "Oczekująca", staff: "Anna  Nowak Poddębice", by: "Ewa Recepcyjna Turek" })}
${version(1, { updated: "28.02.2025 10:15", term: "wtorek, 4 marca 2025\nod\n10:00\ndo\n10:30", status: "Oczekująca", staff: "Jan Kowalski Turek", by: "Ewa Recepcyjna Turek" })}
<h2>Przypomnienie</h2>
<table class='info_table'>
<tr>
<td class='key'>Akcja:&nbsp;</td>
<td class='value'>wyślij przypomnienie</td>
</tr>
<tr>
<td class='key'>Wysłano:&nbsp;</td>
<td class='value'>05.03.2025 08:00
&nbsp;
<a href="/x/communication/1">pokaż w dziale</a>
</td>
</tr>
</table>
</div>`;

const SITES = new Map([
  ["turek", "Turek"],
  ["poddebice", "Poddębice"],
]);

describe("Versum version history", () => {
  test("clinic wall time to an instant, winter and summer", () => {
    assert.equal(clinicTime(2025, 3, 4, 10, 0), "2025-03-04T09:00:00.000Z");
    assert.equal(clinicTime(2025, 7, 1, 10, 0), "2025-07-01T08:00:00.000Z");
  });

  test("reads every version, oldest first, without the description text", () => {
    const { versions, reminders } = parseVersumVersions(VERSIONS, SITES);
    assert.deepEqual(versions.map((v) => v.number), [1, 2, 3, 4]);
    assert.deepEqual(versions[0], {
      number: 1,
      at: "2025-02-28T09:15:00.000Z",
      by: "Ewa Recepcyjna",
      time: { startsAt: "2025-03-04T09:00:00.000Z", endsAt: "2025-03-04T09:30:00.000Z" },
      status: "booked",
      patient: "Jan Testowy",
      staff: ["Jan Kowalski"],
      site: "Turek",
      services: ["Usługa spoza cennika"],
      tags: [],
      description: "brak",
      paid: "",
    });
    assert.equal(versions[2].by, "Rejestracja");
    assert.deepEqual(versions[3].tags, ["pacjent potwierdzony"]);
    assert.deepEqual(reminders, ["2025-03-05T07:00:00.000Z"]);
  });

  test("turns versions into the visit's story: booked, moved, confirmed, finalised", () => {
    const events = versumEvents(VERSIONS, SITES);
    assert.deepEqual(events[0], { at: "2025-02-28T09:15:00.000Z", by: "Ewa Recepcyjna", kind: "created", via: "versum", changes: [] });
    assert.deepEqual(events[1].changes, [
      {
        field: "time",
        from: { startsAt: "2025-03-04T09:00:00.000Z", endsAt: "2025-03-04T09:30:00.000Z" },
        to: { startsAt: "2025-03-06T11:00:00.000Z", endsAt: "2025-03-06T11:30:00.000Z" },
      },
      { field: "staff", from: "Jan Kowalski", to: "Anna Nowak" },
      { field: "site", from: "Turek", to: "Poddębice" },
    ]);
    assert.deepEqual(events[2].changes, [{ field: "tags", added: ["pacjent potwierdzony"], removed: [] }]);
    assert.equal(events[2].by, "Rejestracja");
    assert.deepEqual(events[3].changes, [{ field: "status", from: "booked", to: "done" }, { field: "description" }, { field: "payment" }]);
    assert.ok(!JSON.stringify(events).includes("wypełnienie"), "the description text stays out");
    assert.ok(!JSON.stringify(events).includes("200"), "amounts stay out");
    assert.deepEqual(events[4], { at: "2025-03-05T07:00:00.000Z", by: null, kind: "reminder", via: "versum", changes: [] });
  });
});

describe("visit history API", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  const tokens: Record<string, string> = {};
  const call = async (method: string, url: string, who: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url, payload: payload as object, headers: { authorization: `Bearer ${tokens[who]}` } });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  let anna: number;
  let jan: number;

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { twoFactor: false });
    await createUser(db, { login: "admin", name: "Admin", role: "admin", password: "correct-horse-battery" });
    await createUser(db, { login: "recepcja", name: "Ewa z recepcji", role: "reception", password: "correct-horse-battery" });
    for (const login of ["admin", "recepcja"]) {
      const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { login, password: "correct-horse-battery" } });
      tokens[login] = res.json().token;
    }
    anna = (await call("POST", "/api/staff", "admin", { name: "Anna Nowak", sites: ["turek", "poddebice"] })).body.id;
    jan = (await call("POST", "/api/staff", "admin", { name: "Jan Kowalski", sites: ["turek"] })).body.id;
  });
  after(async () => {
    await app.close();
    await db.end();
  });

  test("a visit booked in Horarium: who booked it, each move with old and new term, doctor, clinic and status", async () => {
    const id = (
      await call("POST", "/api/appointments", "recepcja", {
        siteId: "turek",
        staffId: jan,
        title: "Kontrola",
        startsAt: "2026-12-01T09:00:00Z",
        endsAt: "2026-12-01T09:30:00Z",
      })
    ).body.id;
    await call("PATCH", `/api/appointments/${id}`, "recepcja", { startsAt: "2026-12-03T12:00:00Z" });
    await call("PATCH", `/api/appointments/${id}`, "admin", { staffId: anna, siteId: "poddebice" });
    await call("PATCH", `/api/appointments/${id}`, "recepcja", { notes: "prosi o rano" });
    await call("PATCH", `/api/appointments/${id}`, "recepcja", { notes: "prosi o rano" }); // nothing changed
    await call("PATCH", `/api/appointments/${id}`, "recepcja", { status: "cancelled" });

    const res = await call("GET", `/api/appointments/${id}/history`, "recepcja");
    assert.equal(res.status, 200);
    assert.equal(res.body.createdBy, "Ewa z recepcji");
    assert.equal(res.body.createdVia, null);
    const events = res.body.events as { kind: string; by: string; changes: unknown[] }[];
    assert.deepEqual(events.map((e) => e.kind), ["created", "changed", "changed", "changed", "changed"]);
    assert.deepEqual(events[1].changes, [
      {
        field: "time",
        from: { startsAt: "2026-12-01T09:00:00.000Z", endsAt: "2026-12-01T09:30:00.000Z" },
        to: { startsAt: "2026-12-03T12:00:00.000Z", endsAt: "2026-12-03T12:30:00.000Z" },
      },
    ]);
    assert.equal(events[2].by, "Admin");
    assert.deepEqual(events[2].changes, [
      { field: "staff", from: "Jan Kowalski", to: "Anna Nowak" },
      { field: "site", from: "Turek", to: "Poddębice" },
    ]);
    assert.deepEqual(events[3].changes, [{ field: "notes" }]);
    assert.deepEqual(events[4].changes, [{ field: "status", from: "booked", to: "cancelled" }]);
    assert.ok(!JSON.stringify(res.body).includes("prosi o rano"), "the note text stays out of the log");
    assert.equal((await call("GET", "/api/appointments/999999/history", "recepcja")).status, 404);
  });

  test("\"Obecny\": reception marks the patient in, the change goes to the visit's history, and it can be taken back", async () => {
    const id = (
      await call("POST", "/api/appointments", "recepcja", {
        siteId: "turek",
        staffId: jan,
        title: "Kontrola",
        startsAt: "2026-12-02T10:00:00Z",
        endsAt: "2026-12-02T10:30:00Z",
      })
    ).body.id;
    await call("PATCH", `/api/appointments/${id}`, "recepcja", { status: "confirmed" });
    assert.equal((await call("PATCH", `/api/appointments/${id}`, "recepcja", { status: "arrived" })).status, 200);
    const status = async () => (await db.query("SELECT status FROM appointments WHERE id = $1", [id])).rows[0].status;
    assert.equal(await status(), "arrived");
    await call("PATCH", `/api/appointments/${id}`, "recepcja", { status: "confirmed" });
    const events = (await call("GET", `/api/appointments/${id}/history`, "recepcja")).body.events as { by: string; changes: unknown[] }[];
    assert.deepEqual(events.slice(1).map((e) => e.changes), [
      [{ field: "status", from: "booked", to: "confirmed" }],
      [{ field: "status", from: "confirmed", to: "arrived" }],
      [{ field: "status", from: "arrived", to: "confirmed" }],
    ]);
    assert.equal(events[2].by, "Ewa z recepcji");
    // An arrived visit still holds its slot.
    await call("PATCH", `/api/appointments/${id}`, "recepcja", { status: "arrived" });
    const clash = await call("POST", "/api/appointments", "recepcja", {
      siteId: "turek", staffId: jan, title: "Inna", startsAt: "2026-12-02T10:00:00Z", endsAt: "2026-12-02T10:30:00Z",
    });
    assert.notEqual(clash.status, 201);
    assert.equal((await call("PATCH", `/api/appointments/${id}`, "recepcja", { status: "present" })).status, 400);
  });

  test("a new term picked in the week view: another day and clinic in one change, and the week lists only that doctor", async () => {
    const id = (
      await call("POST", "/api/appointments", "recepcja", {
        siteId: "turek",
        staffId: anna,
        title: "Przegląd",
        startsAt: "2026-12-07T08:00:00Z",
        endsAt: "2026-12-07T09:00:00Z",
      })
    ).body.id;
    await call("POST", "/api/appointments", "recepcja", {
      siteId: "turek",
      staffId: jan,
      title: "Inny lekarz",
      startsAt: "2026-12-08T08:00:00Z",
      endsAt: "2026-12-08T08:30:00Z",
    });
    // What "Zmień termin" sends: the new start (the length is kept) and the clinic of that day's hours.
    const moved = await call("PATCH", `/api/appointments/${id}`, "recepcja", { startsAt: "2026-12-09T12:00:00Z", siteId: "poddebice" });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.endsAt, "2026-12-09T13:00:00.000Z");

    const events = (await call("GET", `/api/appointments/${id}/history`, "recepcja")).body.events as { kind: string; changes: unknown[] }[];
    assert.deepEqual(events.map((e) => e.kind), ["created", "changed"]);
    assert.deepEqual(events[1].changes, [
      {
        field: "time",
        from: { startsAt: "2026-12-07T08:00:00.000Z", endsAt: "2026-12-07T09:00:00.000Z" },
        to: { startsAt: "2026-12-09T12:00:00.000Z", endsAt: "2026-12-09T13:00:00.000Z" },
      },
      { field: "site", from: "Turek", to: "Poddębice" },
    ]);

    const week = await call("GET", `/api/appointments?site=all&from=2026-12-06T23:00:00Z&to=2026-12-13T23:00:00Z&staffId=${anna}`, "recepcja");
    assert.equal(week.status, 200);
    assert.deepEqual(
      (week.body as { id: number; staffId: number; siteId: string }[]).map((a) => [a.id, a.staffId, a.siteId]),
      [[id, anna, "poddebice"]],
    );
  });

  test("an SMS answer shows as the patient's, not a person's", async () => {
    const id = (
      await call("POST", "/api/appointments", "recepcja", { siteId: "turek", staffId: jan, title: "X", startsAt: "2026-12-05T09:00:00Z", endsAt: "2026-12-05T09:30:00Z" })
    ).body.id;
    await db.query("INSERT INTO audit_log (user_id, action, entity, entity_id, changes) VALUES (NULL, 'appointment.update', 'appointment', $1, $2)", [
      String(id),
      JSON.stringify({ status: "confirmed", via: "sms" }),
    ]);
    const { body } = await call("GET", `/api/appointments/${id}/history`, "recepcja");
    assert.deepEqual(body.events[1], {
      at: body.events[1].at,
      by: null,
      kind: "changed",
      via: "sms",
      changes: [{ field: "status", from: null, to: "confirmed" }],
      note: "Odpowiedź pacjenta na przypomnienie SMS",
    });
  });

  test("a visit imported from Versum: Versum's own history, then what changed in Horarium", async () => {
    const patient = (await call("POST", "/api/patients", "recepcja", { firstName: "Jan", lastName: "Testowy" })).body.id;
    await db.query("INSERT INTO import_refs (source, entity, source_id, entity_id) VALUES ('versum', 'patient', '900', $1)", [patient]);
    const staffId = (await db.query("SELECT id FROM staff LIMIT 1")).rows[0].id;
    // A visit as the import of 26.12.2026 left it: the row, its Versum id and Versum's raw record.
    const imported = async (id: number, start: string, withVersions: boolean) => {
      const { rows } = await db.query(
        `INSERT INTO appointments (site_id, staff_id, patient_id, starts_at, ends_at, status, title)
         VALUES ('poddebice', $1, $2, $3::timestamptz, $3::timestamptz + interval '30 minutes', 'done', 'Wizyta') RETURNING id`,
        [staffId, patient, start],
      );
      const raw = { calendar: [{ created_at: "2025-02-28T10:15:41.000+01:00" }], ...(withVersions ? { versions: VERSIONS } : {}) };
      await db.query("INSERT INTO import_refs (source, entity, source_id, entity_id) VALUES ('versum', 'appointment', $1, $2)", [id, rows[0].id]);
      await db.query("INSERT INTO import_raw (source, entity, source_id, data) VALUES ('versum', 'appointment', $1, $2)", [id, JSON.stringify(raw)]);
      return rows[0].id as number;
    };
    const ids = [await imported(501, "2025-03-06T12:00:00+01:00", true), await imported(502, "2025-03-07T12:00:00+01:00", false)];

    await call("PATCH", `/api/appointments/${ids[0]}`, "recepcja", { status: "no_show" });
    const full = (await call("GET", `/api/appointments/${ids[0]}/history`, "recepcja")).body;
    assert.equal(full.createdAt, "2025-02-28T09:15:00.000Z");
    assert.equal(full.createdBy, "Ewa Recepcyjna");
    assert.equal(full.createdVia, "versum");
    assert.deepEqual(
      full.events.map((e: { kind: string; via?: string }) => `${e.kind}/${e.via ?? "horarium"}`),
      ["created/versum", "changed/versum", "reminder/versum", "changed/versum", "changed/versum", "changed/horarium"],
    );
    assert.deepEqual(full.events.at(-1).changes, [{ field: "status", from: "done", to: "no_show" }]);

    // Without the version pages: when Versum created it, not who.
    const bare = (await call("GET", `/api/appointments/${ids[1]}/history`, "recepcja")).body;
    assert.deepEqual(bare, {
      createdAt: "2025-02-28T09:15:41.000Z",
      createdBy: null,
      createdVia: "versum",
      events: [{ at: "2025-02-28T09:15:41.000Z", by: null, kind: "created", via: "versum", changes: [] }],
    });
  });
});
