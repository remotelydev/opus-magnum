import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { handleIncomingSms, heldSmsTick, inSendingHours, parseReply, reminderText, remindersTick } from "./reminders.js";
import { GATEWAY_TIMEOUT, type SendSms } from "./sms.js";
import { renderSmsText, SMS_TEXT_DEFAULTS, smsLength, unknownSmsVars } from "./sms-texts.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

test("parseReply: a clear TAK or NIE, with polite extras, and nothing it could misread", () => {
  for (const yes of ["TAK", "tak", "Tak.", " t ", "OK", "Potwierdzam", "Tak, dziękuję!", "tak potwierdzam", "Będę", "No tak", "no ok"]) {
    assert.equal(parseReply(yes), "yes", yes);
  }
  for (const no of ["NIE", "nie", "Nie.", "N", "Odwołuję", "nie, dziękuję", "Rezygnuję"]) {
    assert.equal(parseReply(no), "no", no);
  }
  for (const unclear of ["", "?", "nie wiem czy zdążę", "Tak, ale spóźnię się 10 minut", "Czy można przełożyć?", "tak nie", "Dzień dobry", "No", "No jasne", "No nie wiem", "No nie"]) {
    assert.equal(parseReply(unclear), null, unclear);
  }
});

test("reminder text is the clinic's Versum wording plus the clinic's own phone number, with the cancel line only under the cancel policy", () => {
  assert.equal(
    reminderText(new Date("2026-11-30T12:45:00Z"), "cancel", undefined, "Poddębice", "690512141"),
    "Klinika DentaPlus+ przypomina o wizycie umówionej na dzień 30.11.2026, o godzinie 13:45.\n\n" +
      "Potwierdź odpisując TAK, odwołaj odpisując NIE.\n\n" +
      "Brak potwierdzenia oznacza rezygnację z wizyty.\n\n" +
      "W razie pytań zadzwoń: 690512141 (Poddębice).\n\n" +
      "Pozdrawiamy!",
  );
  assert.doesNotMatch(reminderText(new Date("2026-11-30T12:45:00Z"), "keep"), /Brak potwierdzenia/);
});

test("SMS texts: placeholders filled in, an empty line leaves no gap, typos caught, length counted", () => {
  const at = new Date("2026-12-02T09:00:00Z");
  assert.equal(renderSmsText("Wizyta {data} o {godzina}, {placówka}.", { startsAt: at, site: "Turek" }), "Wizyta 02.12.2026 o 10:00, Turek.");
  assert.equal(renderSmsText("A\n\n{brak_potwierdzenia}\n\nB", { noReply: "keep" }), "A\n\nB");
  assert.equal(renderSmsText("{nieznana} zostaje"), "{nieznana} zostaje");
  assert.equal(renderSmsText("Czekamy do godziny {godzina_odpowiedzi}.", { replyBy: "18:00" }), "Czekamy do godziny 18:00.");
  assert.deepEqual(unknownSmsVars("reminder", "do {godzina_odpowiedzi}"), []);
  assert.deepEqual(unknownSmsVars("confirmed", "do {godzina_odpowiedzi}"), ["godzina_odpowiedzi"]);
  assert.deepEqual(unknownSmsVars("confirmed", "{data} {godz} {placówka}"), ["godz", "placówka"]);
  assert.deepEqual(unknownSmsVars("reminder", SMS_TEXT_DEFAULTS.reminder), []);
  assert.deepEqual(smsLength("Dzien dobry"), { chars: 11, parts: 1, unicode: false });
  assert.deepEqual(smsLength("x".repeat(161)), { chars: 161, parts: 2, unicode: false });
  assert.deepEqual(smsLength("Dzień dobry"), { chars: 11, parts: 1, unicode: true });
  assert.deepEqual(smsLength("ą".repeat(71)), { chars: 71, parts: 2, unicode: true });
});

test("sending hours are clinic-local", () => {
  const hours = { windowStart: "09:00", windowEnd: "20:00" };
  assert.equal(inSendingHours(hours, new Date("2026-12-01T07:59:00Z")), false); // 08:59 in Warsaw
  assert.equal(inSendingHours(hours, new Date("2026-12-01T08:00:00Z")), true); // 09:00
  assert.equal(inSendingHours(hours, new Date("2026-12-01T18:59:00Z")), true); // 19:59
  assert.equal(inSendingHours(hours, new Date("2026-12-01T19:00:00Z")), false); // 20:00
});

