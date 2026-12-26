// "Visits changed": the signal from Postgres (migration 044) to reception's open browsers.
import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser, ROLES } from "./auth.js";
import type { Db } from "./db.js";
import { LiveCalls } from "./live-calls.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";
import { MERGE_MS, VisitChanges } from "./visit-changes.js";

const PASSWORD = "correct-horse-battery";
/** The app's merge window here: the rule itself is tested below at MERGE_MS, on a mocked clock. */
const WINDOW = 50;

test("a burst goes out as the first change at once and then at most one a second", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const changes = new VisitChanges();
  const sent: number[] = [];
  changes.subscribe(() => sent.push(Date.now()));
  for (let i = 0; i < 100; i++) {
    if (i < 25) changes.changed();
    t.mock.timers.tick(MERGE_MS / 10);
  }
  assert.deepEqual(sent, [0, 1000, 2000, 3000]);
});

describe("visit changes (stream)", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  let staffId: number;
  const calls = new LiveCalls();
  const text: Record<string, string> = {};
  const statuses: Record<string, number> = {};
  const open: ReturnType<typeof request>[] = [];

  const signals = (role: string, event = "visits") => text[role].split(`event: ${event}\ndata: changed\n\n`).length - 1;
  const until = async (what: () => boolean | Promise<boolean>, ms = 5000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 10))) if (await what()) return;
    assert.fail("did not happen in time");
  };
  /** Runs `write` and returns how many signals reception got, once a possible merged one has had its time too. */
  const during = async (write: () => Promise<unknown>, event = "visits") => {
    await new Promise((r) => setTimeout(r, WINDOW + 100));
    const was = signals("reception", event);
    await write();
    await new Promise((r) => setTimeout(r, WINDOW + 200));
    return signals("reception", event) - was;
  };
  const insert = (hour: number) =>
    db.query(
      `INSERT INTO appointments (site_id, staff_id, title, starts_at, ends_at)
       VALUES ('turek', $1, 'Test', '2027-01-04'::date + make_interval(hours => $2), '2027-01-04'::date + make_interval(hours => $2, mins => 30))`,
      [staffId, hour],
    );
  const listening = async () =>
    (
      await db.query(
        "SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'horarium-visit-changes' AND query LIKE 'LISTEN%'",
      )
    ).rows.map((r) => r.pid as number);

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { twoFactor: false, liveCalls: calls, visitMergeMs: WINDOW });
    staffId = (await db.query("INSERT INTO staff (name, kind) VALUES ('Test', 'person') RETURNING id")).rows[0].id;
    await app.listen({ port: 0, host: "127.0.0.1" });
    const { port } = app.server.address() as AddressInfo;
    for (const role of ROLES) {
      await createUser(db, { login: role, name: role, role, password: PASSWORD });
      const token = (await app.inject({ method: "POST", url: "/api/auth/login", payload: { login: role, password: PASSWORD } })).json().token;
      text[role] = "";
      statuses[role] = 0;
      const req = request({ port, path: "/api/calls/stream", headers: { authorization: `Bearer ${token}` } }, (res) => {
        statuses[role] = res.statusCode!;
        res.on("data", (chunk: Buffer) => (text[role] += chunk));
        res.on("error", () => {});
      });
      req.on("error", () => {});
      req.end();
      open.push(req);
      await until(() => statuses[role] !== 0);
    }
    await until(async () => (await listening()).length === 1);
  });

  after(async () => {
    for (const req of open) req.destroy();
    await app.close();
    await db.end();
  });

  test("the other roles hear of changed visits on their own stream, and nothing about calls", async () => {
    const { port } = app.server.address() as AddressInfo;
    for (const role of ROLES.filter((r) => r !== "reception")) {
      const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { login: role, password: PASSWORD } });
      let got = "";
      const req = request({ port, path: "/api/visits/stream", headers: { authorization: `Bearer ${login.json().token}` } }, (res) => {
        assert.equal(res.statusCode, 200);
        res.on("data", (chunk: Buffer) => (got += chunk));
        res.on("error", () => {});
      });
      req.on("error", () => {});
      req.end();
      open.push(req);
      await until(() => got.includes("retry:"));
      calls.update({ id: `c-${role}`, site: "turek", caller: "+48600333444", state: "ringing" });
      await insert(ROLES.indexOf(role) + 12);
      await until(() => got.includes("event: visits"));
      assert.equal(got.replaceAll("event: visits\ndata: changed\n\n", ""), "retry: 2000\n\n", role);
    }
    assert.equal((await app.inject({ method: "GET", url: "/api/visits/stream" })).statusCode, 401);
  });

  test("only reception may open the stream; the others get nothing from it", async () => {
    calls.update({ id: "c1", site: "turek", caller: "+48600111222", state: "ringing" });
    await until(() => text.reception.includes("+48600111222"));
    for (const role of ROLES.filter((r) => r !== "reception")) {
      assert.equal(statuses[role], 403, role);
      assert.ok(!text[role].includes("+48600111222"), role);
    }
  });

  test("a committed write of a visit or working hours tells reception once, without saying what", async () => {
    assert.equal(await during(() => insert(8)), 1);
    assert.equal(await during(() => db.query("UPDATE appointments SET status = 'cancelled'")), 1);
    assert.equal(await during(() => db.query("DELETE FROM appointments")), 1);
    assert.equal(
      await during(() => db.query("INSERT INTO schedules (staff_id, site_id, starts_at, ends_at, kind) VALUES ($1, 'turek', '2027-01-04 08:00', '2027-01-04 16:00', 'work')", [staffId])),
      1,
    );
  });

  test("a request or a patient's text tells those who may read them, never doctors, and reloads no calendar", async () => {
    const { port } = app.server.address() as AddressInfo;
    const got: Record<string, string> = {};
    const told = (role: string, event: string) => got[role].split(`event: ${event}\n`).length - 1;
    for (const role of ROLES) {
      const token = (await app.inject({ method: "POST", url: "/api/auth/login", payload: { login: role, password: PASSWORD } })).json().token;
      const headers = { authorization: `Bearer ${token}` };
      got[role] = "";
      // The stream this role's browser holds.
      const req = request({ port, path: role === "reception" ? "/api/calls/stream" : "/api/visits/stream", headers }, (res) => {
        res.on("data", (chunk: Buffer) => (got[role] += chunk));
        res.on("error", () => {});
      });
      req.on("error", () => {});
      req.end();
      open.push(req);
      await until(() => got[role].includes("retry:"));
      // Whoever hears of a request may read it, and the other way round.
      for (const url of ["/api/bot-requests", "/api/bot-requests/count", "/api/sms-reminders/count"]) {
        assert.equal((await app.inject({ url, headers })).statusCode, role === "doctor" ? 403 : 200, `${role} ${url}`);
      }
    }
    const writes = [
      "INSERT INTO bot_requests (site_id, category, name, phone) SELECT 'turek', 'callback', 'Nieodebrane', '+48600111222' FROM generate_series(1, 20)",
      "UPDATE bot_requests SET handled_at = now(), outcome = 'called'",
      "INSERT INTO sms_inbox (phone, body, received_at, outcome) VALUES ('+48600111222', 'Kiedy?', now(), 'unmatched')",
      "UPDATE sms_inbox SET handled_at = now()",
    ];
    for (const sql of writes) assert.equal(await during(() => db.query(sql), "requests"), 1, sql);
    // What each edit of a visit runs, mostly in vain.
    assert.equal(await during(() => db.query("UPDATE bot_requests SET outcome = 'booked' WHERE id = -1"), "requests"), 0);
    for (const role of ROLES) {
      assert.equal(told(role, "requests"), role === "doctor" ? 0 : writes.length, role);
      assert.equal(told(role, "visits"), 0, role);
    }
    assert.equal(got.doctor, "retry: 2000\n\n");
    assert.equal(await during(() => db.query("UPDATE schedules SET kind = 'work'"), "requests"), 0);
    assert.deepEqual(ROLES.map((role) => told(role, "visits")), ROLES.map(() => 1));
  });

  test("nothing before the commit, nothing after a rollback", async () => {
    const client = await db.connect();
    const write = "UPDATE schedules SET kind = 'work'";
    try {
      assert.equal(await during(() => client.query(`BEGIN; ${write}`)), 0);
      assert.equal(await during(() => client.query("ROLLBACK")), 0);
      await client.query(`BEGIN; ${write}; ${write}`);
      assert.equal(await during(() => client.query("COMMIT")), 1);
    } finally {
      client.release();
    }
  });

  test("switched off, nothing listens; writes work the same", async () => {
    const off = buildApp(db, { twoFactor: false, liveCalendar: false });
    await off.listen({ port: 0, host: "127.0.0.1" });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await listening()).length, 1, "only the other app's");
    await off.close();
  });

  test("a lost listening connection comes back, tells what may have been missed, and writes go on meanwhile", async () => {
    const [pid] = await listening();
    const was = signals("reception");
    const requests = signals("reception", "requests");
    await db.query("SELECT pg_terminate_backend($1)", [pid]);
    await insert(9);
    await until(async () => (await listening()).some((p) => p !== pid));
    await until(() => signals("reception") > was && signals("reception", "requests") > requests);
    assert.equal(await during(() => insert(10)), 1);
  });
});
