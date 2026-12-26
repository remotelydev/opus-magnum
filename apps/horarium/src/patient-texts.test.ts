import assert from "node:assert/strict";
import net from "node:net";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { INTERRUPTED, recordInterruptedTexts } from "./patient-texts.js";
import { createServer } from "./server.js";
import { createTg200Sender } from "./sms.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

const PASSWORD = "correct-horse-battery";
const KEY = "test-bot-key-0123456789";

/** A gateway that confirms (or refuses) a text only when told to: `confirm()` ends the one it is working on. */
async function slowGateway() {
  const texts: string[] = [];
  let working: ((status: "1" | "0") => void) | null = null;
  let instant = false;
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    socket.on("data", (chunk: string) => {
      if (chunk.startsWith("Action: Login")) socket.write("Response: Success\r\n\r\n");
      const command = chunk.match(/gsm send sms \d+ \S+ "(.*)" (\d+)/);
      if (!command) return;
      texts.push(command[1]);
      const report = (status: "1" | "0") => socket.write(`Event: UpdateSMSSend\r\nID: ${command[2]}\r\nStatus: ${status}\r\n\r\n`);
      if (instant) report("1");
      else working = report;
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as net.AddressInfo;
  return {
    texts,
    send: createTg200Sender({ host: "127.0.0.1", port, username: "api", secret: "pw", span: 2, siteSpans: {}, onlyTo: null, requireAllowlist: false, timeoutMs: 20_000 }),
    set instant(value: boolean) {
      instant = value;
    },
    async confirm(status: "1" | "0" = "1") {
      await until(() => working !== null);
      const report = working!;
      working = null;
      report(status);
    },
    close: () => server.close(),
  };
}

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 500; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("waited 5 s for nothing");
}

describe("texts sent in the background", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  let gateway: Awaited<ReturnType<typeof slowGateway>>;
  let token: string;
  let visit: number;
  let patient: number;
  const day = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
  const at = (hour: number) => `${day}T${String(hour).padStart(2, "0")}:00:00.000Z`;

  async function call(method: string, url: string, payload?: unknown, headers: Record<string, string> = { authorization: `Bearer ${token}` }) {
    const from = performance.now();
    const res = await app.inject({ method: method as "GET", url, payload: payload as object, headers });
    return { status: res.statusCode, body: res.body ? res.json() : null, ms: performance.now() - from };
  }
  const move = (hour: number, notifyPatient = true) => call("PATCH", `/api/appointments/${visit}`, { startsAt: at(hour), ...(notifyPatient ? { notifyPatient } : {}) });
  const outbox = async () => (await db.query("SELECT kind, sent, reason, needs_attention FROM sms_outbox ORDER BY id")).rows;
  const age = (seconds: number) => db.query("UPDATE sms_outbox SET created_at = created_at - make_interval(secs => $1)", [seconds]);
  const settled = () => until(async () => !(await db.query("SELECT 1 FROM sms_outbox WHERE sent IS NULL")).rowCount);
  const list = async () => (await call("GET", "/api/sms-reminders")).body.failedTexts;
  const badge = async () => (await call("GET", "/api/sms-reminders/count")).body.open;
  const history = async () => (await call("GET", `/api/appointments/${visit}/history`)).body.events.filter((e: { kind: string }) => e.kind === "notified").map((e: { note: string }) => e.note);

  before(async () => {
    db = await freshDb();
    await createUser(db, { login: "recepcja", name: "Recepcja", role: "reception", password: PASSWORD });
  });
  beforeEach(async () => {
    gateway = await slowGateway();
    app = buildApp(db, { twoFactor: false, botKey: KEY, sendSms: gateway.send });
    token = (await app.inject({ method: "POST", url: "/api/auth/login", payload: { login: "recepcja", password: PASSWORD } })).json().token;
    patient = (await db.query("INSERT INTO patients (first_name, last_name, phone) VALUES ('Anna', 'Testowa', '+48600100200') RETURNING id")).rows[0].id;
    const staff = (await db.query("INSERT INTO staff (name) VALUES ('Dr Nowak') RETURNING id")).rows[0].id;
    visit = (
      await db.query("INSERT INTO appointments (site_id, staff_id, patient_id, starts_at, ends_at, status) VALUES ('turek', $1, $2, $3, $4, 'booked') RETURNING id", [
        staff, patient, at(8), `${day}T08:30:00Z`,
      ])
    ).rows[0].id;
  });
  afterEach(async () => {
    await app.close();
    gateway.close();
    await db.query("DELETE FROM sms_outbox; DELETE FROM treatment_plans; DELETE FROM bot_requests; DELETE FROM appointments; DELETE FROM patients;");
  });
  after(() => db.end());

  test("a quick result is told at once, as before", async () => {
    gateway.instant = true;
    const moved = await move(9);
    assert.equal(moved.body.sms, "Wysłano SMS do pacjenta (+48600100200).");
    assert.deepEqual(await outbox(), [{ kind: "moved", sent: true, reason: null, needs_attention: false }]);
    assert.deepEqual(await history(), ["Wysłano pacjentowi SMS z nowym terminem"]);
  });

  test("a refusal within a second is told at once and is not on the list", async () => {
    const asked = move(9);
    await gateway.confirm("0");
    assert.match((await asked).body.sms, /^SMS nie został wysłany: bramka SMS zgłosiła błąd/);
    assert.equal(await badge(), 0);
  });

  test("a slow gateway does not hold the request; the result is recorded when it comes", async () => {
    const moved = await move(9);
    assert.ok(moved.ms < 2_000, `answered after ${moved.ms} ms`);
    assert.match(moved.body.sms, /^SMS do pacjenta \(\+48600100200\) jest wysyłany\./);
    assert.deepEqual((await outbox()).map((o) => o.sent), [null], "stored before the answer");
    assert.equal((await call("GET", `/api/sms-log?patient=${patient}`)).body[0].sent, null);
    assert.deepEqual(await history(), [], "nothing claimed yet");
    await gateway.confirm();
    await until(async () => (await history()).length === 1);
    assert.deepEqual(await outbox(), [{ kind: "moved", sent: true, reason: null, needs_attention: false }]);
    assert.deepEqual(await history(), ["Wysłano pacjentowi SMS z nowym terminem"]);
    assert.equal(await badge(), 0);
  });

  test("a text that fails later is on reception's list and in the menu number until ticked off", async () => {
    await move(9);
    await gateway.confirm("0");
    await until(async () => (await history()).length === 1);
    const [text] = await list();
    assert.deepEqual([text.kind, text.patientName, text.appointmentId, text.mayHaveGone], ["moved", "Anna Testowa", visit, false]);
    assert.match(text.reason, /status 0/);
    assert.equal(await badge(), 1);
    assert.match((await history())[0], /nie został wysłany/);
    assert.equal((await call("POST", `/api/sms-outbox/${text.id}/done`)).status, 200);
    assert.equal((await call("POST", `/api/sms-outbox/${text.id}/done`)).status, 404);
    assert.equal(await badge(), 0);
    assert.equal(gateway.texts.length, 1, "never sent again by itself");
  });

  test("the same click twice, a retry and a second receptionist make one text", async () => {
    const both = await Promise.all([move(9), move(9)]);
    assert.deepEqual(both.map((moved) => /^Taki sam SMS/.test(moved.body.sms)).sort(), [false, true]);
    assert.match((await move(9)).body.sms, /^Taki sam SMS .* jest już wysyłany, więc drugi nie wyjdzie/);
    await gateway.confirm();
    await settled();
    assert.match((await move(9)).body.sms, /^Taki sam SMS wysłano przed chwilą .* więc drugi nie wyszedł/);
    await age(60);
    assert.match((await move(9)).body.sms, /^Taki sam SMS wysłano przed chwilą/, "the same time of the same visit: nothing new to say");
    assert.equal(gateway.texts.length, 1);

    const own = () => call("POST", `/api/patients/${patient}/sms`, { text: "Prosimy o kontakt." });
    const twice = await Promise.all([own(), own()]);
    assert.deepEqual(twice.map((sent) => sent.status).sort(), [200, 409]);
    assert.match(twice.find((sent) => sent.status === 409)!.body.error, /jest już wysyłany, więc drugi nie wyjdzie/);
    await gateway.confirm();
    await settled();
    const again = await own();
    assert.deepEqual([again.status, /wysłano przed chwilą .* więc drugi nie wyszedł/.test(again.body.error)], [409, true]);
    assert.equal(gateway.texts.length, 2);
    // Another wording is another text, and so is the first one said again after it.
    gateway.instant = true;
    await call("POST", `/api/patients/${patient}/sms`, { text: "Prosimy nie dzwonić." });
    assert.equal((await own()).status, 200);
    assert.equal(gateway.texts.length, 4);
    // The same wording a little later is said again on purpose.
    await age(15);
    assert.equal((await own()).status, 200);
    assert.equal(gateway.texts.length, 5);
  });

  test("a failed text can be sent again by hand", async () => {
    const own = () => call("POST", `/api/patients/${patient}/sms`, { text: "Prosimy o kontakt." });
    const first = own();
    await gateway.confirm("0");
    assert.equal((await first).status, 502);
    gateway.instant = true;
    assert.equal((await own()).status, 200);
    assert.equal(gateway.texts.length, 2);
  });

  test("moved again while its text waits: only the newest time goes out", async () => {
    await call("POST", `/api/patients/${patient}/sms`, { text: "Zajmuje bramkę." });
    await move(9);
    await move(10);
    gateway.instant = true;
    await gateway.confirm();
    await settled();
    assert.equal(gateway.texts.length, 2);
    assert.match(gateway.texts[1], new RegExp(`godz\\. ${new Date(at(10)).toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" })}`));
    assert.match((await outbox())[1].reason, /nowszy SMS/);
    assert.equal(await badge(), 0, "the newer text covers it");
  });

  test("moved without a text, or cancelled, while its text waits: it does not go out and reception sees it", async () => {
    await call("POST", `/api/patients/${patient}/sms`, { text: "Zajmuje bramkę." });
    await move(9);
    await move(10, false);
    gateway.instant = true;
    await gateway.confirm();
    await settled();
    assert.equal(gateway.texts.length, 1);
    assert.match((await list())[0].reason, /zmieniono lub odwołano/);

    gateway.instant = false;
    await call("POST", `/api/patients/${patient}/sms`, { text: "Znów zajmuje." });
    await move(11);
    await call("PATCH", `/api/appointments/${visit}`, { status: "cancelled" });
    gateway.instant = true;
    await gateway.confirm();
    await settled();
    assert.equal(gateway.texts.length, 2);
    assert.equal(await badge(), 2);
  });

  test("the bot hears in time that the visit is cancelled and the text is on its way", async () => {
    const res = await call("POST", `/api/bot/visits/${visit}/cancel`, { phone: "600100200", name: "Testowa" }, { "x-bot-key": KEY });
    assert.ok(res.ms < 2_000, `answered after ${res.ms} ms`);
    assert.deepEqual([res.status, res.body.ok, res.body.sms], [200, true, "sending"]);
    await gateway.confirm("0");
    await settled();
    assert.equal((await list())[0].kind, "cancelled");
  });

  test("a visit the bot cancelled and reception restored: the patient does not hear it is cancelled", async () => {
    await call("POST", `/api/patients/${patient}/sms`, { text: "Zajmuje bramkę." });
    await call("POST", `/api/bot/visits/${visit}/cancel`, { phone: "600100200", name: "Testowa" }, { "x-bot-key": KEY });
    await call("PATCH", `/api/appointments/${visit}`, { status: "booked" });
    await gateway.confirm();
    await settled();
    assert.equal(gateway.texts.length, 1);
    assert.match((await list())[0].reason, /przywrócono/);
  });

  test("a plan reminder is noted as a contact only once it went out", async () => {
    const plan = (await db.query("INSERT INTO treatment_plans (patient_id, title) VALUES ($1, 'Implant') RETURNING id", [patient])).rows[0].id;
    const contacts = async () => (await db.query("SELECT 1 FROM treatment_plan_contacts WHERE plan_id = $1", [plan])).rowCount;
    const res = await call("POST", `/api/treatment-plans/${plan}/reminder`, { text: "Zapraszamy." });
    assert.deepEqual([res.status, res.body.sending], [200, true]);
    assert.equal(await contacts(), 0);
    await gateway.confirm();
    await until(async () => (await contacts()) === 1);
    const again = await call("POST", `/api/treatment-plans/${plan}/reminder`, { text: "Zapraszamy." });
    assert.deepEqual([again.status, /więc drugi nie wyszedł/.test(again.body.error)], [409, true]);
    assert.equal(await contacts(), 1);
  });

  test("a second copy of the server leaves the first one's texts alone; a text without a result is listed anyway", async () => {
    await move(9);
    const start = async (env: NodeJS.ProcessEnv) => {
      const copy = createServer(db, env, "/no-such-folder");
      await copy.ready();
      await copy.close();
    };
    await start({ SMS_REMINDERS: "off" });
    assert.equal((await outbox())[0].sent, null);
    assert.equal(await badge(), 0);
    await age(11 * 60);
    assert.deepEqual((await list()).map((t: { mayHaveGone: boolean }) => t.mayHaveGone), [true]);
    await start({});
    assert.deepEqual([(await outbox())[0].sent, (await outbox())[0].reason], [false, INTERRUPTED]);
  });

  test("shutdown lets the text at the gateway finish and does not start the next one", async () => {
    await move(9);
    await call("POST", `/api/patients/${patient}/sms`, { text: "Czeka w kolejce." });
    const closing = app.close();
    await gateway.confirm();
    await closing;
    assert.deepEqual((await outbox()).map((o) => [o.sent, o.needs_attention]), [[true, false], [false, true]]);
    assert.match((await outbox())[1].reason, /wyłączony przed wysłaniem/);
    assert.equal(gateway.texts.length, 1);
  });

  test("shutdown does not wait for a silent gateway; the next start says it is not known, and sends nothing", async () => {
    await move(9);
    const from = performance.now();
    await app.close();
    assert.ok(performance.now() - from < 7_000);
    assert.equal((await outbox())[0].sent, null);

    app = buildApp(db, { twoFactor: false, sendSms: gateway.send });
    assert.equal(await recordInterruptedTexts(db), 1);
    assert.equal(await recordInterruptedTexts(db), 0);
    const [text] = await list();
    assert.deepEqual([text.reason, text.mayHaveGone], [INTERRUPTED, true]);
    assert.match((await history())[0], /^Nie wiadomo, czy SMS o nowym terminie wyszedł/);
    assert.equal(gateway.texts.length, 1);
    // Its late result, if it comes after all, is the truth.
    await gateway.confirm();
    await until(async () => (await outbox())[0].sent === true);
    assert.equal(await badge(), 0);
  });
});
