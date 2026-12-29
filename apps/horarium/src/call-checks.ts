// A caller asked the reception bot to cancel a visit, and the call ended before they confirmed it (they hung up
// after saying it, or the line dropped). reception-api reads the transcript after the call and asks here
// (POST /api/bot/call-check, in bot.ts). When the caller's number has exactly one upcoming visit, the patient
// gets an SMS asking whether it is still on, in the reminders' convention: TAK keeps it, NIE cancels it.
// Anything else (several visits, none, "bez SMS", a failed SMS, a wish to move rather than cancel) goes to
// reception at once as an urgent callback request. An unclear answer goes to reception too, and so does no
// answer by the deadline: no answer never cancels a visit.
import { callerVisits, NAME_MAX, PREFERRED_MAX, slotLabel, type CallerVisit } from "./bot.js";
import { audit, type Db } from "./db.js";
import { cancelledText, confirmedText, loadReminderSettings, loadSmsTexts, parseReply, sendLogged } from "./reminders.js";
import { renderSmsText } from "./sms-texts.js";
import type { SendSms } from "./sms.js";

const MINUTE = 60_000;
/** Reception hears of an unanswered SMS this long after it went out ... */
export const NO_REPLY_AFTER_MINUTES = 120;
/** ... or this long before the visit, whichever comes first ... */
export const BEFORE_VISIT_MINUTES = 120;
/** ... but never sooner than this after the SMS: the patient gets a moment to answer. */
export const MIN_WAIT_MINUTES = 15;

export type CallAsk = "cancel" | "move";

const SLOTS = {
  cancel: "Chciał(a) odwołać wizytę, nie odwołano. Oddzwonić",
  move: "Chciał(a) przełożyć wizytę, bez zgłoszenia. Oddzwonić",
  noReply: "Brak odpowiedzi na SMS, czy odwołać wizytę",
  unclear: "Niejasna odpowiedź na SMS, czy odwołać wizytę",
} as const;
export const CALL_NAME = "Rozmowa z botem";

function oneLine(value: string, max: number): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** An urgent callback request on "Od bota", without a visit of its own (dismissing it must not cancel anything). */
async function callbackRequest(
  db: Pick<Db, "query">,
  r: { siteId: string; phone: string; preferred: string; name?: string | null; patientId?: number | null; callId?: string | null },
): Promise<number> {
  // Without a visit: the caller's card, when exactly one card has this number.
  let patientId = r.patientId ?? null;
  if (r.patientId === undefined) {
    const cards = await db.query<{ id: number }>("SELECT id FROM patients WHERE phone = $1 AND merged_into_id IS NULL LIMIT 2", [r.phone]);
    patientId = cards.rows.length === 1 ? cards.rows[0].id : null;
  }
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO bot_requests (site_id, category, urgent, returning_patient, name, phone, preferred, patient_id, call_id)
     VALUES ($1, 'callback', true, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [r.siteId, patientId !== null ? true : null, oneLine(r.name ?? CALL_NAME, NAME_MAX), r.phone, oneLine(r.preferred, PREFERRED_MAX), patientId, r.callId ?? null],
  );
  await audit(db, null, "bot_request.create", "bot_request", rows[0].id, { siteId: r.siteId, category: "callback", urgent: true, knownPatient: patientId !== null });
  return rows[0].id;
}

const label = (v: { start: number; staff: string }) => `${slotLabel(v.start)}, ${v.staff}`;

export type CallCheckResult = { action: "sms"; checkId: number } | { action: "request"; number: number } | { action: "duplicate" };

/**
 * What to do about a call that left a wish to cancel or move a visit undone. `phone` is normalized (E.164).
 * A call already dealt with (the webhook sent again) is not dealt with twice.
 */
