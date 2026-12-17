import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

const PASSWORD = "correct-horse-battery";

describe("medical panel, discreet mark and closing a free visit", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  const tokens: Record<string, string> = {};
  let dr: number;
  let anna: number;
  let checkup: number;

  async function call(method: string, url: string, who: string | null, payload?: unknown) {
    const res = await app.inject({
      method: method as "GET",
      url,
      payload: payload as object,
      headers: who ? { authorization: `Bearer ${tokens[who]}` } : {},
    });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  }

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { twoFactor: false });
    dr = (await db.query<{ id: number }>("INSERT INTO staff (name) VALUES ('Dr A') RETURNING id")).rows[0].id;
    await db.query("INSERT INTO staff_sites VALUES ($1, 'turek')", [dr]);
    checkup = (
      await db.query<{ id: number }>(
        "INSERT INTO services (category, name, duration_minutes, price_min, price_max) VALUES ('Stomatologia', 'Kontrola', 15, 0, 0) RETURNING id",
      )
    ).rows[0].id;
    anna = (await db.query<{ id: number }>("INSERT INTO patients (first_name, last_name) VALUES ('Anna', 'Nowak') RETURNING id")).rows[0].id;
    await createUser(db, { login: "recepcja", name: "Recepcja", role: "reception", password: PASSWORD });
    await createUser(db, { login: "dr.a", name: "Dr A", role: "doctor", password: PASSWORD, staffId: dr });
    await createUser(db, { login: "higienistka", name: "Higienistka", role: "hygienist", password: PASSWORD });
    for (const login of ["recepcja", "dr.a", "higienistka"]) {
      const res = await call("POST", "/api/auth/login", null, { login, password: PASSWORD });
      assert.equal(res.status, 200);
      tokens[login] = res.body.token;
    }
  });

  after(async () => {
    await app.close();
    await db.end();
  });

  test("a doctor fills in the medical panel; the card returns it and the log keeps field names only", async () => {
    const empty = await call("GET", `/api/patients/${anna}`, "dr.a");
    assert.deepEqual(empty.body.medical, {
      generalDiseases: null, medications: null, anticoagulants: null, allergies: null, other: null, lastCbctOn: null, lastOpgOn: null,
    });
    const saved = await call("PUT", `/api/patients/${anna}/medical`, "dr.a", {
      allergies: "  penicylina ",
      anticoagulants: "Xarelto 20 mg",
      generalDiseases: "cukrzyca t. 2",
      lastCbctOn: "2025-03-12",
      lastOpgOn: "2026-10-01",
    });
    assert.equal(saved.status, 200);
    const card = await call("GET", `/api/patients/${anna}`, "higienistka");
    assert.equal(card.body.medical.allergies, "penicylina");
    assert.equal(card.body.medical.anticoagulants, "Xarelto 20 mg");
    assert.equal(card.body.medical.lastCbctOn, "2025-03-12");
    assert.equal(card.body.medical.lastOpgOn, "2026-10-01");
    assert.equal(card.body.medical.medications, null);
    const log = await db.query("SELECT changes FROM audit_log WHERE action = 'patient.medical' ORDER BY id DESC LIMIT 1");
    assert.deepEqual(log.rows[0].changes.fields.sort(), ["allergies", "anticoagulants", "generalDiseases", "lastCbctOn", "lastOpgOn"]);
    assert.doesNotMatch(JSON.stringify(log.rows[0].changes), /penicylina|Xarelto/);
    // Clearing a field; unknown fields and bad dates are refused.
    assert.equal((await call("PUT", `/api/patients/${anna}/medical`, "recepcja", { anticoagulants: "" })).status, 200);
    assert.equal((await call("GET", `/api/patients/${anna}`, "dr.a")).body.medical.anticoagulants, null);
    assert.equal((await call("PUT", `/api/patients/${anna}/medical`, "dr.a", { pesel: "123" })).status, 400);
    assert.equal((await call("PUT", `/api/patients/${anna}/medical`, "dr.a", { lastOpgOn: "wczoraj" })).status, 400);
    assert.equal((await call("PUT", `/api/patients/${anna}/medical`, "dr.a", { lastOpgOn: "2026-02-30" })).status, 400);
    assert.equal((await call("PUT", `/api/patients/999999/medical`, "dr.a", { other: "x" })).status, 404);
    assert.equal((await call("PUT", `/api/patients/${anna}/medical`, null, { other: "x" })).status, 401);
  });

  test("the discreet mark: set by any staff, shown on the card and on the patient's visits", async () => {
    const res = await call("PUT", `/api/patients/${anna}/attention`, "recepcja", { codes: ["late", "anxious"], note: " dzwonić po 16 " });
    assert.equal(res.status, 200);
    const card = await call("GET", `/api/patients/${anna}`, "dr.a");
    assert.deepEqual(card.body.attention, ["late", "anxious"]);
    assert.equal(card.body.attentionNote, "dzwonić po 16");
    assert.equal((await call("PUT", `/api/patients/${anna}/attention`, "dr.a", { codes: ["rude"], note: null })).status, 400);

    await db.query(
      "INSERT INTO appointments (site_id, staff_id, patient_id, starts_at, ends_at) VALUES ('turek', $1, $2, '2026-12-02T09:00:00Z', '2026-12-02T09:30:00Z')",
      [dr, anna],
    );
    const day = await call("GET", "/api/appointments?site=turek&from=2026-12-02T00:00:00Z&to=2026-12-03T00:00:00Z", "dr.a");
    assert.equal(day.status, 200);
    const visit = day.body.find((a: { patientId: number }) => a.patientId === anna);
    assert.deepEqual(visit.patientAttention, ["late", "anxious"]);

    assert.equal((await call("PUT", `/api/patients/${anna}/attention`, "dr.a", { codes: [], note: null })).status, 200);
    assert.deepEqual((await call("GET", `/api/patients/${anna}`, "dr.a")).body.attention, []);
  });

  test("a visit closes with nothing from the price list and no payment", async () => {
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO appointments (site_id, staff_id, patient_id, service_id, starts_at, ends_at)
       VALUES ('turek', $1, $2, $3, '2026-11-20T09:00:00Z', '2026-11-20T09:15:00Z') RETURNING id`,
      [dr, anna, checkup],
    );
    const id = rows[0].id;
    // A payment with nothing to pay, or a charge without a payment, is still refused.
    assert.equal((await call("PUT", `/api/appointments/${id}/checkout`, "dr.a", { items: [{ serviceId: checkup, price: 50 }], payments: [] })).status, 400);
    assert.equal((await call("PUT", `/api/appointments/${id}/checkout`, "dr.a", { items: [], payments: [{ method: "cash", amount: 0 }] })).status, 400);
    assert.equal((await call("PUT", `/api/appointments/${id}/checkout`, "dr.a", { items: [{ serviceId: checkup, price: 0 }], payments: [{ method: "card", amount: 0 }] })).status, 400);

    const res = await call("PUT", `/api/appointments/${id}/checkout`, "dr.a", { items: [], payments: [] });
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 0);
    const visit = (await db.query("SELECT status, service_id FROM appointments WHERE id = $1", [id])).rows[0];
    assert.equal(visit.status, "done");
    assert.equal(visit.service_id, checkup);
    const back = await call("GET", `/api/appointments/${id}/checkout`, "dr.a");
    assert.deepEqual(back.body, { items: [], payments: [] });
  });

  test("a visit with only services at 0 zł closes without a payment method", async () => {
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO appointments (site_id, staff_id, patient_id, service_id, starts_at, ends_at)
       VALUES ('turek', $1, $2, $3, '2026-11-20T10:00:00Z', '2026-11-20T10:15:00Z') RETURNING id`,
      [dr, anna, checkup],
    );
    const id = rows[0].id;
    const res = await call("PUT", `/api/appointments/${id}/checkout`, "dr.a", { items: [{ serviceId: checkup, price: 0 }], payments: [] });
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 0);
    assert.equal((await db.query("SELECT status FROM appointments WHERE id = $1", [id])).rows[0].status, "done");
    const back = await call("GET", `/api/appointments/${id}/checkout`, "dr.a");
    assert.equal(back.body.items.length, 1);
    assert.deepEqual(back.body.payments, []);
  });
});
