// The reception bot on the clinic server: free times, its requests, the tentative visit and reception's list.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import { findFreeSlots, firstBookableDate, freeSlots, polishHolidays, sameSurname, slotLabel, spokenName } from "./bot.js";
import type { Db } from "./db.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

const PASSWORD = "correct-horse-battery";
const KEY = "bot-key-for-tests-0123456789";
const MIN = 60_000;

describe("free times (pure)", () => {
  const day = Date.parse("2026-12-08T07:00:00Z"); // Tuesday 08:00 in Warsaw
  test("first free time per working block, clear of visits, after the earliest time", () => {
    const windows = [
      { staffId: 1, start: day, end: day + 6 * 60 * MIN },
      { staffId: 2, start: day + 60 * MIN, end: day + 3 * 60 * MIN },
    ];
    const busy = [{ staffId: 1, start: day, end: day + 45 * MIN }];
    const slots = freeSlots(windows, busy, { minutes: 30, earliest: day + 10 * MIN, limit: 5 });
    assert.deepEqual(slots.map((s) => [s.staffId, (s.start - day) / MIN]), [[1, 45], [2, 60]]);
  });

  test("a part of the day holds the whole visit", () => {
    const windows = [{ staffId: 1, start: day, end: day + 10 * 60 * MIN }];
    const afternoon = freeSlots(windows, [], { minutes: 30, earliest: day, part: "popoludnie", limit: 1 });
    assert.equal(slotLabel(afternoon[0].start), "wtorek 08.12 14:00");
    const morning = freeSlots(windows, [], { minutes: 60, earliest: day + 3 * 60 * MIN + 30 * MIN, part: "rano", limit: 1 });
    assert.deepEqual(morning, []);
  });

  test("Polish public holidays, Easter-based ones included", () => {
    const y2026 = polishHolidays(2026);
    for (const d of ["2026-01-01", "2026-01-06", "2026-04-05", "2026-04-06", "2026-05-03", "2026-05-24", "2026-06-04", "2026-12-24", "2026-12-26"]) {
      assert.ok(y2026.has(d), d);
    }
    assert.ok(!y2026.has("2026-12-28"));
    assert.ok(polishHolidays(2027).has("2027-03-29")); // Easter Monday 2027
    assert.ok(!polishHolidays(2024).has("2024-12-24"));
  });

  test("the bot books one working day ahead at the earliest", () => {
    const at = (iso: string) => firstBookableDate(Date.parse(iso));
    assert.equal(at("2027-01-11T08:00:00Z"), "2027-01-13"); // Monday: Wednesday
    assert.equal(at("2027-01-12T08:00:00Z"), "2027-01-14"); // Tuesday: Thursday
    assert.equal(at("2027-01-13T08:00:00Z"), "2027-01-15"); // Wednesday: Friday
    assert.equal(at("2027-01-14T08:00:00Z"), "2027-01-18"); // Thursday: Monday
    for (const day of ["2027-01-15", "2027-01-16", "2027-01-17"]) assert.equal(at(`${day}T08:00:00Z`), "2027-01-19"); // Friday to Sunday: Tuesday
    // The day of the call is the clinic's: Sunday 23:30 in Warsaw is still Sunday.
    assert.equal(at("2027-01-17T22:30:00Z"), "2027-01-19");
    assert.equal(at("2027-01-17T23:30:00Z"), "2027-01-20");
    // A public holiday is no working day: Tuesday 22.12.2026 leaves Wednesday free, then 24 to 27 December are off.
    assert.equal(at("2026-12-22T08:00:00Z"), "2026-12-28");
  });

  test("the bot says names without titles", () => {
    assert.equal(spokenName("lek. dent. Anna Nowak"), "Anna Nowak");
    assert.equal(spokenName("hig. stom. Natalia Michalak"), "Natalia Michalak");
    assert.equal(spokenName("Higienizacja"), "Higienizacja");
  });

  test("a surname matches without Polish letters and either part of a double one", () => {
    assert.ok(sameSurname("Ewelina Kawlak", "Kawłak", null));
    assert.ok(sameSurname("kowalska", "Nowak-Kowalska", null));
    assert.ok(sameSurname("Olga Mak", null, "Olga Mak"));
    assert.ok(!sameSurname("Anna", "Zielińska", null));
    assert.ok(!sameSurname("Jan Mak", null, null));
  });
});

