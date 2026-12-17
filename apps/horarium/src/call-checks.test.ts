// A call with the bot that broke off after "I want to cancel my visit": SMS to the patient, or reception.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import { callChecksTick } from "./call-checks.js";
import type { Db } from "./db.js";
import { handleIncomingSms } from "./reminders.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

const PASSWORD = "correct-horse-battery";
const KEY = "bot-key-for-tests-0123456789";
const MIN = 60_000;

describe("call checks", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  let token: string;
  let dentist: number;
  const texts: { to: string; text: string }[] = [];
  const send = async (to: string, text: string) => (texts.push({ to, text }), { sent: true });
  let day: Date;

  const desk = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url, payload: payload as object, headers: { authorization: `Bearer ${token}` } });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  const check = async (payload: Record<string, unknown>) => {
    const res = await app.inject({ method: "POST", url: "/api/bot/call-check", payload, headers: { "x-bot-key": KEY } });
    return { status: res.statusCode, body: res.json() };
  };
  const patient = async (firstName: string, lastName: string, phone: string) =>
    (await desk("POST", "/api/patients", { firstName, lastName, phone })).body.id as number;
  const visit = async (patientId: number, hour: number, at = day) => {
    const start = new Date(at.getTime() + hour * 60 * MIN);
    const res = await desk("POST", "/api/appointments", { siteId: "poddebice", staffId: dentist, patientId, startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 30 * MIN).toISOString() });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.id as number;
  };
  const status = async (id: number) => (await db.query("SELECT status FROM appointments WHERE id = $1", [id])).rows[0].status;
  const requests = async (phone: string) =>
    (await db.query("SELECT category, urgent, preferred, name FROM bot_requests WHERE phone = $1 ORDER BY id", [phone])).rows;

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { twoFactor: false, botKey: KEY, sendSms: send });
    await createUser(db, { login: "admin", name: "Admin", role: "admin", password: PASSWORD });
    const adminToken = (await app.inject({ method: "POST", url: "/api/auth/login", payload: { login: "admin", password: PASSWORD } })).json().token;
    token = adminToken;
    const admin = (url: string, payload: unknown) =>
      app.inject({ method: "POST", url, payload: payload as object, headers: { authorization: `Bearer ${adminToken}` } }).then((r) => r.json());
    dentist = (await admin("/api/staff", { name: "lek. dent. Natalia Podgórska", title: "lekarz dentysta", sites: ["poddebice"] })).id;
    day = new Date(Date.now() + 5 * 86_400_000);
    day.setUTCHours(7, 0, 0, 0);
  });

  after(async () => {
    await app.close();
    await db.end();
  });

  test("one visit on the number: an SMS asks about it; NIE cancels it and tells reception", async () => {
    const id = await visit(await patient("Dariusz", "Testowy", "693 000 111"), 4);
    const res = await check({ site: "poddebice", phone: "+48693000111", ask: "cancel", callId: "conv_a" });
    assert.equal(res.status, 200);
    assert.equal(res.body.action, "sms");
    assert.equal(texts.at(-1)!.to, "+48693000111");
    assert.match(texts.at(-1)!.text, /przerwana.*Odpisz TAK, jeśli przyjdziesz, lub NIE, aby ją odwołać/s);
    assert.deepEqual(await requests("+48693000111"), []);
    // The webhook sent again: nothing twice.
    const again = await check({ site: "poddebice", phone: "693000111", ask: "cancel", callId: "conv_a" });
    assert.equal(again.status, 409);

    assert.equal(await handleIncomingSms(db, send, { from: "+48693000111", text: "Nie" }), "cancelled");
    assert.equal(await status(id), "cancelled");
    assert.match(texts.at(-1)!.text, /została odwołana/);
    const [note] = await requests("+48693000111");
    assert.equal(note.category, "other");
    assert.match(note.preferred, /Odwołał\(a\) wizytę SMS-em/);
    const history = await db.query("SELECT changes FROM audit_log WHERE entity = 'appointment' AND entity_id = $1 ORDER BY id DESC LIMIT 1", [String(id)]);
    assert.equal(history.rows[0].changes.why, "call_check");
  });

  test("TAK keeps and confirms the visit, and the reminder waiting for it is answered too", async () => {
    const id = await visit(await patient("Ewa", "Tak", "693 000 222"), 5);
    await db.query("INSERT INTO sms_reminders (appointment_id, starts_at, phone, status, sent_at) SELECT id, starts_at, '+48693000222', 'sent', now() FROM appointments WHERE id = $1", [id]);
    assert.equal((await check({ site: "poddebice", phone: "693000222", ask: "cancel" })).body.action, "sms");
    assert.equal(await handleIncomingSms(db, send, { from: "+48693000222", text: "tak" }), "confirmed");
    assert.equal(await status(id), "confirmed");
    assert.equal((await db.query("SELECT status FROM sms_reminders WHERE appointment_id = $1", [id])).rows[0].status, "confirmed");
    assert.equal((await db.query("SELECT status FROM call_checks WHERE appointment_id = $1", [id])).rows[0].status, "kept");
  });

  test("several visits, none, or a wish to move: reception gets an urgent callback request at once", async () => {
    const mum = await patient("Anna", "Rodzic", "693 000 333");
    const kid = await patient("Ola", "Rodzic", "693 000 333");
    await visit(mum, 1);
    await visit(kid, 2);
    const sent = texts.length;
    assert.equal((await check({ site: "poddebice", phone: "693000333", ask: "cancel" })).body.action, "request");
    assert.equal((await check({ site: "poddebice", phone: "693000444", ask: "cancel" })).body.action, "request");
    await visit(await patient("Jan", "Przekladany", "693 000 555"), 3);
    assert.equal((await check({ site: "poddebice", phone: "693000555", ask: "move" })).body.action, "request");
    assert.equal(texts.length, sent);
    const [several] = await requests("+48693000333");
    assert.equal(several.category, "callback");
    assert.equal(several.urgent, true);
    assert.match(several.preferred, /odwołać wizytę, nie odwołano/);
    assert.match((await requests("+48693000555"))[0].preferred, /przełożyć/);
    assert.equal((await check({ site: "nowhere", phone: "693000333", ask: "cancel" })).status, 404);
  });

  test("an unclear answer goes to reception and the visit stays", async () => {
    const id = await visit(await patient("Piotr", "Niejasny", "693 000 666"), 1, new Date(day.getTime() + 86_400_000));
    await check({ site: "poddebice", phone: "693000666", ask: "cancel" });
    assert.equal(await handleIncomingSms(db, send, { from: "+48693000666", text: "nie wiem jeszcze" }), "unclear");
    assert.equal(await status(id), "booked");
    assert.match((await requests("+48693000666"))[0].preferred, /Niejasna odpowiedź/);
  });

  test("no answer: reception hears of it after the deadline and the visit stays", async () => {
    const id = await visit(await patient("Marta", "Cicha", "693 000 777"), 2, new Date(day.getTime() + 2 * 86_400_000));
    await check({ site: "poddebice", phone: "693000777", ask: "cancel" });
    const sentAt = (await db.query("SELECT sent_at FROM call_checks WHERE appointment_id = $1", [id])).rows[0].sent_at as Date;
    assert.deepEqual(await callChecksTick(db, new Date(sentAt.getTime() + 60 * MIN)), { noReply: 0, closed: 0 });
    assert.equal((await callChecksTick(db, new Date(sentAt.getTime() + 121 * MIN))).noReply, 1);
    assert.equal((await callChecksTick(db, new Date(sentAt.getTime() + 122 * MIN))).noReply, 0);
    assert.equal(await status(id), "booked");
    const [req] = await requests("+48693000777");
    assert.equal(req.urgent, true);
    assert.match(req.preferred, /Brak odpowiedzi na SMS/);
    assert.match(req.name, /Marta Cicha/);
  });

  test("a visit soon after the call: reception hears of it 15 minutes after the SMS, not 2 hours", async () => {
    const soon = new Date(Date.now() + 2 * 60 * MIN);
    const id = await visit(await patient("Dariusz", "Dzisiejszy", "693 000 888"), 0, soon);
    await check({ site: "poddebice", phone: "693000888", ask: "cancel" });
    const sentAt = (await db.query("SELECT sent_at FROM call_checks WHERE appointment_id = $1", [id])).rows[0].sent_at as Date;
    assert.equal((await callChecksTick(db, new Date(sentAt.getTime() + 10 * MIN))).noReply, 0);
    assert.equal((await callChecksTick(db, new Date(sentAt.getTime() + 16 * MIN))).noReply, 1);
  });

  test("a visit cancelled at the desk meanwhile closes its question without a request", async () => {
    const id = await visit(await patient("Kasia", "Recepcja", "693 000 999"), 3, new Date(day.getTime() + 3 * 86_400_000));
    await check({ site: "poddebice", phone: "693000999", ask: "cancel" });
    await db.query("UPDATE appointments SET status = 'cancelled' WHERE id = $1", [id]);
    assert.equal((await callChecksTick(db)).closed, 1);
    assert.equal((await callChecksTick(db, new Date(Date.now() + 3 * 3_600_000))).noReply, 0);
    assert.deepEqual(await requests("+48693000999"), []);
    // An answer after that is no longer about it.
    assert.equal(await handleIncomingSms(db, send, { from: "+48693000999", text: "nie" }), "unmatched");
  });
});
