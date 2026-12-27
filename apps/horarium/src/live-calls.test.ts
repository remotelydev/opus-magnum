// "Kto dzwoni": the phone system's call states, kept in memory and streamed to reception.
import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { KEEP_ENDED_MS, LiveCalls } from "./live-calls.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";
import { quiet } from "./test-wait.js";

const PASSWORD = "correct-horse-battery";
const KEY = "bot-key-for-tests-0123456789";

describe("live calls (memory)", () => {
  test("ringing, answered, ended; a call reception never rang is ignored", () => {
    let now = Date.parse("2026-12-22T10:00:00Z");
    const calls = new LiveCalls(() => now);
    const seen: number[] = [];
    calls.subscribe((list) => seen.push(list.length));
    assert.equal(calls.update({ id: "bot-only", site: "turek", caller: "+48600111222", state: "ended" }), false);
    assert.equal(calls.update({ id: "c1", site: "poddebice", caller: "+48600111222", state: "ringing" }), true);
    now += 5000;
    assert.equal(calls.update({ id: "c1", site: "poddebice", caller: "+48600111222", state: "answered" }), true);
    assert.equal(calls.update({ id: "c1", site: "poddebice", caller: "+48600111222", state: "answered" }), false);
    now += 60_000;
    calls.update({ id: "c1", site: "poddebice", caller: "+48600111222", state: "ended" });
    const [c] = calls.list();
    assert.deepEqual([c.state, c.ringingAt, c.answeredAt, c.endedAt], [
      "ended",
      "2026-12-22T10:00:00.000Z",
      "2026-12-22T10:00:05.000Z",
      "2026-12-22T10:01:05.000Z",
    ]);
    assert.equal(calls.update({ id: "c1", site: "poddebice", caller: "+48600111222", state: "unanswered" }), false, "an ended call stays ended");
    assert.deepEqual(seen, [1, 1, 1]);
    now += KEEP_ENDED_MS + 1;
    assert.deepEqual(calls.list(), []);
  });

  test("the bot passing a call on rings it afresh", () => {
    let now = 0;
    const calls = new LiveCalls(() => now);
    calls.update({ id: "c", site: "turek", caller: null, state: "ringing" });
    calls.update({ id: "c", site: "turek", caller: null, state: "unanswered" });
    now = 90_000;
    calls.update({ id: "c", site: "turek", caller: null, state: "ringing" });
    const [c] = calls.list();
    assert.deepEqual([c.state, c.ringingAt, c.endedAt], ["ringing", new Date(90_000).toISOString(), null]);
  });

  test("a caller who hangs up during the notice stops ringing", () => {
    const calls = new LiveCalls(() => 0);
    calls.update({ id: "c", site: "turek", caller: "+48600111222", state: "ringing" });
    assert.equal(calls.update({ id: "c", site: "turek", caller: "+48600111222", state: "ended" }), true);
    const [c] = calls.list();
    assert.deepEqual([c.state, c.answeredAt, c.endedAt], ["ended", null, new Date(0).toISOString()]);
  });
});

