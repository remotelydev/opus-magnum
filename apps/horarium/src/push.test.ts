// Notifications on staff phones: switching on, the doctor's notice of a visit the bot proposed, and what it may say.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import { firstBookableDate } from "./bot.js";
import type { Db } from "./db.js";
import { deviceName, proposalMessage, pushEndpointAllowed, type PushMessage, type PushTarget } from "./push.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";
import { until } from "./test-wait.js";

const PASSWORD = "correct-horse-battery";
const KEY = "bot-key-for-tests-0123456789";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
// A real-looking key pair from a browser (the server never decrypts them; the push service's fake does not either).
const KEYS = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };

describe("push (pure)", () => {
  test("only real push services are accepted as an endpoint", () => {
    assert.ok(pushEndpointAllowed("https://web.push.apple.com/QGuQyavXutnMH"));
    assert.ok(pushEndpointAllowed("https://fcm.googleapis.com/fcm/send/abc:def"));
    assert.ok(pushEndpointAllowed("https://updates.push.services.mozilla.com/wpush/v2/gAAAA"));
    assert.ok(pushEndpointAllowed("https://wns2-db5p.notify.windows.com/w/?token=x"));
    for (const bad of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://192.168.1.10/fcm/send",
      "https://fcm.googleapis.com.evil.example/x",
      "https://fcm.googleapis.com:8443/x",
      "https://user@fcm.googleapis.com/x",
      "https://apple.com.push.evil.example/x",
      "not a url",
    ]) {
      assert.ok(!pushEndpointAllowed(bad), bad);
    }
  });

  test("a proposal says when and where, and opens that visit", () => {
    const m = proposalMessage({ id: 42, start: Date.parse("2027-01-12T13:30:00Z"), siteId: "turek", siteName: "Turek" });
    assert.equal(m.body, "wtorek 12.01 14:30 · Turek. Zaproponował ją bot.");
    assert.equal(m.url, "/terminarz?data=2027-01-12&placowka=turek&wizyta=42");
    assert.equal(m.tag, "visit-42");
  });

  test("the device is named for the person's own list", () => {
    assert.equal(deviceName(IPHONE), "iPhone");
    assert.equal(deviceName("Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/131"), "Android");
    assert.equal(deviceName(undefined), "Przeglądarka");
  });
});

