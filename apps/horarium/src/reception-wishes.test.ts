// Reception's wishes of December 2026: the "who is calling" search, swapping the patient of a booked
// visit, and how far ahead the work schedule goes.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

const PASSWORD = "correct-horse-battery";

describe("reception wishes", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  const tokens: Record<string, string> = {};
  let staffId: number;
  let anna: number;
  let jan: number;

  async function call(method: string, url: string, who: string, payload?: unknown) {
    const res = await app.inject({ method: method as "GET", url, payload: payload as object, headers: { authorization: `Bearer ${tokens[who]}` } });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  }

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { twoFactor: false });
    await createUser(db, { login: "admin", name: "Admin", role: "admin", password: PASSWORD });
    await createUser(db, { login: "recepcja", name: "Recepcja", role: "reception", password: PASSWORD });
    for (const login of ["admin", "recepcja"]) {
      const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { login, password: PASSWORD } });
      tokens[login] = res.json().token;
    }
    staffId = (await call("POST", "/api/staff", "admin", { name: "Dr Lis", sites: ["turek"] })).body.id;
    anna = (await call("POST", "/api/patients", "recepcja", { firstName: "Anna", lastName: "Zielińska", phone: "600 111 222" })).body.id;
    jan = (await call("POST", "/api/patients", "recepcja", { firstName: "Jan", lastName: "Zieliński", phone: "600 333 444" })).body.id;
  });

  after(async () => {
    await app.close();
    await db.end();
  });

  test("search by phone digits shows the patient's next visits and their last one", async () => {
    const future = new Date(Date.now() + 3 * 86_400_000);
    future.setUTCHours(9, 0, 0, 0);
    const past = new Date(Date.now() - 30 * 86_400_000);
    past.setUTCHours(9, 0, 0, 0);
    const upcoming = await call("POST", "/api/appointments", "recepcja", { siteId: "turek", staffId, patientId: anna, title: "Kontrola", startsAt: future.toISOString(), endsAt: new Date(future.getTime() + 1_800_000).toISOString() });
    assert.equal(upcoming.status, 201);
    const old = await call("POST", "/api/appointments", "recepcja", { siteId: "turek", staffId, patientId: anna, title: "Kontrola", startsAt: past.toISOString(), endsAt: new Date(past.getTime() + 1_800_000).toISOString() });
    await db.query("UPDATE appointments SET status = 'done' WHERE id = $1", [old.body.id]);

    const byPhone = await call("GET", "/api/patients/lookup?q=111%20222", "recepcja");
    assert.equal(byPhone.status, 200);
    assert.equal(byPhone.body.length, 1);
    assert.equal(byPhone.body[0].id, anna);
    assert.deepEqual(byPhone.body[0].upcoming.map((v: { id: number }) => v.id), [upcoming.body.id]);
    assert.equal(byPhone.body[0].upcoming[0].staffName, "Dr Lis");
    assert.equal(byPhone.body[0].lastVisit, past.toISOString());

    const byName = await call("GET", "/api/patients/lookup?q=zieli", "recepcja");
    assert.deepEqual(byName.body.map((p: { id: number }) => p.id).sort(), [anna, jan].sort());
    assert.deepEqual(byName.body.find((p: { id: number }) => p.id === jan).upcoming, []);
    assert.deepEqual((await call("GET", "/api/patients/lookup?q=z", "recepcja")).body, []);
  });

  test("a booked visit can go to another patient; a closed one cannot; the history names both", async () => {
    const start = new Date(Date.now() + 5 * 86_400_000);
    start.setUTCHours(10, 0, 0, 0);
    const visit = await call("POST", "/api/appointments", "recepcja", { siteId: "turek", staffId, patientId: anna, title: "Higienizacja", startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3_600_000).toISOString() });
    await db.query("INSERT INTO sms_reminders (appointment_id, starts_at, phone, status) VALUES ($1, $2, '+48600111222', 'sent')", [visit.body.id, start]);

    const swap = await call("PATCH", `/api/appointments/${visit.body.id}`, "recepcja", { patientId: jan });
    assert.equal(swap.status, 200);
    const row = (await db.query("SELECT patient_id, starts_at, title FROM appointments WHERE id = $1", [visit.body.id])).rows[0];
    assert.equal(row.patient_id, jan);
    assert.equal(row.title, "Higienizacja");
    assert.equal((row.starts_at as Date).toISOString(), start.toISOString());
    // Anna's reminder is not Jan's: it goes, so Jan gets his own.
    assert.equal((await db.query("SELECT 1 FROM sms_reminders WHERE appointment_id = $1", [visit.body.id])).rowCount, 0);

    const history = await call("GET", `/api/appointments/${visit.body.id}/history`, "recepcja");
    const change = history.body.events.flatMap((e: { changes: { field: string }[] }) => e.changes).find((c: { field: string }) => c.field === "patient");
    assert.deepEqual(change, { field: "patient", from: "Anna Zielińska", to: "Jan Zieliński" });

    assert.equal((await call("PATCH", `/api/appointments/${visit.body.id}`, "recepcja", { patientId: 999_999 })).status, 400);
    await db.query("UPDATE appointments SET status = 'done' WHERE id = $1", [visit.body.id]);
    const closed = await call("PATCH", `/api/appointments/${visit.body.id}`, "recepcja", { patientId: anna });
    assert.equal(closed.status, 400);
    assert.match(closed.body.error, /zakończona/);
  });

  test("schedule coverage: the last day with hours and whether a weekly pattern exists", async () => {
    let coverage = (await call("GET", "/api/schedules/coverage", "recepcja")).body;
    assert.deepEqual(coverage.find((c: { staffId: number }) => c.staffId === staffId), { staffId, lastDay: null, hasPattern: false });

    assert.equal((await call("PUT", `/api/staff/${staffId}/pattern`, "admin", { days: [{ weekday: 1, siteId: "turek", starts: "08:00", ends: "16:00" }] })).status, 200);
    const gen = await call("POST", `/api/staff/${staffId}/schedule/generate`, "recepcja", { from: "2026-12-01", to: "2027-01-31" });
    assert.equal(gen.status, 200);
    coverage = (await call("GET", "/api/schedules/coverage", "recepcja")).body;
    // The last Monday of January 2027 is the 25th.
    assert.deepEqual(coverage.find((c: { staffId: number }) => c.staffId === staffId), { staffId, lastDay: "2027-01-25", hasPattern: true });
  });

  test("a visit moved to a time when the doctor works in Poddębice goes to Poddębice", async () => {
    const dr = (await call("POST", "/api/staff", "admin", { name: "Dr Sowa", sites: ["turek", "poddebice"] })).body.id;
    // Tuesday in Turek, Wednesday in Poddębice.
    await call("POST", "/api/schedules", "admin", { staffId: dr, siteId: "turek", startsAt: "2027-02-02T07:00:00Z", endsAt: "2027-02-02T15:00:00Z" });
    await call("POST", "/api/schedules", "admin", { staffId: dr, siteId: "poddebice", startsAt: "2027-02-03T07:00:00Z", endsAt: "2027-02-03T15:00:00Z" });
    const visit = await call("POST", "/api/appointments", "recepcja", { siteId: "turek", staffId: dr, patientId: anna, title: "Kontrola", startsAt: "2027-02-02T08:00:00Z", endsAt: "2027-02-02T08:30:00Z" });
    assert.equal(visit.status, 201);

    const moved = await call("PATCH", `/api/appointments/${visit.body.id}`, "recepcja", { startsAt: "2027-02-03T09:00:00Z" });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.siteId, "poddebice");
    assert.deepEqual(moved.body.warnings, []);
    assert.equal((await db.query("SELECT site_id FROM appointments WHERE id = $1", [visit.body.id])).rows[0].site_id, "poddebice");

    // Back to Tuesday: Turek again. Outside any hours (Thursday) it stays where it was.
    assert.equal((await call("PATCH", `/api/appointments/${visit.body.id}`, "recepcja", { startsAt: "2027-02-02T10:00:00Z" })).body.siteId, "turek");
    assert.equal((await call("PATCH", `/api/appointments/${visit.body.id}`, "recepcja", { startsAt: "2027-02-04T10:00:00Z" })).body.siteId, "turek");
    // A clinic chosen on purpose wins.
    assert.equal((await call("PATCH", `/api/appointments/${visit.body.id}`, "recepcja", { startsAt: "2027-02-03T11:00:00Z", siteId: "turek" })).body.siteId, "turek");
  });

  test("the calendar's visits carry the patient's phone for the hover card", async () => {
    const day = await call("GET", "/api/appointments?site=all&from=2027-02-01T00:00:00Z&to=2027-02-06T00:00:00Z", "recepcja");
    assert.equal(day.status, 200);
    const visit = day.body.find((a: { patientId: number }) => a.patientId === anna);
    assert.match(visit.patientPhone, /111/);
  });
});