export async function startCallCheck(
  db: Pick<Db, "query">,
  send: SendSms | undefined,
  input: { siteId: string; phone: string; ask: CallAsk; callId?: string | null },
  now = new Date(),
): Promise<CallCheckResult> {
  const callId = input.callId ?? null;
  if (callId) {
    const seen = await db.query(
      "SELECT 1 FROM call_checks WHERE call_id = $1 UNION ALL SELECT 1 FROM bot_requests WHERE call_id = $1 AND category = 'callback' AND name = $2",
      [callId, CALL_NAME],
    );
    if (seen.rowCount) return { action: "duplicate" };
  }
  const visits = (await callerVisits(db, input.phone, null)).filter((v) => v.status !== "tentative");
  const visit = visits.length === 1 ? visits[0] : null;
  const fallback = async (preferred: string, v: CallerVisit | null = visit) =>
    ({
      action: "request",
      number: await callbackRequest(db, {
        siteId: v?.siteId ?? input.siteId,
        phone: input.phone,
        preferred: v ? `${preferred}: ${label(v)}` : preferred,
        name: v?.name,
        patientId: v ? v.patientId : undefined,
        callId,
      }),
    }) as const;

  if (input.ask === "move" || !visit || !send) return fallback(SLOTS[input.ask]);
  const settings = await loadReminderSettings(db);
  const { rows } = await db.query<{ no_sms: boolean; site_name: string; site_phone: string | null }>(
    `SELECT a.no_sms, s.name AS site_name, s.phone AS site_phone FROM appointments a JOIN sites s ON s.id = a.site_id WHERE a.id = $1`,
    [visit.id],
  );
  const testOnly = settings.testPhones.length > 0 && !settings.testPhones.includes(input.phone);
  if (!rows.length || rows[0].no_sms || testOnly) return fallback(SLOTS.cancel);
  // One question per visit at a time: a second call about it goes to reception.
  const open = await db.query("SELECT 1 FROM call_checks WHERE appointment_id = $1 AND status = 'sent'", [visit.id]);
  if (open.rowCount) return fallback(SLOTS.cancel);

  const texts = await loadSmsTexts(db);
  const text = renderSmsText(texts.callCheck, { startsAt: new Date(visit.start), site: rows[0].site_name, phone: rows[0].site_phone ?? "" });
  let sent = false;
  try {
    sent = (await sendLogged(db, send, input.phone, text, { kind: "callCheck", appointmentId: visit.id, now })).sent;
  } catch {
    sent = false;
  }
  if (!sent) return fallback(SLOTS.cancel);
  const check = await db.query<{ id: number }>(
    `INSERT INTO call_checks (appointment_id, starts_at, phone, call_id, status, sent_at, updated_at)
     VALUES ($1, $2, $3, $4, 'sent', $5, $5) RETURNING id`,
    [visit.id, new Date(visit.start), input.phone, callId, now],
  );
  await audit(db, null, "call_check.create", "call_check", check.rows[0].id, { appointmentId: visit.id });
  return { action: "sms", checkId: check.rows[0].id };
}

interface OpenCheck {
  id: number;
  appointment_id: number;
  starts_at: Date;
  site_id: string;
  patient_id: number | null;
  name: string | null;
  staff: string;
  call_id: string | null;
}

/** The open question for this number whose visit is still on at the time asked, if any (the newest). */
async function openCheck(db: Pick<Db, "query">, phone: string, now: Date): Promise<OpenCheck | null> {
  const { rows } = await db.query<OpenCheck>(
    `SELECT c.id, c.appointment_id, c.starts_at, a.site_id, a.patient_id, c.call_id, st.name AS staff,
            p.first_name || ' ' || p.last_name AS name
       FROM call_checks c
       JOIN appointments a ON a.id = c.appointment_id AND a.starts_at = c.starts_at
       JOIN staff st ON st.id = a.staff_id
       LEFT JOIN patients p ON p.id = a.patient_id
      WHERE c.phone = $1 AND c.status = 'sent' AND a.status IN ('booked', 'confirmed') AND a.starts_at > $2
      ORDER BY c.sent_at DESC
      LIMIT 1`,
    [phone, now],
  );
  return rows[0] ?? null;
}

/**
 * A text from a number with an open question: TAK keeps (and confirms) the visit, NIE cancels it, anything else
 * goes to reception. Returns the inbox outcome, or null when there is no open question (the reminders take it).
 */