describe("push to staff phones", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  const sent: { endpoint: string; message: PushMessage; subject: string; publicKey: string }[] = [];
  /** Endpoints the fake push service answers 410 Gone for: the browser dropped them. */
  const gone = new Set<string>();
  let doctorToken: string;
  let deskToken: string;
  let dentist: number;
  let workStart: Date;

  const as = async (token: string, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.inject({ method: method as "GET", url, payload: payload as object, headers: { authorization: `Bearer ${token}`, ...headers } });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  const login = async (name: string) =>
    (await app.inject({ method: "POST", url: "/api/auth/login", payload: { login: name, password: PASSWORD } })).json().token as string;
  const propose = async (hour: number) =>
    (
      await app.inject({
        method: "POST",
        url: "/api/bot/requests",
        headers: { "x-bot-key": KEY },
        payload: {
          site: "turek", category: "book", name: "Karol Nowak", phone: "601 234 987", preferred: "rano",
          start: new Date(workStart.getTime() + hour * 3_600_000).toISOString(), staffId: dentist,
        },
      })
    ).json();

  before(async () => {
    db = await freshDb();
    app = buildApp(db, {
      twoFactor: false,
      botKey: KEY,
      push: {
        subject: "mailto:test@example.invalid",
        send: async (target: PushTarget, payload, vapid) => {
          if (gone.has(target.endpoint)) throw Object.assign(new Error("Gone"), { statusCode: 410 });
          sent.push({ endpoint: target.endpoint, message: JSON.parse(payload), subject: vapid.subject, publicKey: vapid.publicKey });
          return { statusCode: 201 };
        },
      },
    });
    await createUser(db, { login: "admin", name: "Admin", role: "admin", password: PASSWORD });
    await createUser(db, { login: "recepcja", name: "Recepcja", role: "reception", password: PASSWORD });
    await createUser(db, { login: "lekarz", name: "Anna Lis", role: "doctor", password: PASSWORD });
    const adminToken = await login("admin");
    dentist = (await as(adminToken, "POST", "/api/staff", { name: "lek. dent. Anna Lis", title: "lekarz dentysta", sites: ["turek"], botOffers: true })).body.id;
    await db.query("UPDATE users SET staff_id = $1 WHERE login = 'lekarz'", [dentist]);
    doctorToken = await login("lekarz");
    deskToken = await login("recepcja");
    workStart = new Date(`${firstBookableDate(Date.now())}T07:00:00Z`);
    await db.query("INSERT INTO schedules (staff_id, site_id, starts_at, ends_at) VALUES ($1, 'turek', $2, $3)", [
      dentist, workStart, new Date(workStart.getTime() + 8 * 3_600_000),
    ]);
  });

  after(async () => {
    await app.close();
    await db.end();
  });

  test("the server's key is made once and kept", async () => {
    const first = await as(doctorToken, "GET", "/api/push");
    assert.equal(first.status, 200);
    assert.match(first.body.publicKey, /^[A-Za-z0-9_-]{80,}$/);
    assert.equal(first.body.inCalendar, true);
    assert.deepEqual(first.body.devices, []);
    const again = buildApp(db, { twoFactor: false });
    try {
      const otherToken = (await again.inject({ method: "POST", url: "/api/auth/login", payload: { login: "recepcja", password: PASSWORD } })).json().token;
      const res = await again.inject({ method: "GET", url: "/api/push", headers: { authorization: `Bearer ${otherToken}` } });
      assert.equal(res.json().publicKey, first.body.publicKey);
      assert.equal(res.json().inCalendar, false);
    } finally {
      await again.close();
    }
    assert.equal((await app.inject({ method: "GET", url: "/api/push" })).statusCode, 401);
  });

  test("a phone switches on; an address outside the push services is refused", async () => {
    const bad = await as(doctorToken, "POST", "/api/push/subscriptions", { endpoint: "https://10.0.0.5/steal", keys: KEYS });
    assert.equal(bad.status, 400);
    const ok = await as(doctorToken, "POST", "/api/push/subscriptions", { endpoint: "https://web.push.apple.com/doctor-iphone", keys: KEYS }, { "user-agent": IPHONE });
    assert.equal(ok.status, 200);
    const mine = await as(doctorToken, "GET", "/api/push");
    assert.deepEqual(mine.body.devices.map((d: { device: string }) => d.device), ["iPhone"]);
    // Reception switches on too, on its own computer: it must not get the doctor's notices.
    await as(deskToken, "POST", "/api/push/subscriptions", { endpoint: "https://fcm.googleapis.com/fcm/send/desk", keys: KEYS });
  });

  test("the doctor's phone hears of a visit the bot proposed, without the patient's name", async () => {
    sent.length = 0;
    const made = await propose(1);
    assert.equal(made.tentative, true);
    await until(() => sent.length > 0);
    assert.equal(sent.length, 1);
    const [n] = sent;
    assert.equal(n.endpoint, "https://web.push.apple.com/doctor-iphone");
    assert.equal(n.subject, "mailto:test@example.invalid");
    assert.equal(n.message.title, "Nowa wizyta do potwierdzenia");
    const visit = (await db.query("SELECT id FROM appointments WHERE status = 'tentative' ORDER BY id DESC LIMIT 1")).rows[0];
    assert.match(n.message.url, new RegExp(`^/terminarz\\?data=\\d{4}-\\d{2}-\\d{2}&placowka=turek&wizyta=${visit.id}$`));
    // A lock screen and Apple's or Google's servers see this: nothing about the patient.
    const text = JSON.stringify(n.message);
    for (const secret of ["Karol", "Nowak", "601", "234", "987", "rano"]) assert.ok(!text.includes(secret), secret);
    assert.ok((await db.query("SELECT last_sent_at FROM push_subscriptions WHERE endpoint = $1", [n.endpoint])).rows[0].last_sent_at);
  });

  test("a request without a visit, and a slot already taken, notify nobody", async () => {
    sent.length = 0;
    await app.inject({
      method: "POST", url: "/api/bot/requests", headers: { "x-bot-key": KEY },
      payload: { site: "turek", category: "callback", name: "Ewa Mak", phone: "602000111" },
    });
    const taken = await propose(1);
    assert.equal(taken.slotTaken, true);
    // Nothing to wait for: the only work would have been started by the requests above.
    await app.inject({ method: "GET", url: "/health" });
    assert.equal(sent.length, 0);
  });

  test("a dropped subscription is removed when the push service says so", async () => {
    gone.add("https://web.push.apple.com/doctor-iphone");
    const res = await as(doctorToken, "POST", "/api/push/test");
    assert.deepEqual(res.body, { sent: 0, failed: 0, removed: 1 });
    assert.deepEqual((await as(doctorToken, "GET", "/api/push")).body.devices, []);
    gone.clear();
  });

  test("a test goes to the person's own devices only; switching off stops them", async () => {
    await as(doctorToken, "POST", "/api/push/subscriptions", { endpoint: "https://fcm.googleapis.com/fcm/send/doctor-android", keys: KEYS });
    sent.length = 0;
    const res = await as(doctorToken, "POST", "/api/push/test");
    assert.deepEqual(res.body, { sent: 1, failed: 0, removed: 0 });
    assert.deepEqual(sent.map((s) => s.endpoint), ["https://fcm.googleapis.com/fcm/send/doctor-android"]);
    // Someone else cannot switch off the doctor's phone by knowing its address.
    assert.equal((await as(deskToken, "POST", "/api/push/unsubscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/doctor-android" })).body.removed, 0);
    assert.equal((await as(doctorToken, "POST", "/api/push/unsubscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/doctor-android" })).body.removed, 1);
    sent.length = 0;
    assert.deepEqual((await as(doctorToken, "POST", "/api/push/test")).body, { sent: 0, failed: 0, removed: 0 });
  });
});