describe("live calls (routes)", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  let demoApp: FastifyInstance;
  const calls = new LiveCalls();
  const tokens: Record<string, string> = {};

  const post = (payload: object, key = KEY) => app.inject({ method: "POST", url: "/api/bot/calls", payload, headers: { "x-bot-key": key } });

  /** Opens the stream as `login` and returns the first `count` events (or the refusal's status). */
  const stream = (target: FastifyInstance, login: string, count: number, during?: () => Promise<unknown>) =>
    new Promise<{ status: number; events: { calls: { id: string; caller: string | null; state: string }[]; demo: boolean }[] }>((resolve, reject) => {
      const { port } = target.server.address() as AddressInfo;
      const req = request({ port, path: "/api/calls/stream", headers: { authorization: `Bearer ${tokens[login]}` } }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return resolve({ status: res.statusCode ?? 0, events: [] });
        }
        assert.match(String(res.headers["content-type"]), /^text\/event-stream/);
        // Kept alive, the connection outlives the stream and can hold up a stopping server for seconds.
        assert.equal(res.headers.connection, "close");
        const events: { calls: { id: string; caller: string | null; state: string }[]; demo: boolean }[] = [];
        let buffer = "";
        res.on("data", (chunk: Buffer) => {
          buffer += chunk.toString();
          let end: number;
          while ((end = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const data = block.split("\n").find((l) => l.startsWith("data: "));
            if (data) events.push(JSON.parse(data.slice(6)));
            if (events.length === 1 && during) during().catch(reject);
            if (events.length >= count) {
              req.destroy();
              return resolve({ status: 200, events });
            }
          }
        });
      });
      req.on("error", (e) => (e.message.includes("socket hang up") ? undefined : reject(e)));
      req.end();
    });

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { twoFactor: false, botKey: KEY, liveCalls: calls });
    demoApp = buildApp(db, { twoFactor: false, botKey: KEY, callDemo: true });
    for (const role of ["reception", "admin", "doctor"] as const) {
      await createUser(db, { login: role, name: role, role, password: PASSWORD });
      tokens[role] = (await app.inject({ method: "POST", url: "/api/auth/login", payload: { login: role, password: PASSWORD } })).json().token;
    }
    await app.listen({ port: 0, host: "127.0.0.1" });
    await demoApp.listen({ port: 0, host: "127.0.0.1" });
  });

  after(async () => {
    await app.close();
    await demoApp.close();
    await db.end();
  });

  test("only the phone system, with the shared key, reports calls", async () => {
    assert.equal((await post({ id: "x", site: "turek", state: "ringing" }, "wrong-key-wrong-key-wrong")).statusCode, 401);
    assert.equal((await app.inject({ method: "POST", url: "/api/bot/calls", payload: { id: "x", site: "turek", state: "ringing" } })).statusCode, 401);
    assert.equal((await post({ id: "x", site: "turek", state: "dialling" })).statusCode, 400);
    assert.deepEqual(calls.list(), []);
  });

  test("reception sees a call ring and get answered, at once", async () => {
    const seen = await stream(app, "reception", 3, async () => {
      await post({ id: "1734.5", site: "poddebice", caller: "+48 600-111-222", state: "ringing" });
      await post({ id: "1734.5", site: "poddebice", caller: "+48600111222", state: "answered" });
    });
    assert.equal(seen.status, 200);
    assert.deepEqual(seen.events[0], { calls: [], demo: false });
    assert.deepEqual(
      seen.events.slice(1).map((e) => e.calls.map((c) => [c.id, c.caller, c.state])),
      [[["1734.5", "+48600111222", "ringing"]], [["1734.5", "+48600111222", "answered"]]],
    );
  });

  test("a stream opened later starts with the calls as they are now, also one that ended meanwhile", async () => {
    const first = async () => (await stream(app, "reception", 1)).events[0].calls.map((c) => [c.id, c.state]);
    await post({ id: "late", site: "turek", caller: "+48600111333", state: "ringing" });
    assert.deepEqual((await first()).at(-1), ["late", "ringing"]);
    await post({ id: "late", site: "turek", caller: "+48600111333", state: "ended" });
    assert.deepEqual((await first()).at(-1), ["late", "ended"]);
  });

  test("only reception gets the stream and the made-up call; admins and doctors do not", async () => {
    assert.equal((await stream(app, "admin", 1)).status, 403);
    assert.equal((await stream(app, "doctor", 1)).status, 403);
    for (const role of ["admin", "doctor"]) {
      const auth = { authorization: `Bearer ${tokens[role]}` };
      const res = await demoApp.inject({ method: "POST", url: "/api/calls/demo", payload: { site: "turek" }, headers: auth });
      assert.equal(res.statusCode, 403);
    }
    assert.equal((await app.inject({ method: "GET", url: "/api/calls/stream" })).statusCode, 401);
  });

  test("the made-up call exists only on the preview", async () => {
    const auth = { authorization: `Bearer ${tokens.reception}` };
    assert.equal((await app.inject({ method: "POST", url: "/api/calls/demo", payload: { site: "turek" }, headers: auth })).statusCode, 404);
    const seen = await stream(demoApp, "reception", 2, () =>
      demoApp.inject({ method: "POST", url: "/api/calls/demo", payload: { site: "turek", known: false }, headers: auth }),
    );
    assert.equal(seen.events[0].demo, true);
    assert.equal(seen.events[1].calls[0].state, "ringing");
    assert.match(seen.events[1].calls[0].caller ?? "", /^\+4850\d{7}$/);
  });
});

describe("live calls (server stop)", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  test("a stopping server ends the open streams instead of waiting for them", async () => {
    const db = await freshDb();
    const app = buildApp(db, { twoFactor: false, botKey: KEY });
    await createUser(db, { login: "r", name: "r", role: "reception", password: PASSWORD });
    const token = (await app.inject({ method: "POST", url: "/api/auth/login", payload: { login: "r", password: PASSWORD } })).json().token;
    await app.listen({ port: 0, host: "127.0.0.1" });
    const { port } = app.server.address() as AddressInfo;
    const ended = new Promise<void>((resolve) => {
      request({ port, path: "/api/calls/stream", headers: { authorization: `Bearer ${token}` } }, (res) => {
        res.resume();
        res.on("end", resolve);
      }).end();
    });
    await quiet(100);
    const started = Date.now();
    await app.close();
    await ended;
    assert.ok(Date.now() - started < 2000);
    await db.end();
  });
});