export async function answerCallCheck(
  db: Pick<Db, "query">,
  send: SendSms,
  phone: string,
  body: string,
  now: Date,
): Promise<"confirmed" | "cancelled" | "unclear" | null> {
  const check = await openCheck(db, phone, now);
  if (!check) return null;
  const answer = parseReply(body);
  const texts = await loadSmsTexts(db);
  const status = answer === "yes" ? "kept" : answer === "no" ? "cancelled" : "unclear";
  await db.query("UPDATE call_checks SET status = $2, replied_at = $3, updated_at = $3 WHERE id = $1", [check.id, status, now]);
  if (answer === "yes") {
    const confirmed = await db.query("UPDATE appointments SET status = 'confirmed', updated_at = now() WHERE id = $1 AND status = 'booked'", [check.appointment_id]);
    if (confirmed.rowCount) await audit(db, null, "appointment.update", "appointment", check.appointment_id, { status: "confirmed", via: "sms", why: "call_check" });
    // The visit's own reminder, if it waits for an answer, has its answer too.
    await db.query(
      "UPDATE sms_reminders SET status = 'confirmed', replied_at = $3, updated_at = $3 WHERE appointment_id = $1 AND starts_at = $2 AND status IN ('sent', 'unclear', 'no_reply')",
      [check.appointment_id, check.starts_at, now],
    );
    await sendLogged(db, send, phone, confirmedText(check.starts_at, texts), { kind: "confirmed", appointmentId: check.appointment_id, now });
    return "confirmed";
  }
  if (answer === "no") {
    await db.query("UPDATE appointments SET status = 'cancelled', updated_at = now() WHERE id = $1", [check.appointment_id]);
    await audit(db, null, "appointment.update", "appointment", check.appointment_id, {
      fields: ["status"],
      status: "cancelled",
      after: { status: "cancelled" },
      via: "sms",
      why: "call_check",
    });
    await db.query(
      "UPDATE sms_reminders SET status = 'cancelled', replied_at = $3, updated_at = $3 WHERE appointment_id = $1 AND starts_at = $2",
      [check.appointment_id, check.starts_at, now],
    );
    await sendLogged(db, send, phone, cancelledText(check.starts_at, texts), { kind: "cancelled", appointmentId: check.appointment_id, now });
    // Reception learns the time is free, as when the bot cancels (urgent when the visit is within a day).
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO bot_requests (site_id, category, urgent, returning_patient, name, phone, preferred, patient_id, call_id)
       VALUES ($1, 'other', $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        check.site_id,
        check.starts_at.getTime() - now.getTime() < 24 * 60 * MINUTE,
        check.patient_id !== null ? true : null,
        oneLine(check.name ?? "Pacjent", NAME_MAX),
        phone,
        oneLine(`Odwołał(a) wizytę SMS-em: ${slotLabel(check.starts_at.getTime())}, ${check.staff}`, PREFERRED_MAX),
        check.patient_id,
        check.call_id,
      ],
    );
    await audit(db, null, "bot_request.create", "bot_request", rows[0].id, { siteId: check.site_id, category: "other", cancelledAppointmentId: check.appointment_id });
    return "cancelled";
  }
  const number = await callbackRequest(db, {
    siteId: check.site_id,
    phone,
    preferred: `${SLOTS.unclear}: ${slotLabel(check.starts_at.getTime())}`,
    name: check.name,
    patientId: check.patient_id,
    callId: check.call_id,
  });
  await db.query("UPDATE call_checks SET bot_request_id = $2 WHERE id = $1", [check.id, number]);
  return "unclear";
}

/**
 * Questions nobody answered by their deadline: reception gets an urgent callback request and the visit stays.
 * A visit cancelled, moved or already begun in the meantime just closes its question.
 */
export async function callChecksTick(db: Pick<Db, "query">, now = new Date()): Promise<{ noReply: number; closed: number }> {
  const closed = await db.query(
    `UPDATE call_checks c SET status = 'closed', updated_at = $1
       FROM appointments a
      WHERE a.id = c.appointment_id AND c.status = 'sent'
        AND (a.starts_at <> c.starts_at OR a.status NOT IN ('booked', 'confirmed') OR a.starts_at <= $1)`,
    [now],
  );
  const { rows } = await db.query<OpenCheck & { phone: string }>(
    `SELECT c.id, c.appointment_id, c.starts_at, c.phone, a.site_id, a.patient_id, c.call_id, st.name AS staff,
            p.first_name || ' ' || p.last_name AS name
       FROM call_checks c
       JOIN appointments a ON a.id = c.appointment_id
       JOIN staff st ON st.id = a.staff_id
       LEFT JOIN patients p ON p.id = a.patient_id
      WHERE c.status = 'sent'
        AND $1 >= greatest(c.sent_at + make_interval(mins => $2),
                           least(c.sent_at + make_interval(mins => $3), c.starts_at - make_interval(mins => $4)))`,
    [now, MIN_WAIT_MINUTES, NO_REPLY_AFTER_MINUTES, BEFORE_VISIT_MINUTES],
  );
  for (const c of rows) {
    // Claimed first, so two passes never make two requests.
    const claimed = await db.query("UPDATE call_checks SET status = 'no_reply', updated_at = $2 WHERE id = $1 AND status = 'sent'", [c.id, now]);
    if (!claimed.rowCount) continue;
    const number = await callbackRequest(db, {
      siteId: c.site_id,
      phone: c.phone,
      preferred: `${SLOTS.noReply}: ${slotLabel(c.starts_at.getTime())}`,
      name: c.name,
      patientId: c.patient_id,
      callId: c.call_id,
    });
    await db.query("UPDATE call_checks SET bot_request_id = $2 WHERE id = $1", [c.id, number]);
  }
  return { noReply: rows.length, closed: closed.rowCount ?? 0 };
}
