import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

const PASSWORD = "correct-horse-battery";

describe("statistics, closing visits and the cash register", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  const tokens: Record<string, string> = {};
  let drA: number;
  let drB: number;
  let filling: number;
  let checkup: number;
  let anna: number;
  let jan: number;

  async function call(method: string, url: string, who: string | null, payload?: unknown) {
    const res = await app.inject({
      method: method as "GET",
      url,
      payload: payload as object,
      headers: who ? { authorization: `Bearer ${tokens[who]}` } : {},
    });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  }

  /** Closes a visit paid in one way; `split` gives the cash part of a cash-and-card payment instead. */
  function close(id: number, who: string, items: { serviceId: number | null; price: number }[], method: string, split?: number) {
    const total = items.reduce((sum, i) => sum + i.price, 0);
    const payments = split === undefined ? [{ method, amount: total }] : [{ method: "cash", amount: split }, { method: "card", amount: total - split }];
    return call("PUT", `/api/appointments/${id}/checkout`, who, { items, payments });
  }

  async function visit(staffId: number, patientId: number | null, startsAt: string, site = "turek", minutes = 30) {
    const ends = new Date(Date.parse(startsAt) + minutes * 60_000).toISOString();
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO appointments (site_id, staff_id, patient_id, starts_at, ends_at) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [site, staffId, patientId, startsAt, ends],
    );
    return rows[0].id;
  }

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { twoFactor: false });
    const staff = await db.query<{ id: number }>("INSERT INTO staff (name) VALUES ('Dr A'), ('Dr B') RETURNING id");
    [drA, drB] = staff.rows.map((r) => r.id);
    await db.query("INSERT INTO staff_sites VALUES ($1, 'turek'), ($1, 'poddebice'), ($2, 'turek')", [drA, drB]);
    const services = await db.query<{ id: number }>(
      `INSERT INTO services (category, name, duration_minutes, price_min, price_max)
       VALUES ('Stomatologia', 'Wypełnienie', 30, 250, 400), ('Stomatologia', 'Przegląd', 15, 100, 100) RETURNING id`,
    );
    [filling, checkup] = services.rows.map((r) => r.id);
    const patients = await db.query<{ id: number }>(
      "INSERT INTO patients (first_name, last_name) VALUES ('Anna', 'Nowak'), ('Jan', 'Kowal') RETURNING id",
    );
    [anna, jan] = patients.rows.map((r) => r.id);
    await createUser(db, { login: "admin", name: "Admin", role: "admin", password: PASSWORD });
    await createUser(db, { login: "recepcja", name: "Recepcja", role: "reception", password: PASSWORD });
    await createUser(db, { login: "dr.a", name: "Dr A", role: "doctor", password: PASSWORD, staffId: drA });
    await createUser(db, { login: "higienistka", name: "Higienistka", role: "hygienist", password: PASSWORD, staffId: drB });
    await createUser(db, { login: "bartosz", name: "Bartosz", role: "admin", password: PASSWORD, features: ["hidden_reports"] });
    for (const login of ["admin", "recepcja", "dr.a", "higienistka", "bartosz"]) {
      const res = await call("POST", "/api/auth/login", null, { login, password: PASSWORD });
      assert.equal(res.status, 200);
      tokens[login] = res.body.token;
    }
  });

  after(async () => {
    await app.close();
    await db.end();
  });

  test("a login carries its features", async () => {
    assert.deepEqual((await call("GET", "/api/me", "bartosz")).body.features, ["hidden_reports"]);
    assert.deepEqual((await call("GET", "/api/me", "admin")).body.features, []);
  });

  test("reception closes a visit: services with changed prices, one payment, status done", async () => {
    const id = await visit(drA, anna, "2026-11-02T09:00:00Z");
    const closed = await close(id, "recepcja", [{ serviceId: filling, price: 300 }, { serviceId: checkup, price: 100 }], "cash");
    assert.equal(closed.status, 200);
    assert.equal(closed.body.total, 400);
    const back = await call("GET", `/api/appointments/${id}/checkout`, "recepcja");
    assert.deepEqual(back.body, {
      items: [
        { serviceId: filling, name: "Wypełnienie", price: 300 },
        { serviceId: checkup, name: "Przegląd", price: 100 },
      ],
      payments: [{ method: "cash", amount: 400 }],
    });
    const row = (await db.query("SELECT status, service_id FROM appointments WHERE id = $1", [id])).rows[0];
    assert.deepEqual(row, { status: "done", service_id: filling });
    // The patient card lists what was done and how it was paid, for everyone.
    const shownTo = async (login: string) =>
      (await call("GET", `/api/patients/${anna}`, login)).body.appointments.find((a: { id: number }) => a.id === id);
    const shown = await shownTo("recepcja");
    assert.deepEqual(shown.services, ["Wypełnienie", "Przegląd"]);
    // Everyone enters amounts when closing a visit, so everyone sees them.
    for (const login of ["admin", "dr.a", "recepcja", "higienistka"]) {
      assert.deepEqual(
        (await shownTo(login)).payments.map((p: { method: string; amount: number }) => [p.method, p.amount]),
        [["cash", 400]],
      );
    }

    // Closing again replaces, never adds up.
    await close(id, "recepcja", [{ serviceId: filling, price: 280 }], "card");
    const pays = await db.query("SELECT method, amount::float AS amount FROM appointment_payments WHERE appointment_id = $1", [id]);
    assert.deepEqual(pays.rows, [{ method: "card", amount: 280 }]);
    await close(id, "recepcja", [{ serviceId: filling, price: 300 }], "cash");
  });

  test("reception closes a visit with only an amount, no service named", async () => {
    const id = await visit(drA, jan, "2027-02-08T09:00:00Z");
    const booked = (await db.query("SELECT service_id FROM appointments WHERE id = $1", [id])).rows[0].service_id;
    const closed = await call("PUT", `/api/appointments/${id}/checkout`, "recepcja", {
      items: [{ serviceId: null, price: 250 }],
      payments: [{ method: "card", amount: 250 }],
    });
    assert.equal(closed.status, 200);
    assert.equal(closed.body.total, 250);
    const back = await call("GET", `/api/appointments/${id}/checkout`, "recepcja");
    assert.deepEqual(back.body, {
      items: [{ serviceId: null, name: "Usługa spoza cennika", price: 250 }],
      payments: [{ method: "card", amount: 250 }],
    });
    // The booked service stays on the calendar; a named service next to the amount takes its place.
    assert.deepEqual((await db.query("SELECT status, service_id FROM appointments WHERE id = $1", [id])).rows[0], { status: "done", service_id: booked });
    await call("PUT", `/api/appointments/${id}/checkout`, "recepcja", {
      items: [{ serviceId: null, price: 50 }, { serviceId: checkup, price: 100 }],
      payments: [{ method: "card", amount: 150 }],
    });
    assert.equal((await db.query("SELECT service_id FROM appointments WHERE id = $1", [id])).rows[0].service_id, checkup);
  });

  test("a payment can be split between cash and card; the parts must add up", async () => {
    const id = await visit(drB, anna, "2027-02-01T09:00:00Z");
    const items = [{ serviceId: filling, price: 400 }];
    assert.equal((await close(id, "recepcja", items, "cash", 150)).status, 200);
    const back = await call("GET", `/api/appointments/${id}/checkout`, "recepcja");
    assert.deepEqual(back.body.payments, [{ method: "cash", amount: 150 }, { method: "card", amount: 250 }]);
    const wrong = await call("PUT", `/api/appointments/${id}/checkout`, "recepcja", {
      items,
      payments: [{ method: "cash", amount: 100 }, { method: "card", amount: 100 }],
    });
    assert.equal(wrong.status, 400);
    const twice = await call("PUT", `/api/appointments/${id}/checkout`, "recepcja", {
      items,
      payments: [{ method: "cash", amount: 200 }, { method: "cash", amount: 200 }],
    });
    assert.equal(twice.status, 400);
  });

  test("closing needs services from the price list and a payment method; anyone closes any visit", async () => {
    const id = await visit(drA, jan, "2026-11-03T09:00:00Z");
    assert.equal((await close(id, "recepcja", [], "cash")).status, 400);
    assert.equal((await close(id, "recepcja", [{ serviceId: filling, price: 1 }], "blik")).status, 400);
    assert.equal((await close(id, "recepcja", [{ serviceId: 9999, price: 1 }], "cash")).status, 400);
    // As the clinic asked: a doctor or hygienist closes anyone's visit, not only their own.
    const other = await visit(drB, jan, "2027-01-04T09:00:00Z");
    assert.equal((await call("GET", `/api/appointments/${other}/checkout`, "dr.a")).status, 200);
    const own = await visit(drA, jan, "2027-01-04T09:00:00Z");
    const hers = await visit(drB, anna, "2027-01-05T09:00:00Z", "poddebice");
    assert.equal((await close(hers, "higienistka", [{ serviceId: checkup, price: 100 }], "card")).status, 200);
    // The hygienist's login is tied to Dr B's card here; Dr A's visit closes all the same.
    assert.equal((await close(own, "higienistka", [{ serviceId: filling, price: 250 }], "cash")).status, 200);
    const block = await visit(drB, null, "2026-11-03T12:00:00Z");
    assert.equal((await close(block, "recepcja", [{ serviceId: filling, price: 1 }], "cash")).status, 400);
  });

  test("financial report: visits, time, money and payment methods; per clinic and both", async () => {
    // Dr B in Turek, card; Dr A in Poddębice, an imported visit paid by transfer.
    const b = await visit(drB, jan, "2026-11-04T09:00:00Z", "turek", 60);
    await close(b, "recepcja", [{ serviceId: checkup, price: 150 }], "card");
    const old = await visit(drA, jan, "2026-11-05T09:00:00Z", "poddebice", 45);
    await db.query("UPDATE appointments SET status = 'done', source = 'import' WHERE id = $1", [old]);
    await db.query("INSERT INTO appointment_payments (appointment_id, method, method_label, amount, source) VALUES ($1, 'transfer', 'przelew', 500, 'import')", [old]);
    // Not counted: booked, and outside the range.
    await visit(drA, anna, "2026-11-06T09:00:00Z");
    const late = await visit(drA, anna, "2026-12-01T09:00:00Z");
    await close(late, "recepcja", [{ serviceId: checkup, price: 100 }], "cash");

    const all = (await call("GET", "/api/stats/financial?site=all&from=2026-11-01&to=2026-11-30", "admin")).body;
    assert.deepEqual(all.totals, { visits: 3, minutes: 135, revenue: 950 });
    assert.deepEqual(
      all.methods.map((m: { method: string; amount: number }) => [m.method, m.amount]),
      [["transfer", 500], ["cash", 300], ["card", 150]],
    );
    assert.equal(all.methods.find((m: { method: string }) => m.method === "cash").label, "gotówka");
    const turek = (await call("GET", "/api/stats/financial?site=turek&from=2026-11-01&to=2026-11-30", "admin")).body;
    assert.deepEqual(turek.totals, { visits: 2, minutes: 90, revenue: 450 });
  });

  test("correcting a closed visit, imported ones too, replaces its payments and keeps their day", async () => {
    const id = await visit(drB, jan, "2026-03-05T09:00:00Z");
    await db.query("UPDATE appointments SET status = 'done', source = 'import' WHERE id = $1", [id]);
    await db.query("INSERT INTO appointment_payments (appointment_id, method, method_label, amount, source) VALUES ($1, 'transfer', 'przelew', 500, 'import')", [id]);
    const rows = async () =>
      (await db.query("SELECT method, amount::float AS amount, source, paid_at FROM appointment_payments WHERE appointment_id = $1", [id])).rows;

    const saved = (await call("GET", `/api/appointments/${id}/checkout`, "recepcja")).body;
    assert.deepEqual(saved.items, [{ serviceId: null, name: "Usługa spoza cennika", price: 500 }]);
    // Saved as it was: the imported payment is left alone.
    assert.equal((await close(id, "recepcja", saved.items, "transfer")).status, 200);
    assert.deepEqual(await rows(), [{ method: "transfer", amount: 500, source: "import", paid_at: null }]);
    // Corrected: one payment, not the old and the new one, and it does not move to today's cash.
    assert.equal((await close(id, "recepcja", [{ serviceId: null, price: 400 }], "cash")).status, 200);
    assert.deepEqual(await rows(), [{ method: "cash", amount: 400, source: "desk", paid_at: null }]);
    await db.query("DELETE FROM appointments WHERE id = $1", [id]);
  });

  test("a doctor sees only their own numbers; reception and hygienists see no statistics", async () => {
    const mine = (await call("GET", "/api/stats/financial?site=all&from=2026-11-01&to=2026-11-30", "dr.a")).body;
    assert.deepEqual(mine.staff.map((r: { staffId: number }) => r.staffId).sort(), [drA, drA]);
    assert.deepEqual(mine.totals, { visits: 2, minutes: 75, revenue: 800 });
    for (const who of ["recepcja", "higienistka"]) {
      for (const report of ["financial", "services", "returning", "worktime"]) {
        assert.equal((await call("GET", `/api/stats/${report}?site=all&from=2026-11-01&to=2026-11-30`, who)).status, 403, `${who} ${report}`);
      }
    }
    assert.equal((await call("GET", "/api/cash?site=turek&from=2026-11-01&to=2026-11-30", "dr.a")).status, 403);
    const doctorWithoutCard = await createUser(db, { login: "dr.x", name: "Dr X", role: "doctor", password: PASSWORD });
    assert.ok(doctorWithoutCard);
    const x = await call("POST", "/api/auth/login", null, { login: "dr.x", password: PASSWORD });
    tokens["dr.x"] = x.body.token;
    assert.equal((await call("GET", "/api/stats/financial?site=all&from=2026-11-01&to=2026-11-30", "dr.x")).status, 403);
  });

  test("service popularity: closed services, Versum's off-list history and waiting visits", async () => {
    const rows = (await call("GET", "/api/stats/services?site=all&from=2026-11-01&to=2026-11-30", "admin")).body as {
      done: boolean; name: string; count: number; amount: number;
    }[];
    const sum = (done: boolean, name: string) =>
      rows.filter((r) => r.done === done && r.name === name).reduce((acc, r) => [acc[0] + r.count, acc[1] + r.amount], [0, 0]);
    assert.deepEqual(sum(true, "Wypełnienie"), [1, 300]);
    assert.deepEqual(sum(true, "Przegląd"), [1, 150]);
    assert.deepEqual(sum(true, "Usługa spoza cennika"), [1, 500]);
    assert.deepEqual(sum(false, "Usługa spoza cennika"), [2, 0]);
  });

  test("returning clients: new ones and whether they came back to the clinic and to the same doctor", async () => {
    // Anna: first visit 2.11 with Dr A, back on 1.12 with Dr A. Jan: first 4.11 with Dr B, back 5.11 with Dr A.
    const rows = (await call("GET", "/api/stats/returning?site=all&from=2026-11-01&to=2026-11-04", "admin")).body;
    const byStaff = Object.fromEntries(rows.map((r: { staffId: number }) => [r.staffId, r]));
    assert.deepEqual(byStaff[drA], { staffId: drA, served: 1, new: 1, backToClinic: 1, backToStaff: 1 });
    assert.deepEqual(byStaff[drB], { staffId: drB, served: 1, new: 1, backToClinic: 1, backToStaff: 0 });
  });

  // Good test: caught a wrong query before merge (docs/test-audit.md).
  test("returning clients: first visit by time and then by number, whole clinic days, only closed visits", async () => {
    // A year of its own (2031), so the other tests' ranges do not see these visits.
    const patients = await db.query<{ id: number }>(
      `INSERT INTO patients (first_name, last_name) SELECT 'Test', 'P' || g FROM generate_series(1, 6) g RETURNING id`,
    );
    const [tied, elsewhere, onlyCancelled, early, late, twice] = patients.rows.map((r) => r.id);
    const add = async (staffId: number, patientId: number | null, startsAt: string, site = "turek", status = "done") => {
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO appointments (site_id, staff_id, patient_id, starts_at, ends_at, status, overlap_allowed)
         VALUES ($1, $2, $3, $4, $4::timestamptz + interval '30 min', $5, true) RETURNING id`,
        [site, staffId, patientId, startsAt, status],
      );
      return rows[0].id;
    };
    // Two visits at the same moment: the one entered first is the first visit, also in a report of the other's
    // clinic, and the other is not a return.
    await add(drA, tied, "2031-03-12T09:00:00Z");
    await add(drB, tied, "2031-03-12T09:00:00Z", "poddebice");
    // First seen by Dr B in Poddębice before the range, then by Dr A in Turek in it: served, not new.
    await add(drB, elsewhere, "2031-03-03T09:00:00Z", "poddebice");
    await add(drA, elsewhere, "2031-03-12T10:00:00Z");
    // Cancelled, missed, deleted and still open visits are neither a first visit nor a return.
    await add(drA, onlyCancelled, "2031-03-04T09:00:00Z", "turek", "cancelled");
    await add(drB, onlyCancelled, "2031-03-12T11:00:00Z");
    for (const status of ["cancelled", "no_show", "deleted", "arrived", "booked"]) await add(drB, onlyCancelled, "2031-03-20T09:00:00Z", "turek", status);
    // 30.03.2031 has 23 hours in Poland: it runs from 23:00 UTC to 22:00 UTC. The first minute counts, midnight after it does not.
    await add(drA, early, "2031-03-29T23:00:00Z");
    await add(drA, late, "2031-03-30T22:00:00Z");
    // Two visits in one day with the same person: one patient, new, and back.
    await add(drA, twice, "2031-03-30T08:00:00Z");
    await add(drA, twice, "2031-03-30T12:00:00Z");
    // A closed visit without a patient counts for nobody.
    await add(drB, null, "2031-03-30T09:00:00Z");

    const report = async (query: string, who = "admin") => {
      const rows = (await call("GET", `/api/stats/returning?${query}`, who)).body as { staffId: number; served: number; new: number; backToClinic: number; backToStaff: number }[];
      return Object.fromEntries(rows.map((r) => [r.staffId === drA ? "A" : "B", [r.served, r.new, r.backToClinic, r.backToStaff]]));
    };
    assert.deepEqual(await report("site=all&from=2031-03-12&to=2031-03-12"), { A: [2, 1, 0, 0], B: [2, 1, 0, 0] });
    assert.deepEqual(await report("site=all&from=2031-03-01&to=2031-03-12"), { A: [2, 1, 0, 0], B: [3, 2, 1, 0] });
    assert.deepEqual(await report("site=turek&from=2031-03-01&to=2031-03-12"), { A: [2, 1, 0, 0], B: [1, 1, 0, 0] });
    assert.deepEqual(await report("site=poddebice&from=2031-03-01&to=2031-03-12"), { B: [2, 1, 1, 0] });
    assert.deepEqual(await report("site=all&from=2031-03-30&to=2031-03-30"), { A: [2, 2, 1, 1] });
    assert.deepEqual(await report("site=all&from=2031-03-31&to=2031-03-31"), { A: [1, 1, 0, 0] });
    // A doctor sees their own row; whether a patient is new still depends on everyone's visits.
    assert.deepEqual(await report("site=all&from=2031-03-01&to=2031-03-12", "dr.a"), { A: [2, 1, 0, 0] });
  });

  test("work time: planned hours and days off from the schedule, time at visits", async () => {
    await db.query(
      `INSERT INTO schedules (staff_id, site_id, starts_at, ends_at, kind) VALUES
         ($1, 'turek', '2026-11-02T07:00:00Z', '2026-11-02T15:00:00Z', 'work'),
         ($1, 'poddebice', '2026-11-05T07:00:00Z', '2026-11-05T11:00:00Z', 'work'),
         ($1, 'turek', '2026-11-09T00:00:00Z', '2026-11-09T22:00:00Z', 'absence')`,
      [drA],
    );
    const rows = (await call("GET", "/api/stats/worktime?site=all&from=2026-11-01&to=2026-11-30", "admin")).body;
    assert.deepEqual(rows.find((r: { staffId: number }) => r.staffId === drA), {
      staffId: drA, workMinutes: 720, workDays: 2, absenceDays: 1, visitMinutes: 75,
    });
    const turek = (await call("GET", "/api/stats/worktime?site=turek&from=2026-11-01&to=2026-11-30", "admin")).body;
    assert.equal(turek.find((r: { staffId: number }) => r.staffId === drA).workMinutes, 480);
  });

  test("cash register: counted balance plus cash at visits and money in, minus money out", async () => {
    assert.equal((await call("POST", "/api/cash", "recepcja", { siteId: "turek", kind: "in", amount: 10 })).status, 403);
    assert.equal((await call("GET", "/api/cash?site=all&from=2026-11-01&to=2026-11-30", "admin")).status, 400);
    // Before anyone counts it: all cash ever taken in Turek (300, 100, 250 and the cash part 150 of a split
    // payment). The list shows cash by when it was taken, and these visits were all closed just now.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());
    let cash = (await call("GET", `/api/cash?site=turek&from=${today}&to=${today}`, "admin")).body;
    assert.equal(cash.balance, 800);
    assert.equal(cash.open, false);
    assert.equal(cash.visits.length, 4);
    assert.equal(cash.visits[0].patientName, "Anna Nowak");

    assert.equal((await call("POST", "/api/cash", "admin", { siteId: "turek", kind: "open", amount: 1000 })).status, 201);
    await call("POST", "/api/cash", "admin", { siteId: "turek", kind: "in", amount: 50, note: "rozmienione" });
    await call("POST", "/api/cash", "admin", { siteId: "turek", kind: "out", amount: 20, note: "kawa" });
    const id = await visit(drB, anna, new Date().toISOString());
    await close(id, "recepcja", [{ serviceId: checkup, price: 100 }], "cash");
    cash = (await call("GET", `/api/cash?site=turek&from=${today}&to=${today}`, "admin")).body;
    assert.equal(cash.balance, 1130);
    assert.equal(cash.open, true);
    assert.deepEqual(cash.operations.map((o: { kind: string }) => o.kind).sort(), ["in", "open", "out"]);
    // Poddębice has its own register.
    assert.equal((await call("GET", `/api/cash?site=poddebice&from=${today}&to=${today}`, "admin")).body.balance, 0);
  });

  test("everyone writes the visit's description and edits visits, hygienists and reception too", async () => {
    const id = await visit(drB, jan, "2026-11-20T09:00:00Z");
    assert.equal((await call("PUT", `/api/appointments/${id}/treatment`, "higienistka", { text: "Skaling" })).status, 200);
    assert.equal((await call("PUT", `/api/appointments/${id}/treatment`, "recepcja", { text: "Skaling, piaskowanie" })).status, 200);
    assert.equal((await call("PATCH", `/api/appointments/${id}`, "higienistka", { notes: "x" })).status, 200);
  });

  test("a calendar note about a patient (remote check-up) counts nowhere, even marked done", async () => {
    // March 2027 holds one real visit of Anna's and the remote check-ups noted for her and Jan.
    const real = await visit(drA, anna, "2027-03-03T09:00:00Z", "turek", 30);
    await close(real, "recepcja", [{ serviceId: checkup, price: 100 }], "cash");
    for (const [patient, at] of [[anna, "2027-03-03T17:00:00Z"], [jan, "2027-03-04T17:00:00Z"]] as const) {
      const note = await call("POST", "/api/appointments", "recepcja", {
        siteId: "turek", staffId: drA, kind: "note", notes: "Kontrola zdalna", notePatientId: patient,
        startsAt: at, endsAt: new Date(Date.parse(at) + 15 * 60_000).toISOString(),
      });
      assert.equal(note.status, 201);
      // Even if it ever got the "done" status, it is not a visit of the patient.
      await db.query("UPDATE appointments SET status = 'done' WHERE id = $1", [note.body.id]);
    }
    const range = "site=all&from=2027-03-01&to=2027-03-31";
    assert.deepEqual((await call("GET", `/api/stats/financial?${range}`, "admin")).body.totals, { visits: 1, minutes: 30, revenue: 100 });
    const services = (await call("GET", `/api/stats/services?${range}`, "admin")).body as { count: number }[];
    assert.equal(services.reduce((n, r) => n + r.count, 0), 1);
    const worktime = (await call("GET", `/api/stats/worktime?${range}`, "admin")).body as { staffId: number; visitMinutes: number }[];
    assert.equal(worktime.find((r) => r.staffId === drA)?.visitMinutes, 30);
    const returning = (await call("GET", `/api/stats/returning?${range}`, "admin")).body as { served: number }[];
    assert.equal(returning.reduce((n, r) => n + r.served, 0), 1, "Jan, with only a remote check-up, was not served");
  });

  test("a bank transfer is a payment method of its own, shown in the calendar's visit", async () => {
    const id = await visit(drA, jan, "2026-11-23T09:00:00Z");
    assert.equal((await close(id, "dr.a", [{ serviceId: filling, price: 300 }], "transfer")).status, 200);
    const day = await call("GET", "/api/appointments?site=turek&from=2026-11-23T00:00:00Z&to=2026-11-24T00:00:00Z", "recepcja");
    const shown = day.body.find((a: { id: number }) => a.id === id);
    assert.deepEqual(shown.payments, [{ method: "transfer", methodLabel: "przelew", amount: 300 }]);
  });
});
