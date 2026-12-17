import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

const PASSWORD = "correct-horse-battery";

describe("phone consultations on the patient card", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  const tokens: Record<string, string> = {};
  let patientId: number;
  let drA: number;

  const call = (who: string, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: Record<string, unknown>) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}` }, ...(payload === undefined ? {} : { payload }) });
  const base = () => `/api/patients/${patientId}/phone-consultations`;
  const card = async () => (await call("recepcja", "GET", `/api/patients/${patientId}`)).json();

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { twoFactor: false });
    drA = (await db.query<{ id: number }>("INSERT INTO staff (name) VALUES ('Dr A') RETURNING id")).rows[0].id;
    await db.query("INSERT INTO staff_sites VALUES ($1, 'turek')", [drA]);
    for (const [login, role, staffId] of [
      ["recepcja", "reception", null],
      ["admin", "admin", null],
      ["dr.a", "doctor", drA],
    ] as const) {
      await createUser(db, { login, name: `${login} imię`, role, password: PASSWORD, staffId });
      tokens[login] = (await app.inject({ method: "POST", url: "/api/auth/login", payload: { login, password: PASSWORD } })).json().token;
    }
    patientId = (await db.query("INSERT INTO patients (first_name, last_name) VALUES ('Ewa', 'Próbna') RETURNING id")).rows[0].id;
  });
  after(async () => {
    await app.close();
    await db.end();
  });

  test("a doctor writes one: it is on the card, under their name, with no time in the calendar", async () => {
    const res = await call("dr.a", "POST", base(), { calledAt: "2026-11-10T09:15:00Z", description: "  Ból po ekstrakcji, zalecono ibuprofen.  " });
    assert.equal(res.statusCode, 201);
    const [c] = (await card()).phoneConsultations;
    assert.equal(c.calledAt, "2026-11-10T09:15:00.000Z");
    assert.equal(c.staffId, drA);
    assert.equal(c.staffName, "Dr A");
    assert.equal(c.description, "Ból po ekstrakcji, zalecono ibuprofen.");
    // Not a visit: the card's visits, the calendar and the statistics stay empty.
    assert.deepEqual((await card()).appointments, []);
    const day = await call("admin", "GET", "/api/appointments?site=all&from=2026-11-10T00:00:00Z&to=2026-11-11T00:00:00Z");
    assert.equal(day.statusCode, 200);
    assert.equal(day.json().appointments?.length ?? day.json().length, 0);
    const stats = (await call("admin", "GET", "/api/stats/financial?site=all&from=2026-11-01&to=2026-11-30")).json();
    assert.deepEqual(stats.totals, { visits: 0, minutes: 0, revenue: 0 });
    // The change log says it happened, not what was said.
    const log = await db.query("SELECT action, changes FROM audit_log WHERE action LIKE 'patient.phone%'");
    assert.equal(log.rows.length, 1);
    assert.ok(!JSON.stringify(log.rows[0].changes).includes("ibuprofen"));
  });

  test("anyone at the desk can write one; without a time it is now, and an empty or future one is refused", async () => {
    const res = await call("recepcja", "POST", base(), { staffId: drA, description: "Pacjentka pyta o wynik." });
    assert.equal(res.statusCode, 201);
    const c = (await card()).phoneConsultations.find((x: { id: number }) => x.id === res.json().id);
    assert.ok(Math.abs(Date.parse(c.calledAt) - Date.now()) < 60_000);
    assert.equal(c.staffName, "Dr A");
    assert.equal((await call("recepcja", "POST", base(), { description: "   " })).statusCode, 400);
    const later = new Date(Date.now() + 86_400_000).toISOString();
    assert.equal((await call("recepcja", "POST", base(), { calledAt: later, description: "x" })).statusCode, 400);
    assert.equal((await call("recepcja", "POST", "/api/patients/999999/phone-consultations", { description: "x" })).statusCode, 404);
  });

  test("only its author or an admin corrects or removes it; a removed one leaves the card", async () => {
    const id = (await call("dr.a", "POST", base(), { calledAt: "2026-11-12T10:00:00Z", description: "Pierwsza wersja" })).json().id;
    assert.equal((await call("recepcja", "PATCH", `${base()}/${id}`, { description: "Nie moja" })).statusCode, 403);
    assert.equal((await call("dr.a", "PATCH", `${base()}/${id}`, { description: "Poprawiona" })).statusCode, 200);
    let c = (await card()).phoneConsultations.find((x: { id: number }) => x.id === id);
    assert.equal(c.description, "Poprawiona");
    assert.equal(c.calledAt, "2026-11-12T10:00:00.000Z");
    assert.ok(c.updatedAt);
    assert.equal((await call("recepcja", "DELETE", `${base()}/${id}`)).statusCode, 403);
    assert.equal((await call("admin", "DELETE", `${base()}/${id}`)).statusCode, 200);
    c = (await card()).phoneConsultations.find((x: { id: number }) => x.id === id);
    assert.equal(c, undefined);
    assert.equal((await call("admin", "DELETE", `${base()}/${id}`)).statusCode, 404);
    // Kept in the table for the record.
    const kept = await db.query("SELECT removed_at FROM patient_phone_consultations WHERE id = $1", [id]);
    assert.ok(kept.rows[0].removed_at);
  });
});
