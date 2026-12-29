import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

describe("podejrzani pacjenci i archiwizacja", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { twoFactor: false });
    for (const [login, role] of [["recepcja", "reception"], ["admin", "admin"]] as const) {
      await createUser(db, { login, name: login, role, password: "correct-horse-battery" });
      tokens[login] = (
        await app.inject({ method: "POST", url: "/api/auth/login", payload: { login, password: "correct-horse-battery" } })
      ).json().token;
    }
    const staffId = (await db.query("INSERT INTO staff (name) VALUES ('Dr X') RETURNING id")).rows[0].id;
    let hour = 7;
    // name, first, last, phone, visit status (null: none)
    for (const [key, first, last, phone, visit] of [
      ["ok", "Anna", "Zielińska", "+48600100200", "done"],
      ["booked", "Jan", "Adamski", "+48600100201", "booked"],
      ["noPhone", "Ewa", "Bąk", null, "done"],
      ["noFirst", "", "Celińska", "+48600100203", "done"],
      ["dashLast", "Olga", " - ", "+48600100204", "done"],
      ["noVisit", "Piotr", "Dudek", "+48600100205", null],
      ["onlyDeleted", "Marek", "Ekiert", "+48600100206", "deleted"],
      ["cancelled", "Iga", "Fik", "+48600100207", "cancelled"],
      ["noName", "", "(brak nazwiska)", "+48600100208", "done"],
    ] as const) {
      const { rows } = await db.query("INSERT INTO patients (first_name, last_name, phone) VALUES ($1, $2, $3) RETURNING id", [
        first,
        last,
        phone,
      ]);
      ids[key] = rows[0].id;
      if (visit) {
        const start = `2026-11-02T${String(hour++).padStart(2, "0")}:00:00Z`;
        await db.query(
          `INSERT INTO appointments (site_id, staff_id, patient_id, starts_at, ends_at, status, source)
           VALUES ('turek', $1, $2, $3, $3::timestamptz + interval '30 minutes', $4, 'desk')`,
          [staffId, ids[key], start, visit],
        );
      }
    }
  });
  after(async () => {
    await app.close();
    await db.end();
  });

  const call = (who: string, method: "GET" | "POST" | "DELETE", url: string) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}` } });
  const list = async (query = "") => (await call("recepcja", "GET", `/api/patients/list?pageSize=100${query}`)).json();
  const reasons = (body: { items: { id: number; suspect: string[] }[] }) =>
    Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, body.items.find((p) => p.id === id)?.suspect]));

  test("marks what is missing and puts suspicious cards at the end of the list", async () => {
    const all = await list();
    assert.equal(all.total, 9);
    assert.deepEqual(reasons(all), {
      ok: [],
      booked: [],
      noPhone: ["phone"],
      noFirst: ["firstName"],
      dashLast: ["lastName"],
      noVisit: ["visits"],
      onlyDeleted: ["visits"],
      cancelled: [],
      noName: ["firstName", "lastName"],
    });
    const order = all.items.map((p: { id: number }) => p.id);
    // Clean ones first, alphabetically; then the suspicious ones. Among those, names like " - " or "(brak nazwiska)"
    // sort differently by database locale, so only the order of the ordinary surnames is checked.
    assert.deepEqual(order.slice(0, 3), [ids.booked, ids.cancelled, ids.ok]);
    assert.deepEqual(new Set(order.slice(3)), new Set([ids.dashLast, ids.noName, ids.noPhone, ids.noFirst, ids.noVisit, ids.onlyDeleted]));
    const plain = order.filter((id: number) => [ids.noPhone, ids.noFirst, ids.noVisit, ids.onlyDeleted].includes(id));
    assert.deepEqual(plain, [ids.noPhone, ids.noFirst, ids.noVisit, ids.onlyDeleted]);
    assert.deepEqual(all.counts, { suspect: 6, archived: 0, duplicates: 0 });

    const suspect = await list("&view=suspect");
    assert.equal(suspect.total, 6);
    assert.ok(suspect.items.every((p: { suspect: string[] }) => p.suspect.length > 0));
    assert.equal((await list("&view=suspect&q=dudek")).total, 1);
  });

  test("pages line up where the clean cards end and the suspicious ones begin", async () => {
    // Three clean cards, then six suspicious: with 2 on a page the second one holds some of each.
    const whole = (await list()).items;
    for (const size of [1, 2, 3, 4]) {
      const paged = [];
      for (let page = 1; page <= Math.ceil(whole.length / size) + 1; page++) {
        const { items, total } = (await call("recepcja", "GET", `/api/patients/list?pageSize=${size}&page=${page}`)).json();
        assert.equal(total, 9);
        paged.push(...items);
      }
      assert.deepEqual(paged, whole, `${size} on a page`);
    }
  });

  test("the tab counts come on their own, and with the list for a browser tab left open from before", async () => {
    const counts = await call("recepcja", "GET", "/api/patients/list/counts");
    assert.deepEqual(counts.json(), { suspect: 6, archived: 0, duplicates: 0 });
    assert.equal((await app.inject({ method: "GET", url: "/api/patients/list/counts" })).statusCode, 401);

    const { counts: old, ...rest } = await list();
    assert.deepEqual(old, counts.json());
    assert.deepEqual(await list("&counts=false"), rest);
  });

  test("only an admin archives; the patient leaves the list, keeps the card and can come back", async () => {
    assert.equal((await call("recepcja", "POST", `/api/patients/${ids.noVisit}/archive`)).statusCode, 403);
    assert.equal((await call("admin", "POST", `/api/patients/${ids.noVisit}/archive`)).statusCode, 200);
    assert.equal((await call("admin", "POST", "/api/patients/999999/archive")).statusCode, 404);

    const all = await list();
    assert.equal(all.total, 8);
    assert.ok(!all.items.some((p: { id: number }) => p.id === ids.noVisit));
    assert.deepEqual(all.counts, { suspect: 5, archived: 1, duplicates: 0 });
    assert.deepEqual((await call("recepcja", "GET", "/api/patients/list/counts")).json(), all.counts);
    const archived = await list("&view=archived");
    assert.deepEqual(archived.items.map((p: { id: number }) => p.id), [ids.noVisit]);
    assert.ok(archived.items[0].archivedAt);

    const card = await call("recepcja", "GET", `/api/patients/${ids.noVisit}`);
    assert.equal(card.statusCode, 200);
    assert.ok(card.json().archivedAt);
    const log = await db.query("SELECT action FROM audit_log WHERE entity_id = $1 AND action LIKE 'patient.%' ORDER BY id", [
      String(ids.noVisit),
    ]);
    assert.ok(log.rows.some((r) => r.action === "patient.archive"));

    assert.equal((await call("recepcja", "DELETE", `/api/patients/${ids.noVisit}/archive`)).statusCode, 403);
    assert.equal((await call("admin", "DELETE", `/api/patients/${ids.noVisit}/archive`)).statusCode, 200);
    assert.equal((await list()).total, 9);
    assert.equal((await call("recepcja", "GET", `/api/patients/${ids.noVisit}`)).json().archivedAt, null);
  });
});
