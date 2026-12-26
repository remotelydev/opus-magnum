import assert from "node:assert/strict";
import { get } from "node:http";
import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

describe("request log: one line per request", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  let port: number;
  let token: string;
  const lines: string[] = [];
  const logStream = new Writable({
    write(chunk, _enc, done) {
      lines.push(String(chunk));
      done();
    },
  });
  const about = (url: string) => lines.map((l) => JSON.parse(l)).filter((l) => l.req?.url === url);
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i++) await sleep(10);
  };

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { logger: true, logStream, twoFactor: false, liveCalendar: false });
    // Never answers, like a handler stuck on something slow.
    app.get("/test/stuck", { config: { access: "public" } }, () => new Promise(() => {}));
    await createUser(db, { login: "recepcja", name: "Recepcja", role: "reception", password: "correct-horse-battery" });
    const session = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { login: "recepcja", password: "correct-horse-battery" },
    });
    token = session.json().token;
    await app.listen({ port: 0, host: "127.0.0.1" });
    port = (app.server.address() as AddressInfo).port;
  });

  after(async () => {
    app.server.closeAllConnections();
    await app.close();
    await db.end();
  });

  test("a successful and an unknown address get one line each, without the query string", async () => {
    await app.inject({ method: "GET", url: "/health?q=600100200" });
    await app.inject({ method: "GET", url: "/nothing?q=600100200" });
    await sleep(20);

    for (const [url, status] of [["/health", 200], ["/nothing", 404]] as const) {
      const [line, ...rest] = about(url);
      assert.equal(rest.length, 0);
      assert.equal(line.req.method, "GET");
      assert.equal(line.req.remoteAddress, "127.0.0.1");
      assert.equal(line.res.statusCode, status);
      assert.equal(typeof line.responseTime, "number");
    }
    assert.doesNotMatch(lines.join(""), /600100200|incoming request/);
  });

  test("a request the client gives up on still leaves a line, with no status", async () => {
    let arrived = false;
    app.server.once("request", () => (arrived = true));
    const req = get({ port, host: "127.0.0.1", path: "/test/stuck" });
    req.on("error", () => {});
    await until(() => arrived);
    req.destroy();
    await until(() => about("/test/stuck").length > 0);

    const [line, ...rest] = about("/test/stuck");
    assert.equal(rest.length, 0);
    assert.equal(line.msg, "request closed early");
    assert.equal(line.req.remoteAddress, "127.0.0.1");
    assert.equal(line.res, undefined);
  });

  test("an event stream the browser closes is logged when it ends", async () => {
    const headers = { authorization: `Bearer ${token}` };
    const req = get({ port, host: "127.0.0.1", path: "/api/calls/stream", headers });
    req.on("error", () => {});
    await new Promise<void>((resolve) => req.on("response", (res) => res.once("data", () => resolve())));
    req.destroy();
    await until(() => about("/api/calls/stream").length > 0);

    const [line, ...rest] = about("/api/calls/stream");
    assert.equal(rest.length, 0);
    assert.equal(line.res.statusCode, 200);
  });
});