describe("SMS reminders", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  let outbox: { to: string; text: string }[];
  /** The clinic each text went out for (its own SIM card). */
  const fromSites: (string | null | undefined)[] = [];
  let gatewayUp: boolean;
  const send: SendSms = async (to, text, from) => {
    if (!gatewayUp) return { sent: false, reason: "brak połączenia z bramką SMS" };
    outbox.push({ to, text });
    fromSites.push(from?.siteId);
    return { sent: true };
  };
  const tokens: Record<string, string> = {};
  // Clock times in Warsaw (the test script runs with TZ=Europe/Warsaw), counted from today: the
  // reception list reads the real clock (visits from the last day, texts from the last 14 days),
  // so fixed dates would drop out of it as the calendar moves on.
  const today = new Date();
  const at = (dayOffset: number, hhmm: string) => {
    const [h, m] = hhmm.split(":").map(Number);
    return new Date(today.getFullYear(), today.getMonth(), today.getDate() + dayOffset, h, m);
  };
  // 10:30 in Warsaw, after the 08:00 reminders and inside the sending hours (08:00-20:00).
  const NOW = at(0, "10:30");
  const hours = (h: number) => new Date(NOW.getTime() + h * 3_600_000);

  async function call(method: string, url: string, who: string, payload?: unknown) {
    const res = await app.inject({ method: method as "GET", url, payload: payload as object, headers: { authorization: `Bearer ${tokens[who]}` } });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  }

  async function visit(startsAt: Date, phone: string | null = "600100200", status = "booked") {
    const p = await db.query<{ id: number }>("INSERT INTO patients (first_name, last_name, phone) VALUES ('Jan', 'Kowalski', $1) RETURNING id", [phone]);
    // One doctor per visit, so test visits never clash in the calendar.
    const staffId = (await db.query<{ id: number }>("INSERT INTO staff (name) VALUES ('Dr Nowak') RETURNING id")).rows[0].id;
    const a = await db.query<{ id: number }>(
      `INSERT INTO appointments (site_id, staff_id, patient_id, starts_at, ends_at, status)
       VALUES ('turek', $1, $2, $3, $4, $5) RETURNING id`,
      [staffId, p.rows[0].id, startsAt, new Date(startsAt.getTime() + 30 * 60_000), status],
    );
    return a.rows[0].id;
  }
  const statusOf = async (id: number) => (await db.query("SELECT status FROM appointments WHERE id = $1", [id])).rows[0].status;
  const reminderOf = async (id: number) => (await db.query("SELECT * FROM sms_reminders WHERE appointment_id = $1", [id])).rows[0];
  const settings = (s: Record<string, unknown>) =>
    db.query(
      `UPDATE sms_reminder_settings SET enabled = coalesce($1, enabled), no_reply = coalesce($2, no_reply)`,
      [s.enabled ?? null, s.noReply ?? null],
    );

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { twoFactor: false, sendSms: send });
    await createUser(db, { login: "admin", name: "Admin", role: "admin", password: "correct-horse-battery" });
    await createUser(db, { login: "recepcja", name: "Recepcja", role: "reception", password: "correct-horse-battery" });
    await createUser(db, { login: "lekarz", name: "Lekarz", role: "doctor", password: "correct-horse-battery" });
    await createUser(db, { login: "higienistka", name: "Higienistka", role: "hygienist", password: "correct-horse-battery" });
    for (const login of ["admin", "recepcja", "lekarz", "higienistka"]) {
      const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { login, password: "correct-horse-battery" } });
      tokens[login] = res.json().token;
    }
  });
  after(async () => {
    await app.close();
    await db.end();
  });
  beforeEach(async () => {
    outbox = [];
    gatewayUp = true;
    await db.query("DELETE FROM sms_outbox; DELETE FROM sms_inbox; DELETE FROM sms_reminders; DELETE FROM appointments; DELETE FROM patients; DELETE FROM sms_texts;");
    await db.query("UPDATE sms_reminder_settings SET enabled = true, no_reply = 'keep', remind_at = '08:00', cancel_at = '18:00', window_start = '08:00', window_end = '20:00', test_phones = '{}'");
  });

  test("off by default: nothing is sent until an admin switches reminders on", async () => {
    await settings({ enabled: false });
    await visit(hours(20));
    assert.deepEqual(await remindersTick(db, send, NOW), { sent: 0, failed: 0, noReply: 0, cancelled: 0 });
    assert.equal(outbox.length, 0);
  });

  test("sends once to tomorrow's visits from 08:00, not to later, confirmed, too close or phoneless ones", async () => {
    const due = await visit(hours(22));
    const dayAfter = await visit(at(2, "09:00"));
    await visit(hours(20), "600100201", "confirmed");
    await visit(hours(1));
    await visit(hours(20), null);
    assert.equal((await remindersTick(db, send, NOW)).sent, 1);
    assert.deepEqual(outbox, [{ to: "+48600100200", text: reminderText(hours(22), "keep", undefined, "Turek", "690649589") }]);
    assert.equal(fromSites.at(-1), "turek", "out of Turek's own SIM card");
    assert.equal((await reminderOf(due)).status, "sent");
    assert.equal((await remindersTick(db, send, hours(0.1))).sent, 0, "the next pass does not send it again");
    assert.equal(outbox.length, 1);
    // The visit the day after tomorrow: not at 07:55 tomorrow, from 08:00 tomorrow (not 24 h before it).
    assert.equal((await remindersTick(db, send, at(1, "07:55"))).sent, 0);
    assert.equal((await remindersTick(db, send, at(1, "08:00"))).sent, 1);
    assert.equal((await reminderOf(dayAfter)).status, "sent");
  });

  test("a visit booked after 08:00 for tomorrow, or for later today, gets its reminder right away", async () => {
    const tomorrowEvening = await visit(at(1, "19:00"));
    const today = await visit(at(0, "16:00"));
    assert.equal((await remindersTick(db, send, NOW)).sent, 2);
    assert.ok(await reminderOf(tomorrowEvening));
    assert.ok(await reminderOf(today));
  });

  // The hold is stamped with the database clock, so these two tests tick at times counted from it, with
  // sending hours over the whole day. Nothing is kept in memory: the next pass of a restarted server sends it.
  const holdOf = async (id: number): Promise<Date> =>
    (await db.query("SELECT sms_hold_until FROM appointments WHERE id = $1", [id])).rows[0].sms_hold_until;
  const minutesAfter = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);

  test("15 minutes' hold: a visit booked at the desk gets its reminder only after 15 minutes, and never if deleted by then", async () => {
    await db.query("UPDATE sms_reminder_settings SET window_start = '00:00', window_end = '23:59', remind_at = '00:00'");
    const staffId = (await db.query<{ id: number }>("INSERT INTO staff (name) VALUES ('Dr Hold') RETURNING id")).rows[0].id;
    const book = async (phone: string, offsetHours: number) => {
      const patientId = (await db.query<{ id: number }>("INSERT INTO patients (first_name, last_name, phone) VALUES ('Ewa', 'Lis', $1) RETURNING id", [phone])).rows[0].id;
      const startsAt = new Date(Date.now() + offsetHours * 3_600_000);
      const res = await call("POST", "/api/appointments", "recepcja", {
        siteId: "turek", staffId, patientId, startsAt: startsAt.toISOString(), endsAt: minutesAfter(startsAt, 30).toISOString(),
      });
      assert.equal(res.status, 201);
      return res.body.id as number;
    };
    const kept = await book("600100200", 20);
    const mistake = await book("600100201", 21);
    const hold = await holdOf(kept);
    const fromNow = hold.getTime() - Date.now();
    assert.ok(fromNow > 14 * 60_000 && fromNow <= 15 * 60_000 + 5_000, `hold ${fromNow} ms from now`);

    assert.equal((await remindersTick(db, send, minutesAfter(hold, -1))).sent, 0, "nothing within the 15 minutes");
    assert.equal((await call("DELETE", `/api/appointments/${mistake}`, "recepcja")).status, 200);
    assert.equal((await remindersTick(db, send, minutesAfter(hold, 1))).sent, 1);
    assert.deepEqual(outbox.map((m) => m.to), ["+48600100200"]);
    assert.equal(await reminderOf(mistake), undefined, "the deleted visit never got a text");
  });

  test("15 minutes' hold: the SMS when confirming a visit from the bot waits, and is dropped if the visit goes", async () => {
    const staffId = (await db.query<{ id: number }>("INSERT INTO staff (name) VALUES ('Dr Bot') RETURNING id")).rows[0].id;
    const tentative = async (phone: string, offsetHours: number) => {
      const patientId = (await db.query<{ id: number }>("INSERT INTO patients (first_name, last_name, phone) VALUES ('Karol', 'Nowak', $1) RETURNING id", [phone])).rows[0].id;
      const startsAt = new Date(Date.now() + offsetHours * 3_600_000);
      const id = (await db.query<{ id: number }>(
        `INSERT INTO appointments (site_id, staff_id, starts_at, ends_at, status, source, title)
         VALUES ('turek', $1, $2, $3, 'tentative', 'bot', 'Karol Nowak') RETURNING id`,
        [staffId, startsAt, minutesAfter(startsAt, 30)],
      )).rows[0].id;
      const res = await call("PATCH", `/api/appointments/${id}`, "recepcja", { status: "booked", patientId, notifyPatient: true });
      assert.equal(res.status, 200);
      assert.match(res.body.sms, /wyjdzie za 15 minut/);
      return { id, startsAt };
    };
    const kept = await tentative("600100200", 50);
    const mistake = await tentative("600100201", 51);
    const cancelled = await tentative("600100202", 52);
    const quiet = await tentative("600100203", 53);
    assert.equal(outbox.length, 0, "nothing goes out at once");
    const hold = await holdOf(kept.id);

    assert.deepEqual(await heldSmsTick(db, send, minutesAfter(hold, -1)), { sent: 0, dropped: 0 });
    assert.equal((await call("DELETE", `/api/appointments/${mistake.id}`, "recepcja")).status, 200);
    assert.equal((await call("PATCH", `/api/appointments/${cancelled.id}`, "recepcja", { status: "cancelled" })).status, 200);
    assert.equal((await call("PATCH", `/api/appointments/${quiet.id}`, "recepcja", { noSms: true })).status, 200);

    assert.deepEqual(await heldSmsTick(db, send, minutesAfter(hold, 1)), { sent: 1, dropped: 3 });
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].to, "+48600100200");
    assert.match(outbox[0].text, /potwierdzamy wizytę/);
    assert.deepEqual(await heldSmsTick(db, send, minutesAfter(hold, 2)), { sent: 0, dropped: 0 }, "sent once");
    const logged = (await db.query("SELECT kind, appointment_id FROM sms_outbox")).rows;
    assert.deepEqual(logged, [{ kind: "booked", appointment_id: kept.id }]);
  });

  test("notatka w grafiku: a note booked through the API gets no reminder", async () => {
    const staffId = (await db.query<{ id: number }>("INSERT INTO staff (name) VALUES ('Dr Nota') RETURNING id")).rows[0].id;
    const res = await call("POST", "/api/appointments", "recepcja", {
      siteId: "turek",
      staffId,
      kind: "note",
      notes: "Rezerwacja dla p. Nowak 600100200",
      startsAt: hours(20).toISOString(),
      endsAt: hours(20.5).toISOString(),
    });
    assert.equal(res.status, 201);
    assert.equal((await remindersTick(db, send, NOW)).sent, 0);
    assert.equal(outbox.length, 0);
    assert.equal(await reminderOf(res.body.id), undefined);
  });

  test("notatka o pacjencie (kontrola zdalna): the patient gets no SMS, neither on booking nor the day before", async () => {
    const staffId = (await db.query<{ id: number }>("INSERT INTO staff (name) VALUES ('Dr Zdalna') RETURNING id")).rows[0].id;
    const patient = (await db.query<{ id: number }>(
      "INSERT INTO patients (first_name, last_name, phone, sms_consent) VALUES ('Ewa', 'Zdalna', '600100299', true) RETURNING id",
    )).rows[0].id;
    const res = await call("POST", "/api/appointments", "recepcja", {
      siteId: "turek", staffId, kind: "note", notes: "Kontrola zdalna", notePatientId: patient,
      startsAt: hours(20).toISOString(), endsAt: hours(20.25).toISOString(),
    });
    assert.equal(res.status, 201);
    assert.equal((await remindersTick(db, send, NOW)).sent, 0);
    assert.equal((await heldSmsTick(db, send, hours(1))).sent, 0);
    assert.equal(outbox.length, 0);
    assert.equal(await reminderOf(res.body.id), undefined);
  });

  test("brak przypomnienia: no reminder for that patient, others still get theirs", async () => {
    const quiet = await visit(hours(20), "600100201");
    await db.query("UPDATE patients SET no_reminders = true WHERE id = (SELECT patient_id FROM appointments WHERE id = $1)", [quiet]);
    const other = await visit(hours(21));
    assert.equal((await remindersTick(db, send, NOW)).sent, 1);
    assert.deepEqual(outbox.map((m) => m.to), ["+48600100200"]);
    assert.equal(await reminderOf(quiet), undefined);
    assert.ok(await reminderOf(other));
    // Nothing sent means nothing to answer: the visit is never cancelled for "brak odpowiedzi".
    await settings({ noReply: "cancel" });
    await remindersTick(db, send, hours(8));
    assert.equal(await statusOf(quiet), "booked");
  });

  test("bez SMS on one visit: no reminder for it, switched back on later; after a sent reminder it is not cancelled for no reply", async () => {
    // Booked already marked "bez SMS" (confirmed by phone while booking).
    const staffId = (await db.query<{ id: number }>("INSERT INTO staff (name) VALUES ('Dr Wiśniewska') RETURNING id")).rows[0].id;
    const patientId = (await db.query<{ id: number }>("INSERT INTO patients (first_name, last_name, phone) VALUES ('Anna', 'Nowak', '600100202') RETURNING id")).rows[0].id;
    const booked = await call("POST", "/api/appointments", "recepcja", {
      siteId: "turek", staffId, patientId, startsAt: hours(20).toISOString(), endsAt: hours(20.5).toISOString(), noSms: true,
    });
    assert.equal(booked.status, 201);
    // Marked after booking, by a doctor too.
    const later = await visit(hours(21), "600100203");
    assert.equal((await call("PATCH", `/api/appointments/${later}`, "lekarz", { noSms: true })).status, 200);
    const other = await visit(hours(22));
    assert.equal((await remindersTick(db, send, NOW)).sent, 1);
    assert.deepEqual(outbox.map((m) => m.to), ["+48600100200"]);
    assert.equal(await reminderOf(booked.body.id), undefined);
    assert.equal(await reminderOf(later), undefined);

    const day = `/api/appointments?site=turek&from=${hours(0).toISOString()}&to=${hours(24).toISOString()}`;
    const shown = (await call("GET", day, "recepcja")).body as { id: number; noSms: boolean }[];
    assert.deepEqual(
      [booked.body.id, later, other].map((id) => shown.find((a) => a.id === id)!.noSms),
      [true, true, false],
    );

    // Switched back on: the reminder goes out on the next pass.
    assert.equal((await call("PATCH", `/api/appointments/${later}`, "recepcja", { noSms: false })).status, 200);
    assert.equal((await remindersTick(db, send, hours(0.1))).sent, 1);
    assert.ok(await reminderOf(later));

    // The reminder went out, then the patient confirmed by phone: no cancellation for "brak odpowiedzi".
    assert.equal((await call("PATCH", `/api/appointments/${other}`, "recepcja", { noSms: true })).status, 200);
    await settings({ noReply: "cancel" });
    await remindersTick(db, send, hours(8));
    assert.equal(await statusOf(other), "booked");
    assert.equal(await statusOf(later), "cancelled", "the visit switched back on follows the clinic's rule");

    // The visit's history says who switched it off and on; a note in the calendar has nothing to switch.
    const history = await call("GET", `/api/appointments/${later}/history`, "recepcja");
    const notes = (history.body.events as { note?: string; by: string | null }[]).filter((e) => e.note?.includes("SMS dla tej wizyty"));
    assert.deepEqual(notes.map((e) => [e.note, e.by]), [
      ["Wyłączono SMS dla tej wizyty", "Lekarz"],
      ["Włączono z powrotem SMS dla tej wizyty", "Recepcja"],
    ]);
    const note = await call("POST", "/api/appointments", "recepcja", {
      siteId: "turek", staffId, kind: "note", notes: "Telefon", startsAt: hours(30).toISOString(), endsAt: hours(30.5).toISOString(),
    });
    assert.equal((await call("PATCH", `/api/appointments/${note.body.id}`, "recepcja", { noSms: true })).status, 400);
  });

  test("test mode: only listed numbers get reminders, the rest wait untouched until the list is cleared", async () => {
    const mine = await visit(hours(20), "501655027");
    const other = await visit(hours(21), "600100200");
    await db.query("UPDATE sms_reminder_settings SET test_phones = '{+48501655027}'");
    assert.equal((await remindersTick(db, send, NOW)).sent, 1);
    assert.deepEqual(outbox.map((m) => m.to), ["+48501655027"]);
    assert.equal(await reminderOf(other), undefined, "no attempt used up on the other visit");
    assert.ok(await reminderOf(mine));
    await db.query("UPDATE sms_reminder_settings SET test_phones = '{}'");
    assert.equal((await remindersTick(db, send, hours(0.1))).sent, 1);
  });

  test("no texts at night: a reminder waits for the sending hours", async () => {
    const night = at(0, "22:30");
    await visit(new Date(night.getTime() + 20 * 3_600_000));
    assert.equal((await remindersTick(db, send, night)).sent, 0);
    assert.equal((await remindersTick(db, send, at(1, "09:05"))).sent, 1);
  });

  test("a failed send is retried later, at most three times in all", async () => {
    const id = await visit(hours(20));
    gatewayUp = false;
    assert.equal((await remindersTick(db, send, NOW)).failed, 1);
    assert.equal((await reminderOf(id)).reason, "brak połączenia z bramką SMS");
    assert.equal((await remindersTick(db, send, hours(0.1))).failed, 0, "not before 15 minutes");
    assert.equal((await remindersTick(db, send, hours(0.5))).failed, 1);
    assert.equal((await remindersTick(db, send, hours(1))).failed, 1);
    gatewayUp = true;
    assert.equal((await remindersTick(db, send, hours(1.5))).sent, 0, "three attempts used up");
    assert.equal((await reminderOf(id)).attempts, 3);
  });

  test("an answer to a reminder the gateway did not confirm in time still counts: it went out", async () => {
    const yes = await visit(hours(20));
    const timedOut: SendSms = async () => ({ sent: false, reason: GATEWAY_TIMEOUT });
    assert.equal((await remindersTick(db, timedOut, NOW)).failed, 1);
    assert.equal(await handleIncomingSms(db, send, { from: "+48600100200", text: "tak" }, hours(0.2)), "confirmed");
    assert.equal(await statusOf(yes), "confirmed");
    assert.equal((await reminderOf(yes)).status, "confirmed");
    // NIE cancels as after any reminder; a reminder that surely failed (no connection) does not match.
    await db.query("DELETE FROM sms_reminders; DELETE FROM appointments");
    const no = await visit(hours(20));
    await remindersTick(db, timedOut, NOW);
    assert.equal(await handleIncomingSms(db, send, { from: "+48600100200", text: "nie" }, hours(0.2)), "cancelled");
    assert.equal(await statusOf(no), "cancelled");
    await db.query("DELETE FROM sms_reminders; DELETE FROM appointments");
    await visit(hours(20));
    gatewayUp = false;
    await remindersTick(db, send, NOW);
    gatewayUp = true;
    assert.equal(await handleIncomingSms(db, send, { from: "+48600100200", text: "tak" }, hours(0.2)), "unmatched");
  });

  test("a moved visit gets a new reminder for its new time", async () => {
    const id = await visit(hours(20));
    await remindersTick(db, send, NOW);
    await db.query("UPDATE appointments SET starts_at = $2, ends_at = $3 WHERE id = $1", [id, hours(22), hours(22.5)]);
    assert.equal((await remindersTick(db, send, hours(0.1))).sent, 1);
  });

  test("TAK confirms the visit and thanks the patient", async () => {
    const id = await visit(hours(20));
    await remindersTick(db, send, NOW);
    assert.equal(await handleIncomingSms(db, send, { from: "+48600100200", text: "Tak, dziękuję" }, hours(1)), "confirmed");
    assert.equal(await statusOf(id), "confirmed");
    assert.equal((await reminderOf(id)).status, "confirmed");
    assert.match(outbox.at(-1)!.text, /potwierdzona/);
    const log = await db.query("SELECT user_id, changes FROM audit_log WHERE entity_id = $1 AND action = 'appointment.update'", [String(id)]);
    assert.deepEqual(log.rows[0], { user_id: null, changes: { status: "confirmed", via: "sms" } });
  });

  test("NIE cancels the visit, frees the slot and tells the patient", async () => {
    const id = await visit(hours(20));
    await remindersTick(db, send, NOW);
    assert.equal(await handleIncomingSms(db, send, { from: "48600100200", text: "NIE" }, hours(1)), "cancelled");
    assert.equal(await statusOf(id), "cancelled");
    assert.match(outbox.at(-1)!.text, /odwołana/);
  });

  test("an unclear answer waits for reception, with one automatic hint", async () => {
    const id = await visit(hours(20));
    await remindersTick(db, send, NOW);
    assert.equal(await handleIncomingSms(db, send, { from: "+48600100200", text: "Czy można przełożyć na piątek?" }, hours(1)), "unclear");
    assert.equal(await handleIncomingSms(db, send, { from: "+48600100200", text: "Halo?" }, hours(1.1)), "unclear");
    assert.equal(await statusOf(id), "booked");
    assert.equal(outbox.filter((m) => /nie rozpoznaliśmy/.test(m.text)).length, 1);
    // The overview reads the real clock (visits from a day ago on), while this test runs on a fixed NOW:
    // move the visit and its reminder to tomorrow, real time, so the test does not expire with the calendar.
    await db.query(
      `WITH t AS (SELECT now() + interval '1 day' AS at)
       UPDATE appointments SET starts_at = t.at, ends_at = t.at + interval '30 minutes' FROM t WHERE id = $1`,
      [id],
    );
    await db.query("UPDATE sms_reminders r SET starts_at = a.starts_at FROM appointments a WHERE a.id = r.appointment_id AND a.id = $1", [id]);
    const list = await call("GET", "/api/sms-reminders", "recepcja");
    assert.equal(list.body.attention[0].status, "unclear");
    assert.equal(list.body.inbox.length, 2);
    // The number in the menu agrees with the lists: one visit to call, plus the unread unclear answers.
    const unread = list.body.inbox.filter((m: { handled: boolean; outcome: string }) => !m.handled && ["unclear", "unmatched"].includes(m.outcome)).length;
    const count = (await call("GET", "/api/sms-reminders/count", "recepcja")).body;
    assert.deepEqual(count, { open: 1 + unread, attention: 1, inbox: unread });
    assert.equal((await call("POST", `/api/sms-reminders/${list.body.attention[0].reminderId}/done`, "recepcja")).status, 200);
    assert.equal((await call("GET", "/api/sms-reminders", "recepcja")).body.attention.length, 0);
    assert.equal((await call("GET", "/api/sms-reminders/count", "recepcja")).body.attention, 0);
    // A later clear answer still counts.
    assert.equal(await handleIncomingSms(db, send, { from: "+48600100200", text: "tak" }, hours(2)), "confirmed");
    assert.equal(await statusOf(id), "confirmed");
  });

  test("NIE from a number with two visits does not guess which one", async () => {
    const a = await visit(hours(20));
    const b = await visit(hours(21));
    await remindersTick(db, send, NOW);
    assert.equal(await handleIncomingSms(db, send, { from: "+48600100200", text: "nie" }, hours(1)), "unclear");
    assert.equal(await statusOf(a), "booked");
    assert.equal(await statusOf(b), "booked");
    assert.match(outbox.at(-1)!.text, /Rejestracja skontaktuje się/);
  });

  test("a text from a number with no pending reminder is kept for reception", async () => {
    assert.equal(await handleIncomingSms(db, send, { from: "+48500000000", text: "tak" }, NOW), "unmatched");
    assert.equal(outbox.length, 0);
    const inbox = (await call("GET", "/api/sms-reminders", "recepcja")).body.inbox;
    assert.equal(inbox[0].outcome, "unmatched");
    assert.equal((await call("GET", "/api/sms-reminders/count", "recepcja")).body.inbox, 1);
    assert.equal((await call("POST", `/api/sms-inbox/${inbox[0].id}/done`, "recepcja")).status, 200);
    assert.equal((await call("GET", "/api/sms-reminders/count", "recepcja")).body.open, 0);
    assert.equal((await call("GET", "/api/sms-reminders", "recepcja")).body.inbox[0].handled, true);
  });

  test("a network's silent SMS0 is dropped, not kept for reception", async () => {
    await visit(hours(20));
    await remindersTick(db, send, NOW);
    const sent = outbox.length;
    for (const text of ["SMS0", "sms0", " SMS0\n"]) assert.equal(await handleIncomingSms(db, send, { from: "+48600100200", text }, hours(1)), "ignored");
    assert.equal(outbox.length, sent, "no reply to it");
    assert.equal((await call("GET", "/api/sms-reminders", "recepcja")).body.inbox.length, 0);
    assert.equal(await handleIncomingSms(db, send, { from: "+48500000000", text: "SMS0 proszę o kontakt" }, hours(1)), "unmatched");
  });

  test("brak odpowiedzi, keep: at 18:00 the day before, the visit stays and lands on reception's list", async () => {
    const id = await visit(at(1, "12:00"));
    await remindersTick(db, send, NOW);
    assert.equal((await remindersTick(db, send, at(0, "17:55"))).noReply, 0, "still time to answer until 18:00");
    assert.equal((await remindersTick(db, send, at(0, "18:00"))).noReply, 1);
    assert.equal(await statusOf(id), "booked");
    assert.equal((await reminderOf(id)).status, "no_reply");
    // A late TAK still confirms.
    assert.equal(await handleIncomingSms(db, send, { from: "+48600100200", text: "TAK" }, at(0, "19:00")), "confirmed");
  });

  test("brak odpowiedzi, cancel: at 18:00 the day before, whatever the visit's hour; a late reminder is never cancelled", async () => {
    await settings({ noReply: "cancel" });
    const morning = await visit(at(1, "08:30"));
    const evening = await visit(at(1, "19:00"), "600100201");
    await remindersTick(db, send, NOW);
    assert.equal((await remindersTick(db, send, at(0, "17:55"))).cancelled, 0);
    assert.equal((await remindersTick(db, send, at(0, "18:00"))).cancelled, 2);
    for (const id of [morning, evening]) {
      assert.equal(await statusOf(id), "cancelled");
      assert.equal((await reminderOf(id)).status, "no_reply_cancelled");
    }
    assert.match(outbox.at(-1)!.text, /braku potwierdzenia/);

    // Booked at 17:30 for tomorrow: the reminder goes at once, but half an hour is no fair time to answer.
    const late = await visit(at(1, "12:00"), "600100202");
    assert.equal((await remindersTick(db, send, at(0, "17:30"))).sent, 1);
    assert.equal((await remindersTick(db, send, at(0, "18:00"))).cancelled, 0);
    // Booked for later today: no day before at all. Both stay and reach reception 2 h before the visit.
    const today = await visit(at(0, "16:00"), "600100203");
    await remindersTick(db, send, at(0, "11:00"));
    await remindersTick(db, send, at(0, "14:05"));
    assert.equal(await statusOf(today), "booked");
    assert.equal((await reminderOf(today)).status, "no_reply");
    await remindersTick(db, send, at(1, "10:05"));
    assert.equal(await statusOf(late), "booked");
    assert.equal((await reminderOf(late)).status, "no_reply");
  });

  test("brak odpowiedzi, cancel: never at night", async () => {
    await settings({ noReply: "cancel" });
    await db.query("UPDATE sms_reminder_settings SET window_end = '18:30'");
    const id = await visit(at(1, "12:00"));
    await remindersTick(db, send, NOW);
    // The loop missed 18:00-18:30 (server down): it waits for the morning, 4 h before the visit is still fair.
    assert.equal((await remindersTick(db, send, at(0, "21:00"))).cancelled, 0);
    assert.equal(await statusOf(id), "booked");
    assert.equal((await remindersTick(db, send, at(1, "08:00"))).cancelled, 1);
  });

  test("settings: admins change them, reception reads, doctors see nothing", async () => {
    const body = { enabled: true, remindAt: "09:00", cancelAt: "17:30", windowStart: "08:30", windowEnd: "19:00", noReply: "cancel" };
    assert.equal((await call("PUT", "/api/sms-reminders/settings", "recepcja", body)).status, 403);
    assert.equal((await call("GET", "/api/sms-reminders", "lekarz")).status, 403);
    assert.equal((await call("GET", "/api/sms-reminders/count", "lekarz")).status, 403);
    // Hygienists have reception's rights: they work the reminders list, but do not change the settings.
    assert.equal((await call("GET", "/api/sms-reminders", "higienistka")).status, 200);
    assert.equal((await call("PUT", "/api/sms-reminders/settings", "higienistka", body)).status, 403);
    const saved = await call("PUT", "/api/sms-reminders/settings", "admin", body);
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body, { ...body, testPhones: [] });
    assert.equal((await call("PUT", "/api/sms-reminders/settings", "admin", { ...body, windowEnd: "08:00" })).status, 400);
    assert.equal((await call("PUT", "/api/sms-reminders/settings", "admin", { ...body, cancelAt: "08:45" })).status, 400, "cancel before the reminder");
    assert.equal((await call("PUT", "/api/sms-reminders/settings", "admin", { ...body, remindAt: "08:00" })).status, 400, "outside the sending hours");
    assert.equal((await call("PUT", "/api/sms-reminders/settings", "admin", { ...body, cancelAt: "19:00" })).status, 400, "outside the sending hours");
    const read = await call("GET", "/api/sms-reminders", "recepcja");
    assert.deepEqual(read.body.settings, { ...body, testPhones: [] });
    const test = await call("PUT", "/api/sms-reminders/settings", "admin", { ...body, testPhones: ["501 655 027"] });
    assert.deepEqual(test.body.testPhones, ["+48501655027"]);
    assert.equal((await call("PUT", "/api/sms-reminders/settings", "admin", { ...body, testPhones: ["abc"] })).status, 400);
    assert.deepEqual((await call("PUT", "/api/sms-reminders/settings", "admin", body)).body.testPhones, ["+48501655027"], "left out: kept");
    assert.deepEqual(read.body.gateway, { sending: true, receiving: false });
  });

  test("texts: admins change the wording, reminders and answers use it, a reset brings back the default", async () => {
    const reminder = "Przypominamy: {data} {godzina}, {placówka}. Odpisz TAK lub NIE.";
    assert.equal((await call("PUT", "/api/sms-texts", "recepcja", { texts: { reminder } })).status, 403);
    const typo = await call("PUT", "/api/sms-texts", "admin", { texts: { confirmed: "Do zobaczenia {godz}" } });
    assert.equal(typo.status, 400);
    assert.match(typo.body.error, /\{godz\}/);
    const saved = await call("PUT", "/api/sms-texts", "admin", { texts: { reminder, confirmed: "Dziękujemy, do zobaczenia {data}!" } });
    assert.equal(saved.status, 200);

    const read = await call("GET", "/api/sms-reminders", "recepcja");
    const entry = read.body.texts.find((t: { key: string }) => t.key === "reminder");
    assert.equal(entry.body, reminder);
    assert.equal(entry.default, SMS_TEXT_DEFAULTS.reminder);
    assert.match(read.body.preview, /^Przypominamy: /);

    await visit(hours(22));
    await remindersTick(db, send, NOW);
    const site = (await db.query("SELECT name FROM sites WHERE id = 'turek'")).rows[0].name;
    assert.equal(outbox[0].text, renderSmsText(reminder, { startsAt: hours(22), site }));
    await handleIncomingSms(db, send, { from: "+48600100200", text: "TAK" }, NOW);
    assert.equal(outbox[1].text, renderSmsText("Dziękujemy, do zobaczenia {data}!", { startsAt: hours(22) }));

    await call("PUT", "/api/sms-texts", "admin", { texts: { reminder: "", confirmed: SMS_TEXT_DEFAULTS.confirmed } });
    assert.equal((await db.query("SELECT count(*)::int AS n FROM sms_texts")).rows[0].n, 0, "empty or default: back to the default");
  });

  test("łączność: every text sent and every answer, per patient and for everyone", async () => {
    const id = await visit(hours(22));
    const patientId = (await db.query("SELECT patient_id FROM appointments WHERE id = $1", [id])).rows[0].patient_id;
    const other = await visit(hours(21), "600100201");
    gatewayUp = true;
    await remindersTick(db, send, NOW);
    await handleIncomingSms(db, send, { from: "+48600100200", text: "Tak, dziękuję" }, hours(0.5));
    await handleIncomingSms(db, send, { from: "+48600100200", text: "Do zobaczenia" }, hours(0.6));

    // One patient's texts: anyone with the card open. Everyone's: the front desk (reception, hygienists, admins).
    assert.equal((await call("GET", `/api/sms-log?patient=${patientId}`, "lekarz")).status, 200);
    assert.equal((await call("GET", "/api/sms-log", "lekarz")).status, 403);
    assert.equal((await call("GET", "/api/sms-log", "higienistka")).status, 200);
    const mine = await call("GET", `/api/sms-log?patient=${patientId}`, "recepcja");
    assert.equal(mine.status, 200);
    assert.deepEqual(
      mine.body.map((m: { direction: string; kind: string | null; body: string }) => [m.direction, m.kind ?? m.body]),
      [
        ["in", "Do zobaczenia"],
        ["out", "confirmed"],
        ["in", "Tak, dziękuję"],
        ["out", "reminder"],
      ],
      "newest first; a thank-you after TAK gets no \"nie rozpoznaliśmy\" text back",
    );
    assert.equal(mine.body[3].body, reminderText(hours(22), "keep", undefined, "Turek", "690649589"));
    assert.equal(mine.body[3].sent, true);
    assert.equal(mine.body[3].appointmentId, id);

    const all = await call("GET", "/api/sms-log", "recepcja");
    assert.equal(all.body.filter((m: { direction: string }) => m.direction === "out").length, 3, "two reminders and one confirmation");
    assert.ok(all.body.some((m: { appointmentId: number; patientName: string }) => m.appointmentId === other && m.patientName === "Jan Kowalski"));

    // A send that fails is kept too, with the reason.
    gatewayUp = false;
    await visit(hours(23), "600100202");
    await remindersTick(db, send, NOW);
    const failed = (await call("GET", "/api/sms-log", "recepcja")).body.find((m: { sent: boolean | null }) => m.sent === false);
    assert.equal(failed.reason, "brak połączenia z bramką SMS");
  });

  test("a text of reception's own wording: sent to the patient's number and kept in Łączność with who sent it", async () => {
    const id = await visit(hours(30), "600 100 200");
    const patientId = (await db.query("SELECT patient_id FROM appointments WHERE id = $1", [id])).rows[0].patient_id;
    const text = "DentaPlus+: z powodu choroby lekarza prosimy o kontakt w sprawie nowego terminu.";
    assert.equal((await call("POST", `/api/patients/${patientId}/sms`, "recepcja", { text: "   " })).status, 400);
    const sent = await call("POST", `/api/patients/${patientId}/sms`, "recepcja", { text });
    assert.equal(sent.status, 200);
    assert.deepEqual(outbox, [{ to: "+48600100200", text }]);
    assert.equal(fromSites.at(-1), "turek", "from the clinic of the patient's visit");

    // A text not about one visit goes out of the clinic of the patient's next visit, whatever is booked later
    // and whatever happened before; a cancelled visit does not count.
    const staffId = (await db.query<{ id: number }>("INSERT INTO staff (name) VALUES ('Dr Lis') RETURNING id")).rows[0].id;
    const add = (site: string, at: Date, status = "booked") =>
      db.query("INSERT INTO appointments (site_id, staff_id, patient_id, starts_at, ends_at, status) VALUES ($1, $2, $3, $4, $5, $6)", [
        site, staffId, patientId, at, new Date(at.getTime() + 30 * 60_000), status,
      ]);
    await add("poddebice", hours(-48));
    await add("poddebice", hours(26), "cancelled");
    await call("POST", `/api/patients/${patientId}/sms`, "recepcja", { text: "Kolejna" });
    assert.equal(fromSites.at(-1), "turek", "the next visit is in Turek");
    await add("poddebice", hours(27));
    await call("POST", `/api/patients/${patientId}/sms`, "recepcja", { text: "Jeszcze jedna" });
    assert.equal(fromSites.at(-1), "poddebice", "the next visit is now in Poddębice, though Turek's is later");
    // "Wyślij z numeru": reception picks the clinic.
    assert.equal((await call("POST", `/api/patients/${patientId}/sms`, "recepcja", { text: "Z Turku", siteId: "turek" })).status, 200);
    assert.equal(fromSites.at(-1), "turek");
    assert.equal((await call("POST", `/api/patients/${patientId}/sms`, "recepcja", { text: "X", siteId: "nigdzie" })).status, 400);
    outbox.splice(1);

    gatewayUp = false;
    const failed = await call("POST", `/api/patients/${patientId}/sms`, "recepcja", { text: "Druga wiadomość" });
    assert.equal(failed.status, 502);
    assert.match(failed.body.error, /brak połączenia/);

    const log = (await call("GET", `/api/sms-log?patient=${patientId}`, "recepcja")).body;
    assert.deepEqual(
      log.map((m: { kind: string; sent: boolean; userName: string }) => [m.kind, m.sent, m.userName]),
      [
        ["custom", false, "Recepcja"],
        ["custom", true, "Recepcja"],
        ["custom", true, "Recepcja"],
        ["custom", true, "Recepcja"],
        ["custom", true, "Recepcja"],
      ],
    );
    const audit = (await db.query("SELECT changes FROM audit_log WHERE action = 'patient.sms' ORDER BY id DESC LIMIT 1")).rows[0].changes;
    assert.doesNotMatch(JSON.stringify(audit), /Druga/, "no message text in the change log");

    // A doctor (or hygienist) texts a patient too, as the clinic asked.
    gatewayUp = true;
    assert.equal((await call("POST", `/api/patients/${patientId}/sms`, "lekarz", { text: "Proszę o kontakt." })).status, 200);

    const nophone = await visit(hours(31), null);
    const nophonePatient = (await db.query("SELECT patient_id FROM appointments WHERE id = $1", [nophone])).rows[0].patient_id;
    assert.equal((await call("POST", `/api/patients/${nophonePatient}/sms`, "recepcja", { text })).status, 400);
  });

  test("the calendar shows each visit's reminder state", async () => {
    const id = await visit(hours(20));
    await remindersTick(db, send, NOW);
    await handleIncomingSms(db, send, { from: "+48600100200", text: "tak" }, hours(1));
    const res = await call("GET", `/api/appointments?site=turek&from=${hours(-1).toISOString()}&to=${hours(30).toISOString()}`, "recepcja");
    assert.equal(res.status, 200);
    assert.equal(res.body.find((a: { id: number }) => a.id === id).smsReminder, "confirmed");
  });
});
