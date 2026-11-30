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

const TEMPORARY = "temporary-password-1";
const OWN = "my-own-password-22";

describe("a login made on the server sets its own password first", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;

  async function call(method: string, url: string, opts: { token?: string; payload?: object } = {}) {
    const res = await app.inject({
      method: method as "GET",
      url,
      payload: opts.payload,
      headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {},
      remoteAddress: "10.0.0.6",
    });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  }

  /** Password, then the authenticator app set up: a full session. */
  async function firstLogin(login: string, password: string) {
    const res = await call("POST", "/api/auth/login", { payload: { login, password } });
    const token = res.body.token as string;
    const setup = await call("POST", "/api/auth/2fa/setup", { token });
    const enabled = await call("POST", "/api/auth/2fa/enable", { token, payload: { code: totpCode(setup.body.secret, currentStep()) } });
    assert.equal(enabled.status, 200);
    return { token, user: enabled.body.user };
  }

  before(async () => {
    db = await freshDb();
    app = buildApp(db, {
      loginLimiter: createLoginLimiter({ maxPerLogin: 1000, maxPerAddress: 1000 }),
      twoFactor: { key: randomBytes(32), trustedNetworks: [], trustedExclude: [] },
    });
  });

  after(async () => {
    await app.close();
    await db.end();
  });

  test("nothing but the password change works until it is done", async () => {
    await createUser(db, { login: "pawel@example.com", name: "Paweł", role: "admin", password: TEMPORARY, mustChangePassword: true });
    const { token, user } = await firstLogin("pawel@example.com", TEMPORARY);
    assert.equal(user.mustChangePassword, true);
    assert.equal((await call("GET", "/api/me", { token })).body.mustChangePassword, true);

    const blocked = await call("GET", "/api/users", { token });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, "password_change_required");
    assert.equal((await call("GET", "/api/sites", { token })).status, 403);

    const wrong = await call("POST", "/api/auth/password", { token, payload: { currentPassword: "nope-nope-nope", newPassword: OWN } });
    assert.equal(wrong.status, 400);
    const short = await call("POST", "/api/auth/password", { token, payload: { currentPassword: TEMPORARY, newPassword: "short" } });
    assert.equal(short.status, 400);
    const same = await call("POST", "/api/auth/password", { token, payload: { currentPassword: TEMPORARY, newPassword: TEMPORARY } });
    assert.equal(same.status, 400);

    const changed = await call("POST", "/api/auth/password", { token, payload: { currentPassword: TEMPORARY, newPassword: OWN } });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.user.mustChangePassword, false);
    assert.equal((await call("GET", "/api/users", { token })).status, 200, "the same session goes on");

    assert.equal((await call("POST", "/api/auth/login", { payload: { login: "pawel@example.com", password: TEMPORARY } })).status, 401);
    const again = await call("POST", "/api/auth/login", { payload: { login: "pawel@example.com", password: OWN } });
    assert.equal(again.status, 200);
    assert.equal(again.body.user.mustChangePassword, false);

    const { rows } = await db.query("SELECT action FROM audit_log WHERE action LIKE 'user.password%' ORDER BY id");
    assert.deepEqual(rows.map((r) => r.action), ["user.password_change_failed", "user.password_changed"]);
  });

  test("changing the password ends the person's other sessions", async () => {
    await createUser(db, { login: "anna@example.com", name: "Anna", role: "reception", password: TEMPORARY });
    const first = await firstLogin("anna@example.com", TEMPORARY);
    assert.equal(first.user.mustChangePassword, false, "a login made without the flag works straight away");
    assert.equal((await call("GET", "/api/sites", { token: first.token })).status, 200);

    // A second browser, halfway through logging in.
    const login = await call("POST", "/api/auth/login", { payload: { login: "anna@example.com", password: TEMPORARY } });
    const secondToken = login.body.token as string;
    assert.equal(login.body.twoFactor, "verify");

    const changed = await call("POST", "/api/auth/password", { token: first.token, payload: { currentPassword: TEMPORARY, newPassword: OWN } });
    assert.equal(changed.status, 200);
    assert.equal((await call("GET", "/api/me", { token: first.token })).status, 200);
    const stale = await call("POST", "/api/auth/2fa/verify", { token: secondToken, payload: { code: "123456" } });
    assert.equal(stale.status, 401, "the other, half-open login is gone");
  });
});
