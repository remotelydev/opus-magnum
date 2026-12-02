import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { checkMarks } from "./dental.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

describe("checkMarks", () => {
  test("takes codes only where they belong, and surfaces only for surface codes", () => {
    assert.deepEqual(checkMarks({ teeth: [16, 16, 15], kind: "pathology", code: "caries", surfaces: ["o", "M"] }), {
      teeth: [16, 15],
      surfaces: ["M", "O"],
      description: null,
    });
    assert.deepEqual(checkMarks({ teeth: [16], kind: "existing", code: "crown", surfaces: ["O"], description: " porcelana " }), {
      teeth: [16],
      surfaces: [],
      description: "porcelana",
    });
    assert.ok("error" in checkMarks({ teeth: [16], kind: "pathology", code: "filling" }));
    assert.ok("error" in checkMarks({ teeth: [19], kind: "pathology", code: "caries" }));
    assert.ok("error" in checkMarks({ teeth: [16], kind: "planned", code: "nope" }));
  });
});

describe("the dental chart on the patient card", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  const tokens: Record<string, string> = {};
  let patientId: number;

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { twoFactor: false });
    for (const [login, role] of [["recepcja", "reception"], ["admin", "admin"], ["lekarz", "doctor"], ["lekarz2", "doctor"]] as const) {
      await createUser(db, { login, name: `${login} imię`, role, password: "correct-horse-battery" });
      tokens[login] = (
        await app.inject({ method: "POST", url: "/api/auth/login", payload: { login, password: "correct-horse-battery" } })
      ).json().token;
    }
    patientId = (await db.query("INSERT INTO patients (first_name, last_name) VALUES ('Ewa', 'Próbna') RETURNING id")).rows[0].id;
    // An entry imported from Versum: caries on 16 (kind stays null in the table).
    await db.query(
      `INSERT INTO patient_dental_entries (patient_id, tooth, surface, diagnosis, doctor_name, color, recorded_at)
       VALUES ($1, 16, '16P5', 'Próchnica', 'lek. Versum', '#764e38', '2024-01-10T10:00:00Z')`,
      [patientId],
    );
  });
  after(async () => {
    await app.close();
    await db.end();
  });

  const call = (who: string, method: "GET" | "POST" | "DELETE", url: string, payload?: Record<string, unknown>) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}` }, ...(payload === undefined ? {} : { payload }) });
  const entries = async () => (await call("recepcja", "GET", `/api/patients/${patientId}`)).json().dentalEntries;
  const base = () => `/api/patients/${patientId}/dental-entries`;

  test("Versum's entries read as chart marks", async () => {
    const [e] = await entries();
    assert.equal(e.imported, true);
    assert.equal(e.kind, "pathology");
    assert.equal(e.code, "caries");
    assert.equal(e.surfaces, null);
    assert.equal(e.diagnosis, "Próchnica");
    assert.equal(e.doctorName, "lek. Versum");
  });

  test("a doctor marks teeth; reception sees the chart but cannot mark", async () => {
    const res = await call("lekarz", "POST", base(), { teeth: [16], kind: "planned", code: "filling", surfaces: ["O", "M"], description: "kompozyt" });
    assert.equal(res.statusCode, 201, res.body);
    const bridge = await call("lekarz", "POST", base(), { teeth: [24, 25, 26], kind: "planned", code: "bridge" });
    assert.equal(bridge.json().ids.length, 3);
    assert.equal((await call("recepcja", "POST", base(), { teeth: [11], kind: "pathology", code: "caries" })).statusCode, 403);
    assert.equal((await call("lekarz", "POST", base(), { teeth: [11], kind: "pathology", code: "crown" })).statusCode, 400);
    assert.equal(
      (await call("lekarz", "POST", `/api/patients/999999/dental-entries`, { teeth: [11], kind: "pathology", code: "caries" })).statusCode,
      404,
    );

    const list = await entries();
    const filling = list.find((e: { code: string }) => e.code === "filling");
    assert.equal(filling.kind, "planned");
    assert.deepEqual(filling.surfaces, ["M", "O"]);
    assert.equal(filling.description, "kompozyt");
    assert.equal(filling.doctorName, "lekarz imię");
    assert.equal(filling.imported, false);
    assert.equal(list.filter((e: { code: string }) => e.code === "bridge").length, 3);
  });

  test("a planned treatment done takes the chosen pathologies off the tooth", async () => {
    const list = await entries();
    const filling = list.find((e: { code: string }) => e.code === "filling");
    const caries = list.find((e: { imported: boolean }) => e.imported);
    const res = await call("lekarz2", "POST", `${base()}/${filling.id}/done`, { resolve: [caries.id] });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json().resolved, [caries.id]);
    assert.equal((await call("lekarz2", "POST", `${base()}/${filling.id}/done`, {})).statusCode, 409);
    assert.equal((await call("lekarz2", "POST", `${base()}/${caries.id}/done`, {})).statusCode, 400);

    const after = await entries();
    assert.ok(after.find((e: { id: number }) => e.id === filling.id).doneAt);
    assert.ok(after.find((e: { id: number }) => e.id === caries.id).resolvedAt);
    assert.equal((await call("lekarz", "POST", `${base()}/${caries.id}/resolve`)).statusCode, 409);
  });

  test("only the author or an admin removes a mark; Versum's entries are only resolved", async () => {
    const list = await entries();
    const [b1, b2] = list.filter((e: { code: string }) => e.code === "bridge");
    const caries = list.find((e: { imported: boolean }) => e.imported);
    assert.equal((await call("lekarz2", "DELETE", `${base()}/${b1.id}`)).statusCode, 403);
    assert.equal((await call("lekarz", "DELETE", `${base()}/${b1.id}`)).statusCode, 200);
    assert.equal((await call("admin", "DELETE", `${base()}/${b2.id}`)).statusCode, 200);
    assert.equal((await call("admin", "DELETE", `${base()}/${caries.id}`)).statusCode, 403);
    assert.equal((await entries()).filter((e: { code: string }) => e.code === "bridge").length, 1);
    // Kept in the table for the record, and every change is in the card's log.
    const kept = await db.query("SELECT count(*)::int AS n FROM patient_dental_entries WHERE removed_at IS NOT NULL");
    assert.equal(kept.rows[0].n, 2);
    const log = await db.query("SELECT action FROM audit_log WHERE entity = 'patient' AND action LIKE 'patient.dental%' ORDER BY id");
    assert.deepEqual(
      log.rows.map((r) => r.action),
      ["patient.dental_add", "patient.dental_add", "patient.dental_done", "patient.dental_remove", "patient.dental_remove"],
    );
  });
});