describe("reception bot", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  let token: string;
  let dentist: number;
  let specialist: number;
  let anna: number;
  let workStart: Date;
  const texts: { to: string; text: string }[] = [];

  const desk = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url, payload: payload as object, headers: { authorization: `Bearer ${token}` } });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  const bot = async (method: string, url: string, payload?: unknown, key = KEY) => {
    const res = await app.inject({ method: method as "GET", url, payload: payload as object, headers: { "x-bot-key": key } });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { twoFactor: false, botKey: KEY, sendSms: async (to, text) => (texts.push({ to, text }), { sent: true }) });
    await createUser(db, { login: "admin", name: "Admin", role: "admin", password: PASSWORD });
    await createUser(db, { login: "recepcja", name: "Recepcja", role: "reception", password: PASSWORD });
    const adminToken = (await app.inject({ method: "POST", url: "/api/auth/login", payload: { login: "admin", password: PASSWORD } })).json().token;
    token = (await app.inject({ method: "POST", url: "/api/auth/login", payload: { login: "recepcja", password: PASSWORD } })).json().token;
    const admin = (url: string, payload: unknown) =>
      app.inject({ method: "POST", url, payload: payload as object, headers: { authorization: `Bearer ${adminToken}` } }).then((r) => r.json());
    dentist = (await admin("/api/staff", { name: "lek. dent. Anna Lis", title: "lekarz dentysta", sites: ["turek"], botOffers: true })).id;
    specialist = (await admin("/api/staff", { name: "lek. dent. Jan Kos", title: "lekarz dentysta, ortodonta", sites: ["turek"] })).id;
    anna = (await desk("POST", "/api/patients", { firstName: "Anna", lastName: "Zielińska", phone: "600 111 222" })).body.id;
    // Both work from 08:00 (07:00 UTC) for six hours on the first day the bot may book.
    workStart = new Date(`${firstBookableDate(Date.now())}T07:00:00Z`);
    const workEnd = new Date(workStart.getTime() + 6 * 60 * MIN);
    for (const id of [dentist, specialist]) {
      await db.query("INSERT INTO schedules (staff_id, site_id, starts_at, ends_at) VALUES ($1, 'turek', $2, $3)", [id, workStart, workEnd]);
    }
  });

  after(async () => {
    await app.close();
    await db.end();
  });

  test("without the key the bot gets nothing", async () => {
    assert.equal((await bot("GET", "/api/bot/free-slots?site=turek", undefined, "wrong-key-wrong-key-wrong")).status, 401);
    assert.equal((await app.inject({ method: "GET", url: "/api/bot/free-slots?site=turek" })).statusCode, 401);
    const off = buildApp(db, { twoFactor: false });
    assert.equal((await off.inject({ method: "GET", url: "/api/bot/free-slots?site=turek", headers: { "x-bot-key": KEY } })).statusCode, 503);
    await off.close();
  });

  test("free times come only from people ticked for the bot, around booked visits", async () => {
    await desk("POST", "/api/appointments", { siteId: "turek", staffId: dentist, patientId: anna, startsAt: workStart.toISOString(), endsAt: new Date(workStart.getTime() + 60 * MIN).toISOString() });
    const res = await bot("GET", `/api/bot/free-slots?site=turek&from=${workStart.toISOString().slice(0, 10)}`);
    assert.equal(res.status, 200);
    assert.ok(res.body.slots.length >= 1);
    assert.ok(res.body.slots.every((s: { staffId: number }) => s.staffId === dentist));
    assert.equal(res.body.slots[0].start, new Date(workStart.getTime() + 60 * MIN).toISOString());
    assert.equal(res.body.slots[0].staff, "Anna Lis");
    // The whole list of people the bot may offer comes along, so it can ask for one by name.
    assert.deepEqual(res.body.staff, [{ staffId: dentist, name: "Anna Lis" }]);
    // A clock time on that day skips the earlier free times: "5 stycznia o 13".
    const day = workStart.toISOString().slice(0, 10);
    const later = new Date(workStart.getTime() + 3 * 60 * MIN);
    const hhmm = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Warsaw", hour: "2-digit", minute: "2-digit" }).format(later);
    const at = await bot("GET", `/api/bot/free-slots?site=turek&from=${day}&time=${hhmm}`);
    assert.equal(at.body.slots[0].start, later.toISOString());
    assert.equal((await bot("GET", `/api/bot/free-slots?site=turek&from=${day}&time=25:00`)).status, 400);
  });

  test("a block in the calendar (Blokada) is never offered, and a booking there is not held", async () => {
    const day = workStart.toISOString().slice(0, 10);
    const blockEnd = new Date(workStart.getTime() + 5 * 60 * MIN);
    const block = await desk("POST", "/api/appointments", { siteId: "turek", staffId: dentist, kind: "block", startsAt: workStart.toISOString(), endsAt: blockEnd.toISOString() });
    assert.equal(block.status, 201);
    try {
      const slots = await bot("GET", `/api/bot/free-slots?site=turek&from=${day}&limit=10`);
      assert.ok(slots.body.slots.length >= 1);
      assert.ok(slots.body.slots.every((s: { start: string }) => new Date(s.start) >= blockEnd), JSON.stringify(slots.body.slots));
      const made = await bot("POST", "/api/bot/requests", {
        site: "turek", category: "book", name: "Ewa Blok", phone: "602 000 111", start: new Date(workStart.getTime() + 3 * 60 * MIN).toISOString(), staffId: dentist,
      });
      assert.deepEqual([made.body.tentative, made.body.slotTaken], [false, true]);
    } finally {
      await desk("DELETE", `/api/appointments/${block.body.id}`);
      await db.query("DELETE FROM bot_requests WHERE name = 'Ewa Blok'");
    }
  });

  test("a booking at a free time holds it as a tentative visit; reception confirms it with a card", async () => {
    const start = new Date(workStart.getTime() + 2 * 60 * MIN).toISOString();
    const made = await bot("POST", "/api/bot/requests", {
      site: "turek", category: "book", name: "Karol  Nowak", phone: "601 234 987", returning: false, preferred: "wtorek rano", start, staffId: dentist,
    });
    assert.equal(made.status, 201);
    assert.equal(made.body.tentative, true);
    const visit = (await db.query("SELECT * FROM appointments WHERE status = 'tentative'")).rows[0];
    assert.equal(visit.source, "bot");
    assert.equal(visit.patient_id, null);
    assert.equal(visit.title, "Karol Nowak, +48601234987");
    // The same time again: taken, so no second visit, but the request still reaches reception.
    const again = await bot("POST", "/api/bot/requests", { site: "turek", category: "book", name: "Ktoś", phone: "601000111", start, staffId: dentist });
    assert.equal(again.body.tentative, false);
    assert.equal(again.body.slotTaken, true);
    // The bot never offers it again.
    const slots = await bot("GET", `/api/bot/free-slots?site=turek&from=${workStart.toISOString().slice(0, 10)}&limit=10`);
    assert.ok(!slots.body.slots.some((s: { start: string }) => s.start === start));

    const list = await desk("GET", "/api/bot-requests");
    assert.equal(list.body.open.length, 2);
    assert.equal((await desk("GET", "/api/bot-requests/count")).body.open, 2);
    const row = list.body.open.find((r: { visit: unknown }) => r.visit);
    assert.equal(row.visit.status, "tentative");

    const inCalendar = (await desk("GET", `/api/appointments?site=turek&from=${workStart.toISOString()}&to=${new Date(workStart.getTime() + 86_400_000).toISOString()}`)).body;
    assert.equal(inCalendar.find((a: { id: number }) => a.id === visit.id).botRequest.name, "Karol Nowak");

    assert.equal((await desk("PATCH", `/api/appointments/${visit.id}`, { status: "booked" })).status, 400);
    const karol = (await desk("POST", "/api/patients", { firstName: "Karol", lastName: "Nowak", phone: "601234987" })).body.id;
    const ok = await desk("PATCH", `/api/appointments/${visit.id}`, { status: "booked", patientId: karol, notifyPatient: true });
    assert.equal(ok.status, 200);
    assert.match(ok.body.sms, /SMS do pacjenta \(\+48601234987\)/);
    const after = (await db.query("SELECT status, patient_id, title FROM appointments WHERE id = $1", [visit.id])).rows[0];
    assert.deepEqual(after, { status: "booked", patient_id: karol, title: null });
    const request = (await db.query("SELECT outcome, handled_by FROM bot_requests WHERE appointment_id = $1", [visit.id])).rows[0];
    assert.equal(request.outcome, "booked");
    assert.ok(request.handled_by);
  });

  test("a known caller's number fills in the card; dismissing frees the slot", async () => {
    const start = new Date(workStart.getTime() + 4 * 60 * MIN).toISOString();
    const made = await bot("POST", "/api/bot/requests", { site: "turek", category: "book", name: "Anna Zielińska", phone: "+48600111222", start, staffId: dentist, urgent: true });
    const visit = (await db.query("SELECT id, patient_id FROM appointments WHERE status = 'tentative'")).rows[0];
    assert.equal(visit.patient_id, anna);
    const dismissed = await desk("POST", `/api/bot-requests/${made.body.number}/handle`, { outcome: "dismissed" });
    assert.equal(dismissed.status, 200);
    assert.equal((await db.query("SELECT status FROM appointments WHERE id = $1", [visit.id])).rows[0].status, "cancelled");
    const reopened = await desk("POST", `/api/bot-requests/${made.body.number}/handle`, { outcome: "open" });
    assert.equal(reopened.status, 200);
    assert.ok((await desk("GET", "/api/bot-requests")).body.open.some((r: { id: number }) => r.id === made.body.number));
  });

  test("a chair works the opening hours only on days without its own block", async () => {
    const chair = (await db.query("INSERT INTO staff (name, kind, bot_offers) VALUES ('Higienizacja', 'calendar', true) RETURNING id")).rows[0].id;
    await db.query("INSERT INTO staff_sites VALUES ($1, 'turek')", [chair]);
    await db.query("DELETE FROM opening_hours WHERE site_id = 'turek'");
    for (let weekday = 1; weekday <= 7; weekday++) {
      await db.query("INSERT INTO opening_hours (site_id, weekday, opens, closes) VALUES ('turek', $1, '08:00', '20:00')", [weekday]);
    }
    // Its own hour that day, already taken: no time that day, not the clinic's 08:00 to 20:00 instead.
    const blockEnd = new Date(workStart.getTime() + 60 * MIN);
    await db.query("INSERT INTO schedules (staff_id, site_id, starts_at, ends_at) VALUES ($1, 'turek', $2, $3)", [chair, workStart, blockEnd]);
    await db.query("INSERT INTO appointments (site_id, staff_id, starts_at, ends_at) VALUES ('turek', $1, $2, $3)", [chair, workStart, blockEnd]);
    const day = workStart.toISOString().slice(0, 10);
    const res = await bot("GET", `/api/bot/free-slots?site=turek&kind=higienizacja&from=${day}&limit=10`);
    assert.ok(res.body.slots.length > 0);
    assert.ok(res.body.slots.every((s: { start: string }) => s.start.slice(0, 10) !== day));
    assert.equal(res.body.slots[0].staff, "higienistka");
  });

  test("no times on a public holiday or a day entered as closed, unless hours are entered for it", async () => {
    const doc = (await db.query("INSERT INTO staff (name, title, bot_offers) VALUES ('lek. dent. Ewa Bór', 'lekarz dentysta', true) RETURNING id")).rows[0].id;
    await db.query("INSERT INTO staff_sites VALUES ($1, 'poddebice')", [doc]);
    // Warsaw 08:00 to 14:00 on New Year's Day (a generated block), 4 and 5 January 2027.
    for (const day of ["2027-01-01", "2027-01-04", "2027-01-05"]) {
      await db.query("INSERT INTO schedules (staff_id, site_id, starts_at, ends_at) VALUES ($1, 'poddebice', $2, $3)", [doc, `${day}T07:00:00Z`, `${day}T13:00:00Z`]);
    }
    await db.query("INSERT INTO opening_exceptions (site_id, day, note) VALUES ('poddebice', '2027-01-04', 'Zamknięte')");
    const now = Date.parse("2026-12-28T07:00:00Z"); // Monday: the bot books from Wednesday 30 December
    const days = async () =>
      (await findFreeSlots(db, { site: "poddebice", staffId: doc, limit: 50 }, now)).map((s) => s.start.slice(0, 10));
    assert.deepEqual([...new Set(await days())], ["2027-01-05"]);
    // The clinic enters hours for New Year's Day: the bot may offer it.
    await db.query("INSERT INTO opening_exceptions (site_id, day, opens, closes) VALUES ('poddebice', '2027-01-01', '08:00', '14:00')");
    assert.deepEqual([...new Set(await days())], ["2027-01-01", "2027-01-05"]);
  });

  test("nothing before the first day the bot may book, even when the calendar is free", async () => {
    // The dentist also works the day before (the free working day, or a day off): the bot neither offers nor books it.
    const dayBefore = new Date(workStart.getTime() - 86_400_000);
    await db.query("INSERT INTO schedules (staff_id, site_id, starts_at, ends_at) VALUES ($1, 'turek', $2, $3)", [dentist, dayBefore, new Date(dayBefore.getTime() + 6 * 60 * MIN)]);
    const res = await bot("GET", `/api/bot/free-slots?site=turek&staffId=${dentist}&from=${dayBefore.toISOString().slice(0, 10)}&limit=10`);
    assert.ok(res.body.slots.length > 0);
    assert.ok(res.body.slots.every((s: { start: string }) => Date.parse(s.start) >= workStart.getTime()));
    const start = new Date(dayBefore.getTime() + 2 * 60 * MIN).toISOString();
    const made = await bot("POST", "/api/bot/requests", { site: "turek", category: "book", name: "Ewa Wrona", phone: "604000000", start, staffId: dentist });
    assert.equal(made.status, 201);
    assert.equal(made.body.tentative, false);
    assert.equal(made.body.slotTaken, true);
  });

  test("a specialist cannot be booked by the bot, and a callback needs no time", async () => {
    const start = new Date(workStart.getTime() + 5 * 60 * MIN).toISOString();
    const made = await bot("POST", "/api/bot/requests", { site: "turek", category: "book", name: "Ewa", phone: "602000000", start, staffId: specialist });
    assert.equal(made.body.tentative, false);
    const callback = await bot("POST", "/api/bot/requests", { site: "turek", category: "callback", name: "Ewa", phone: "602000000", preferred: "po 16" });
    assert.equal(callback.status, 201);
    assert.equal((await bot("POST", "/api/bot/requests", { site: "turek", category: "other", name: "Ewa", phone: "12" })).status, 400);
  });
  test("specialists: who does what; a specialist-only doctor is not proposed for an ordinary visit", async () => {
    const person = async (name: string, botOffers: boolean, specialties: string | null = null) => {
      const id = (await db.query("INSERT INTO staff (name, title, bot_offers, specialties) VALUES ($1, 'lekarz dentysta', $2, $3) RETURNING id", [name, botOffers, specialties])).rows[0].id;
      await db.query("INSERT INTO staff_sites VALUES ($1, 'poddebice')", [id]);
      await db.query("INSERT INTO schedules (staff_id, site_id, starts_at, ends_at) VALUES ($1, 'poddebice', $2, $3)", [id, workStart, new Date(workStart.getTime() + 6 * 60 * MIN)]);
      return id;
    };
    await db.query("DELETE FROM opening_exceptions WHERE site_id = 'poddebice'"); // the closed days of the test above
    const general = await person("lek. dent. Ola Pik", true);
    const matusiak = await person("lek. dent. Bartosz Matusiak", true);
    const ortho = await person("lek. dent. Ida Rak", false, "ortodoncja");
    const kaczmarkiewicz = await person("lek. dent. Aleksandra Kaczmarkiewicz", true);
    // Migration 050 fills in the clinic's specialists by name (run again here, after they exist).
    for (const file of ["050_staff_specialties.sql", "051_ortho_specialist_only.sql"]) {
      await db.query(readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8"));
    }
    const row = (await db.query("SELECT specialties, bot_specialist_only FROM staff WHERE id = $1", [matusiak])).rows[0];
    const ortodontka = (await db.query("SELECT specialties, bot_specialist_only FROM staff WHERE id = $1", [kaczmarkiewicz])).rows[0];
    assert.deepEqual(ortodontka, { specialties: "ortodoncja", bot_specialist_only: true });
    assert.deepEqual(row, { specialties: "chirurgia stomatologiczna, implantologia, protetyka", bot_specialist_only: true });

    const ordinary = await bot("GET", "/api/bot/free-slots?site=poddebice&limit=10");
    const ordinaryIds = ordinary.body.slots.map((s: { staffId: number }) => s.staffId);
    assert.ok(ordinaryIds.includes(general) && !ordinaryIds.includes(matusiak) && !ordinaryIds.includes(kaczmarkiewicz));
    assert.ok(!ordinary.body.staff.some((s: { staffId: number }) => s.staffId === matusiak || s.staffId === kaczmarkiewicz));
    assert.deepEqual((await bot("GET", `/api/bot/free-slots?site=poddebice&staffId=${matusiak}`)).body.slots, []);

    const special = await bot("GET", "/api/bot/free-slots?site=poddebice&kind=specjalistyczna&limit=10");
    assert.deepEqual([...new Set(special.body.slots.map((s: { staffId: number }) => s.staffId))].sort(), [kaczmarkiewicz, matusiak].sort());
    assert.deepEqual(special.body.staff, [
      { staffId: kaczmarkiewicz, name: "Aleksandra Kaczmarkiewicz", specialties: "ortodoncja" },
      { staffId: matusiak, name: "Bartosz Matusiak", specialties: "chirurgia stomatologiczna, implantologia, protetyka" },
    ]);
    // Who does what, also those reception books itself (no staffId).
    assert.deepEqual(special.body.specialists, [
      { name: "Aleksandra Kaczmarkiewicz", specialties: "ortodoncja", staffId: kaczmarkiewicz, onlySpecialist: true },
      { name: "Bartosz Matusiak", specialties: "chirurgia stomatologiczna, implantologia, protetyka", staffId: matusiak, onlySpecialist: true },
      { name: "Ida Rak", specialties: "ortodoncja" },
    ]);
    assert.ok(ortho);

    const start = new Date(workStart.getTime() + 60 * MIN).toISOString();
    // Horarium does not refuse a booking with him: only the bot must not propose him for an ordinary visit.
    const asOrdinary = await bot("POST", "/api/bot/requests", { site: "poddebice", category: "book", name: "Jan Wilk", phone: "605000111", start, staffId: matusiak });
    assert.equal(asOrdinary.body.tentative, true);
    const later = new Date(workStart.getTime() + 2 * 60 * MIN).toISOString();
    const asSpecial = await bot("POST", "/api/bot/requests", { site: "poddebice", category: "book", name: "Jan Wilk", phone: "605000111", start: later, staffId: matusiak, kind: "specjalistyczna" });
    assert.equal(asSpecial.body.tentative, true);
    const note = (await db.query("SELECT notes FROM appointments WHERE staff_id = $1 AND starts_at = $2", [matusiak, later])).rows[0].notes;
    assert.equal(note, "Konsultacja specjalistyczna (zgłoszenie od bota)");
  });

  test("the caller hears their own visits and can cancel one; reception gets a note", async () => {
    const start = new Date(workStart.getTime() + 5 * 60 * MIN);
    const mine = await desk("POST", "/api/appointments", { siteId: "turek", staffId: dentist, patientId: anna, startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 30 * MIN).toISOString() });
    assert.equal(mine.status, 201);
    // Someone else's visit and an unknown number see nothing of it.
    assert.deepEqual((await bot("GET", "/api/bot/visits?phone=699000111&name=Anna%20Zieli%C5%84ska")).body.visits, []);
    // The right number with another surname (someone else holding the phone) sees nothing either.
    assert.deepEqual((await bot("GET", "/api/bot/visits?phone=600111222&name=Jan%20Kowalski")).body.visits, []);
    assert.equal((await bot("GET", "/api/bot/visits?phone=600111222")).status, 400);
    const seen = await bot("GET", "/api/bot/visits?phone=600111222&name=Anna%20Zielinska");
    assert.equal(seen.status, 200);
    const visit = seen.body.visits.find((v: { visitId: number }) => v.visitId === mine.body.id);
    assert.equal(visit.staff, "Anna Lis");
    assert.equal(visit.patient, "Anna");
    assert.equal(visit.label, slotLabel(start.getTime()));
    assert.equal(visit.tentative, false);
    // The bot's own tentative visit for a number without a card is the caller's too.
    const held = new Date(workStart.getTime() + 3 * 60 * MIN).toISOString();
    const booked = await bot("POST", "/api/bot/requests", { site: "turek", category: "book", name: "Olga Mak", phone: "603 555 444", start: held, staffId: dentist });
    assert.equal(booked.body.tentative, true);
    const olga = (await bot("GET", "/api/bot/visits?phone=%2B48603555444&name=Olga%20Mak")).body.visits;
    assert.equal(olga.length, 1);
    assert.equal(olga[0].tentative, true);

    assert.equal((await bot("POST", `/api/bot/visits/${mine.body.id}/cancel`, { phone: "603555444", name: "Olga Mak" })).status, 404);
    assert.equal((await bot("POST", `/api/bot/visits/${mine.body.id}/cancel`, { phone: "600111222", name: "Jan Kowalski" })).status, 404);
    const done = await bot("POST", `/api/bot/visits/${mine.body.id}/cancel`, { phone: "+48 600 111 222", name: "Zielińska", callId: "conv_1" });
    assert.equal(done.status, 200);
    assert.equal(done.body.cancelled.visitId, mine.body.id);
    // The number's owner gets an SMS at once, in case it was not them.
    assert.equal(done.body.sms, "sent");
    assert.equal(texts.at(-1)!.to, "+48600111222");
    assert.match(texts.at(-1)!.text, /została odwołana/);
    assert.equal((await db.query("SELECT status FROM appointments WHERE id = $1", [mine.body.id])).rows[0].status, "cancelled");
    assert.equal((await bot("POST", `/api/bot/visits/${mine.body.id}/cancel`, { phone: "600111222", name: "Anna Zielińska" })).status, 404);
    const note = (await desk("GET", "/api/bot-requests")).body.open.find((r: { preferred: string | null }) => r.preferred?.startsWith("Odwołał"));
    assert.equal(note.category, "other");
    assert.equal(note.patientId, anna);
    assert.match(note.preferred, /Anna Lis/);

    // Cancelling the tentative one also closes its own request.
    await bot("POST", `/api/bot/visits/${olga[0].visitId}/cancel`, { phone: "603555444", name: "Olga Mak" });
    const own = (await db.query("SELECT outcome FROM bot_requests WHERE appointment_id = $1", [olga[0].visitId])).rows[0];
    assert.equal(own.outcome, "dismissed");
  });
});
