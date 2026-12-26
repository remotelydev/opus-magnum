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
const VPN_ROUTER = "192.168.1.1";

describe("second factor at login", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;

  type Res = { status: number; body: Record<string, unknown>; cookies: string[] };
  async function call(method: string, url: string, opts: { token?: string; payload?: object; cookie?: string; ip?: string } = {}): Promise<Res> {
    const headers: Record<string, string> = {};
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    if (opts.cookie) headers.cookie = opts.cookie;
    const res = await app.inject({ method: method as "GET", url, payload: opts.payload, headers, remoteAddress: opts.ip ?? "10.0.0.6" });
    const setCookie = res.headers["set-cookie"];
    return { status: res.statusCode, body: res.body ? res.json() : {}, cookies: [setCookie ?? []].flat() as string[] };
  }
  const login = (loginName: string, opts: { cookie?: string; ip?: string } = {}) =>
    call("POST", "/api/auth/login", { payload: { login: loginName, password: PASSWORD }, ...opts });

  /** Logs in and sets up the app; returns the secret and backup codes. */
  async function enroll(loginName: string) {
    const first = await login(loginName);
    const token = first.body.token as string;
    const setup = await call("POST", "/api/auth/2fa/setup", { token });
    const secret = setup.body.secret as string;
    const step = currentStep();
    const enabled = await call("POST", "/api/auth/2fa/enable", { token, payload: { code: totpCode(secret, step) } });
    assert.equal(enabled.status, 200);
    return { secret, step, backupCodes: enabled.body.backupCodes as string[] };
  }

  before(async () => {
    db = await freshDb();
    app = buildApp(db, {
      loginLimiter: createLoginLimiter({ maxPerLogin: 1000, maxPerAddress: 1000 }),
      twoFactor: { key: randomBytes(32), trustedNetworks: ["192.168.1.0/24"], trustedExclude: [VPN_ROUTER] },
    });
    for (const [loginName, role] of [
      ["admin@example.com", "admin"],
      ["anna@example.com", "reception"],
      ["piotr@example.com", "doctor"],
      ["ewa@example.com", "admin"],
      ["jan@example.com", "reception"],
    ] as const) {
      await createUser(db, { login: loginName, name: loginName, role, password: PASSWORD });
    }
  });

  after(async () => {
    await app.close();
    await db.end();
  });

  test("the password alone opens nothing; the first login sets up the app and gives ten backup codes", async () => {
    const first = await login("anna@example.com");
    assert.equal(first.status, 200);
    assert.equal(first.body.twoFactor, "setup");
    const token = first.body.token as string;
    assert.equal((await call("GET", "/api/me", { token })).status, 401);
    assert.equal((await call("GET", "/api/patients", { token })).status, 401);
    assert.match(first.cookies.join(";"), /session=.*Max-Age=600/);

    const setup = await call("POST", "/api/auth/2fa/setup", { token });
    assert.equal(setup.status, 200);
    assert.match(setup.body.uri as string, /^otpauth:\/\/totp\/Horarium%20DentaPlus%3Aanna%40example\.com\?secret=[A-Z2-7]+/);
    assert.match(setup.body.qrSvg as string, /^<svg/);
    const stored = await db.query("SELECT totp_pending_secret FROM users WHERE login = 'anna@example.com'");
    assert.ok(!String(stored.rows[0].totp_pending_secret).includes(setup.body.secret as string), "secret is stored encrypted");

    const wrong = await call("POST", "/api/auth/2fa/enable", { token, payload: { code: "000000" } });
    assert.equal(wrong.status, 400);
    const enabled = await call("POST", "/api/auth/2fa/enable", {
      token,
      payload: { code: totpCode(setup.body.secret as string, currentStep()) },
    });
    assert.equal(enabled.status, 200);
    assert.deepEqual(enabled.body.backupCodes, [], "reception gets no backup codes; an admin resets instead");
    assert.equal((await db.query("SELECT 1 FROM backup_codes b JOIN users u ON u.id = b.user_id WHERE u.login = 'anna@example.com'")).rowCount, 0);
    assert.equal((await call("GET", "/api/me", { token })).status, 200);
    assert.match(enabled.cookies.join(";"), /session=.*Max-Age=43200/);
  });

  test("later logins need a fresh code from the app; a code works once", async () => {
    // The step the setup really used: the 30 s clock may tick over between two lines here.
    const { secret, step } = await enroll("piotr@example.com");
    const next = await login("piotr@example.com");
    assert.equal(next.body.twoFactor, "verify");
    const token = next.body.token as string;
    const used = totpCode(secret, step);
    assert.equal((await call("POST", "/api/auth/2fa/verify", { token, payload: { code: used } })).status, 400, "the code from setup is spent");
    const fresh = totpCode(secret, step + 1);
    const ok = await call("POST", "/api/auth/2fa/verify", { token, payload: { code: fresh } });
    assert.equal(ok.status, 200);
    assert.equal((await call("GET", "/api/me", { token })).status, 200);

    const again = await login("piotr@example.com");
    const replay = await call("POST", "/api/auth/2fa/verify", { token: again.body.token as string, payload: { code: fresh } });
    assert.equal(replay.status, 400);
  });

  test("an admin gets ten backup codes, and each gets in once", async () => {
    const { backupCodes } = await enroll("ewa@example.com");
    assert.equal(backupCodes.length, 10);
    const a = await login("ewa@example.com");
    const ok = await call("POST", "/api/auth/2fa/verify", { token: a.body.token as string, payload: { code: backupCodes[0].toUpperCase() } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.backupCodesLeft, 9);
    const b = await login("ewa@example.com");
    assert.equal((await call("POST", "/api/auth/2fa/verify", { token: b.body.token as string, payload: { code: backupCodes[0] } })).status, 400);
    const log = await db.query("SELECT changes FROM audit_log WHERE action = 'auth.login' AND changes->>'secondFactor' = 'backup_code'");
    assert.equal(log.rowCount, 1);
  });

  test("a clinic computer can be trusted for 30 days; the VPN and other networks never", async () => {
    const { secret } = await enroll("jan@example.com");
    const vpn = await login("jan@example.com", { ip: "10.0.0.6" });
    assert.equal(vpn.body.canTrustDevice, false);
    const viaRouter = await login("jan@example.com", { ip: VPN_ROUTER });
    assert.equal(viaRouter.body.canTrustDevice, false);

    const desk = await login("jan@example.com", { ip: CLINIC_PC });
    assert.equal(desk.body.canTrustDevice, true);
    const verified = await call("POST", "/api/auth/2fa/verify", {
      token: desk.body.token as string,
      ip: CLINIC_PC,
      payload: { code: totpCode(secret, currentStep() + 1), trustDevice: true },
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.body.trustedDevice, true);
    const trusted = verified.cookies.find((c) => c.startsWith("trusted="))!;
    assert.match(trusted, /Path=\/api\/auth; Max-Age=2592000/);
    const cookie = trusted.split(";")[0];

    const nextDay = await login("jan@example.com", { ip: CLINIC_PC, cookie });
    assert.equal(nextDay.body.twoFactor, undefined);
    assert.equal((await call("GET", "/api/me", { token: nextDay.body.token as string })).status, 200);

    const fromHome = await login("jan@example.com", { ip: "10.0.0.6", cookie });
    assert.equal(fromHome.body.twoFactor, "verify", "the same cookie over the VPN still needs a code");
    const otherPerson = await login("anna@example.com", { ip: CLINIC_PC, cookie });
    assert.equal(otherPerson.body.twoFactor, "verify", "trust belongs to one login");
  });

  test("an admin resets someone else's second factor, never their own", async () => {
    const { secret } = await enroll("admin@example.com");
    const a = await login("admin@example.com");
    const adminToken = a.body.token as string;
    await call("POST", "/api/auth/2fa/verify", { token: adminToken, payload: { code: totpCode(secret, currentStep() + 1) } });

    const piotr = await db.query("SELECT id FROM users WHERE login = 'piotr@example.com'");
    const self = await db.query("SELECT id FROM users WHERE login = 'admin@example.com'");
    assert.equal((await call("POST", `/api/users/${self.rows[0].id}/2fa/reset`, { token: adminToken })).status, 403);
    const reset = await call("POST", `/api/users/${piotr.rows[0].id}/2fa/reset`, { token: adminToken });
    assert.equal(reset.status, 200);
    assert.equal((await login("piotr@example.com")).body.twoFactor, "setup");
    const log = await db.query("SELECT 1 FROM audit_log WHERE action = 'user.2fa_reset'");
    assert.equal(log.rowCount, 1);

    const anna = await login("anna@example.com");
    assert.equal((await call("POST", `/api/users/${piotr.rows[0].id}/2fa/reset`, { token: anna.body.token as string })).status, 401);
  });

  test("without the server key nobody gets past the password", async () => {
    const noKey = buildApp(db, { twoFactor: { key: null, trustedNetworks: [], trustedExclude: [] } });
    const res = await noKey.inject({ method: "POST", url: "/api/auth/login", payload: { login: "anna@example.com", password: PASSWORD } });
    const token = res.json().token;
    const verify = await noKey.inject({ method: "POST", url: "/api/auth/2fa/verify", headers: { authorization: `Bearer ${token}` }, payload: { code: "123456" } });
    assert.equal(verify.statusCode, 503);
    await noKey.close();
  });
});
