import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { createLoginLimiter } from "./login-limit.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";
import { currentStep, totpCode } from "./totp.js";

const PASSWORD = "correct-horse-battery";
const CLINIC_PC = "192.168.1.50";

describe("accounts asked for on a clinic computer", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  let adminToken = "";

  async function call(method: string, url: string, opts: { token?: string; payload?: object; ip?: string } = {}) {
    const res = await app.inject({
      method: method as "GET",
      url,
      payload: opts.payload,
      headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {},
      remoteAddress: opts.ip ?? "10.0.0.6",
    });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  }
  const ask = (login: string, ip = CLINIC_PC, role = "reception") =>
    call("POST", "/api/auth/register", { ip, payload: { name: "Anna Recepcja", login, password: PASSWORD, role } });

  before(async () => {
    db = await freshDb();
    app = buildApp(db, {
      loginLimiter: createLoginLimiter({ maxPerLogin: 1000, maxPerAddress: 1000 }),
      twoFactor: { key: randomBytes(32), trustedNetworks: ["192.168.1.0/24"], trustedExclude: ["192.168.1.1"] },
    });
    await createUser(db, { login: "admin@example.com", name: "Admin", role: "admin", password: PASSWORD });
    const login = await call("POST", "/api/auth/login", { payload: { login: "admin@example.com", password: PASSWORD } });
    const token = login.body.token;
    const setup = await call("POST", "/api/auth/2fa/setup", { token });
    await call("POST", "/api/auth/2fa/enable", { token, payload: { code: totpCode(setup.body.secret, currentStep()) } });
    adminToken = token;
  });

  after(async () => {
    await app.close();
    await db.end();
  });

  test("only clinic computers may ask, never the VPN or the router", async () => {
    assert.deepEqual((await call("GET", "/api/auth/register", { ip: CLINIC_PC })).body, { allowed: true });
    assert.deepEqual((await call("GET", "/api/auth/register", { ip: "10.0.0.6" })).body, { allowed: false });
    assert.equal((await ask("vpn@example.com", "10.0.0.6")).status, 403);
    assert.equal((await ask("router@example.com", "192.168.1.1")).status, 403);
    assert.equal((await ask("boss@example.com", CLINIC_PC, "admin")).status, 400, "nobody asks to be an admin");
  });

  test("an asked-for account stays off until an admin approves it, then sets up its second factor", async () => {
    assert.equal((await ask("Anna@Example.com")).status, 200);
    assert.equal((await ask("anna@example.com")).status, 409);
    const early = await call("POST", "/api/auth/login", { payload: { login: "anna@example.com", password: PASSWORD } });
    assert.equal(early.status, 403);
    assert.match(early.body.error, /czeka na zatwierdzenie/);

    const list = await call("GET", "/api/users", { token: adminToken });
    const anna = list.body.find((u: { login: string }) => u.login === "anna@example.com");
    assert.equal(anna.pending, true);
    assert.equal(list.body[0].login, "anna@example.com", "requests come first");

    assert.equal((await call("PATCH", `/api/users/${anna.id}`, { token: adminToken, payload: { role: "admin", active: true } })).status, 403);
    assert.equal((await call("PATCH", `/api/users/${anna.id}`, { token: adminToken, payload: { active: true } })).status, 200);
    const now = await call("POST", "/api/auth/login", { payload: { login: "anna@example.com", password: PASSWORD } });
    assert.equal(now.status, 200);
    assert.equal(now.body.twoFactor, "setup");
    const log = await db.query("SELECT user_id FROM audit_log WHERE action = 'user.approved'");
    assert.equal(log.rowCount, 1);
  });

  test("blocking ends the person's sessions; a request can be rejected, an approved account cannot be deleted", async () => {
    await ask("piotr@example.com", CLINIC_PC, "doctor");
    const list = (await call("GET", "/api/users", { token: adminToken })).body;
    const piotr = list.find((u: { login: string }) => u.login === "piotr@example.com");
    const anna = list.find((u: { login: string }) => u.login === "anna@example.com");
    assert.equal((await call("DELETE", `/api/users/${piotr.id}`, { token: adminToken })).status, 200);
    assert.equal((await call("DELETE", `/api/users/${anna.id}`, { token: adminToken })).status, 409);

    const pending = await call("POST", "/api/auth/login", { payload: { login: "anna@example.com", password: PASSWORD } });
    assert.equal((await call("PATCH", `/api/users/${anna.id}`, { token: adminToken, payload: { active: false } })).status, 200);
    const sessions = await db.query("SELECT 1 FROM sessions WHERE user_id = $1", [anna.id]);
    assert.equal(sessions.rowCount, 0);
    assert.equal((await call("POST", "/api/auth/2fa/setup", { token: pending.body.token })).status, 401);
    const me = (await call("GET", "/api/users", { token: adminToken })).body.find((u: { login: string }) => u.login === "admin@example.com");
    assert.equal((await call("PATCH", `/api/users/${me.id}`, { token: adminToken, payload: { active: false } })).status, 403);
  });

  test("only admins see and change accounts", async () => {
    assert.equal((await call("GET", "/api/users")).status, 401);
  });
});

describe("accounts asked for from outside the clinic (OPEN_SIGNUP)", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  const PHONE = "203.0.113.7";

  const ask = (login: string, ip = PHONE) =>
    app.inject({ method: "POST", url: "/api/auth/register", remoteAddress: ip, payload: { name: "Lekarz Zdalny", login, password: PASSWORD, role: "doctor" } });

  before(async () => {
    db = await freshDb();
    app = buildApp(db, {
      loginLimiter: createLoginLimiter({ maxPerLogin: 1000, maxPerAddress: 1000 }),
      twoFactor: { key: randomBytes(32), trustedNetworks: ["192.168.1.0/24"], trustedExclude: ["192.168.1.1"], openSignup: true },
    });
  });

  after(async () => {
    await app.close();
    await db.end();
  });

  test("anyone may ask; the account stays off until approved", async () => {
    const allowed = await app.inject({ method: "GET", url: "/api/auth/register", remoteAddress: PHONE });
    assert.deepEqual(allowed.json(), { allowed: true });
    assert.equal((await ask("doc@example.com")).statusCode, 200);
    const early = await app.inject({ method: "POST", url: "/api/auth/login", remoteAddress: PHONE, payload: { login: "doc@example.com", password: PASSWORD } });
    assert.equal(early.statusCode, 403);
  });

  test("a full waiting list stops requests from outside, not from the clinic", async () => {
    for (let i = 0; i < 19; i++) assert.equal((await ask(`flood${i}@example.com`, `198.51.100.${i + 1}`)).statusCode, 200);
    assert.equal((await ask("one-more@example.com", "198.51.100.200")).statusCode, 429);
    assert.equal((await ask("desk@example.com", CLINIC_PC)).statusCode, 200);
  });
});
