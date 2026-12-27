// SMS visit reminders. The day before a visit, at a set hour (08:00), the patient gets a text; an answer
// of TAK confirms the visit, NIE cancels it, and the clinic chooses what happens when nobody has answered
// by a second set hour that day (18:00, "brak odpowiedzi").
// A loop in the server (every few minutes) sends what is due; the gateway listener hands answers to
// `handleIncomingSms`. Logs never carry phone numbers or message text.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { audit, type Db } from "./db.js";
import { answerCallCheck, callChecksTick } from "./call-checks.js";
import { mayHaveGone, STUCK_MINUTES, textSite, type PatientTexts, type TextMeta } from "./patient-texts.js";
import { normalizePhone } from "./phone.js";
import { GATEWAY_TIMEOUT, movedVisitText, type IncomingSms, type SendSms } from "./sms.js";
import {
  renderSmsText,
  SMS_TEXT_DEFAULTS,
  SMS_TEXT_INFO,
  SMS_TEXT_KEYS,
  SMS_TEXT_MAX,
  unknownSmsVars,
  type SmsTextKey,
  type SmsTexts,
} from "./sms-texts.js";

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

export type NoReplyPolicy = "keep" | "cancel";

export interface ReminderSettings {
  enabled: boolean;
  /** Clinic-local time, the day before the visit, from which the reminder goes out ("08:00"). */
  remindAt: string;
  /** Clinic-local time, the day before the visit, when an unanswered reminder counts as "brak odpowiedzi" ("18:00"). */
  cancelAt: string;
  windowStart: string;
  windowEnd: string;
  noReply: NoReplyPolicy;
  /** Test mode: when not empty, reminders go only to these numbers (E.164); other visits wait untouched. */
  testPhones: string[];
}

export type ReminderStatus =
  | "sending"
  | "sent"
  | "failed"
  | "confirmed"
  | "cancelled"
  | "unclear"
  | "no_reply"
  | "no_reply_cancelled";

/** A failed send is tried again this many times in all, at least this long apart. */
const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MINUTES = 15;
/** A visit closer than this is never cancelled for lack of an answer: too short a notice. */
const MIN_CANCEL_NOTICE_MS = 2 * 3_600_000;
/**
 * A reminder sent later than this before the "brak odpowiedzi" hour (a visit booked late in the day) is
 * never cancelled for lack of an answer: the patient had no fair time to reply. Reception sees it instead.
 */
const MIN_REPLY_MINUTES = 60;
const BATCH = 50;
/**
 * No SMS about a visit goes out in the first minutes after reception books it (appointments.sms_hold_until):
 * a visit booked by mistake and deleted at once never reaches the patient.
 */
export const SMS_HOLD_MINUTES = 15;

const CLINIC_TZ = "Europe/Warsaw";
const clockFmt = new Intl.DateTimeFormat("en-GB", { timeZone: CLINIC_TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

// The texts themselves live in sms-texts.ts; `texts` is what the clinic set (defaults where it did not).
export function reminderText(
  startsAt: Date,
  noReply: NoReplyPolicy = "cancel",
  texts: SmsTexts = SMS_TEXT_DEFAULTS,
  site = "",
  phone = "",
  replyBy = "",
): string {
  return renderSmsText(texts.reminder, { startsAt, noReply, site, phone, replyBy });
}
export function confirmedText(startsAt: Date, texts: SmsTexts = SMS_TEXT_DEFAULTS): string {
  return renderSmsText(texts.confirmed, { startsAt });
}
export function cancelledText(startsAt: Date, texts: SmsTexts = SMS_TEXT_DEFAULTS): string {
  return renderSmsText(texts.cancelled, { startsAt });
}
export function noReplyCancelledText(startsAt: Date, texts: SmsTexts = SMS_TEXT_DEFAULTS): string {
  return renderSmsText(texts.noReplyCancelled, { startsAt });
}
export function unclearText(texts: SmsTexts = SMS_TEXT_DEFAULTS): string {
  return renderSmsText(texts.unclear);
}
export function severalVisitsText(texts: SmsTexts = SMS_TEXT_DEFAULTS): string {
  return renderSmsText(texts.severalVisits);
}

/** Every text as the clinic set it, with the default for any it has not changed. */
export async function loadSmsTexts(db: Pick<Db, "query">): Promise<SmsTexts> {
  const { rows } = await db.query<{ key: SmsTextKey; body: string }>("SELECT key, body FROM sms_texts");
  const texts = { ...SMS_TEXT_DEFAULTS };
  for (const r of rows) if (r.key in texts) texts[r.key] = r.body;
  return texts;
}

const YES = new Set(["tak", "t", "ok", "okej", "potwierdzam", "bede", "przyjde", "yes"]);
const NO = new Set(["nie", "n", "odwoluje", "rezygnuje"]);
/** Words that may follow the answer without changing it ("Tak, dziękuję", "Nie, pozdrawiam"). */
const FILLER = new Set([
  "dziekuje", "dziekujemy", "dzieki", "pozdrawiam", "pozdrawiamy", "potwierdzam", "bede", "przyjde", "odwoluje",
  "rezygnuje", "prosze", "oczywiscie", "jasne", "wizyte", "wizyta", "na", "pewno", "z", "gory", "bardzo", "tak", "ok",
]);

/**
 * What a patient's answer says: "yes", "no", or null when it is not a clear TAK or NIE (then reception
 * reads it). Strict on purpose: "nie wiem, czy zdążę" must not cancel a visit.
 */
export function parseReply(text: string): "yes" | "no" | null {
  const words = text
    .toLowerCase()
    .replace(/ł/g, "l")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  // "No" opens a Polish answer like "well" does ("No tak"), so it never cancels: only a yes after it counts.
  const hedged = words[0] === "no";
  if (hedged) words.shift();
  if (!words.length) return null;
  const [first, ...rest] = words;
  const answer = YES.has(first) ? "yes" : NO.has(first) ? "no" : null;
  if (!answer || (hedged && answer === "no")) return null;
  if (!rest.every((w) => FILLER.has(w))) return null;
  if (answer === "no" && rest.some((w) => YES.has(w) && w !== "tak")) return null;
  if (answer === "yes" && rest.some((w) => NO.has(w))) return null;
  return answer;
}

/** Minutes since clinic-local midnight. */
function clinicMinutes(at: Date): number {
  const [h, m] = clockFmt.format(at).split(":").map(Number);
  return h * 60 + m;
}
const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};
export function inSendingHours(settings: Pick<ReminderSettings, "windowStart" | "windowEnd">, at: Date): boolean {
  const now = clinicMinutes(at);
  return now >= toMinutes(settings.windowStart) && now < toMinutes(settings.windowEnd);
}

const hhmm = (value: string) => value.slice(0, 5);

export async function loadReminderSettings(db: Pick<Db, "query">): Promise<ReminderSettings> {
  const { rows } = await db.query("SELECT * FROM sms_reminder_settings WHERE id");
  const r = rows[0];
  return {
    enabled: r.enabled,
    remindAt: hhmm(r.remind_at),
    cancelAt: hhmm(r.cancel_at),
    windowStart: hhmm(r.window_start),
    windowEnd: hhmm(r.window_end),
    noReply: r.no_reply,
    testPhones: r.test_phones ?? [],
  };
}

/**
 * Sends a text and keeps it in sms_outbox, sent or not, for the patient's "Łączność" view. The patient
 * comes from the visit when not given. Waits for the gateway: texts a person is waiting for go through
 * patient-texts.ts instead.
 */
export async function sendLogged(
  db: Pick<Db, "query">,
  send: SendSms,
  to: string,
  text: string,
  meta: TextMeta & { now?: Date },
): Promise<Awaited<ReturnType<SendSms>>> {
  const siteId = await textSite(db, meta);
  const result = await send(to, text, { siteId });
  await db.query(
    `INSERT INTO sms_outbox (phone, body, kind, sent, reason, appointment_id, patient_id, user_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6::int, coalesce($7::int, (SELECT patient_id FROM appointments WHERE id = $6::int)), $8, coalesce($9, now()))`,
    [to, text, meta.kind, result.sent, result.sent ? null : (result.reason ?? null), meta.appointmentId ?? null, meta.patientId ?? null, meta.userId ?? null, meta.now ?? null],
  );
  return result;
}

/** Texts as before patient-texts.ts, unless SMS_BACKGROUND=on: every request waits for the gateway to the end. */
export function waitingTexts(db: Db, send: SendSms): PatientTexts {
  return {
    async send({ to, text, onResult, stillWanted: _, ...meta }) {
      const result = await sendLogged(db, send, to, text, meta);
      await onResult?.(result);
      return result.sent ? { state: "sent" } : { state: "failed", reason: result.reason };
    },
    close: async () => {},
  };
}

/** SQL: `clock` (a time parameter) on the clinic-local day before the visit `startsAt`, as a timestamptz. */
const dayBeforeAt = (startsAt: string, clock: string) =>
  `((((${startsAt}) AT TIME ZONE '${CLINIC_TZ}')::date - 1 + ${clock}::time) AT TIME ZONE '${CLINIC_TZ}')`;

/**
 * Booking confirmations ("Wyślij SMS" when reception confirms a visit from the bot) whose SMS_HOLD_MINUTES
 * have passed: sent if the visit is still booked, still a patient's and not marked "bez SMS"; dropped if it
 * was deleted, cancelled or switched to "bez SMS" in the meantime. Each one is claimed before sending, so it
 * goes out once even if two passes overlap. Returns how many were sent and dropped.
 */
export async function heldSmsTick(db: Db, send: SendSms, now = new Date()): Promise<{ sent: number; dropped: number }> {
  const result = { sent: 0, dropped: 0 };
  const { rows: due } = await db.query<{ id: number }>(
    `SELECT id FROM appointments WHERE booked_sms_by IS NOT NULL AND sms_hold_until <= $1 ORDER BY sms_hold_until LIMIT ${BATCH}`,
    [now],
  );
  if (!due.length) return result;
  const texts = await loadSmsTexts(db);
  for (const { id } of due) {
    const { rows: claimed } = await db.query(
      `WITH c AS (SELECT id, booked_sms_by FROM appointments WHERE id = $1 AND booked_sms_by IS NOT NULL FOR UPDATE)
       UPDATE appointments a SET booked_sms_by = NULL FROM c WHERE a.id = c.id RETURNING c.booked_sms_by AS user_id`,
      [id],
    );
    if (!claimed[0]) continue;
    const userId: number | null = claimed[0].user_id;
    const { rows } = await db.query(
      `SELECT a.status, a.no_sms, a.starts_at, a.patient_id, p.phone, s.name AS site_name, s.phone AS site_phone
         FROM appointments a JOIN sites s ON s.id = a.site_id LEFT JOIN patients p ON p.id = a.patient_id
        WHERE a.id = $1`,
      [id],
    );
    const v = rows[0];
    const phone = v?.phone ? normalizePhone(v.phone) : null;
    const drop = !v || !["booked", "confirmed"].includes(v.status) ? "wizyta usunięta lub odwołana przed wysłaniem"
      : v.no_sms ? "wizyta oznaczona „Bez SMS” przed wysłaniem"
      : !v.patient_id ? "to nie jest wizyta pacjenta"
      : !v.phone ? "pacjent nie ma numeru telefonu"
      : !phone ? "nieprawidłowy numer telefonu pacjenta"
      : null;
    if (drop) {
      result.dropped++;
      await audit(db, userId, "appointment.notify", "appointment", id, { channel: "sms", sent: false, reason: drop, held: true });
      continue;
    }
    const text = movedVisitText(v.starts_at, v.site_name, texts.booked, v.site_phone ?? "");
    const outcome = await sendLogged(db, send, phone!, text, { kind: "booked", appointmentId: id, patientId: v.patient_id, userId, now });
    if (outcome.sent) result.sent++;
    else result.dropped++;
    await audit(db, userId, "appointment.notify", "appointment", id, { channel: "sms", sent: outcome.sent, reason: outcome.reason, held: true });
  }
  return result;
}

export interface TickResult {
  sent: number;
  failed: number;
  noReply: number;
  cancelled: number;
}

/**
 * One pass of the reminder loop: sends the reminders that are due (during sending hours), then applies
 * the "brak odpowiedzi" rule to reminders nobody answered. Safe to run from one process at a time.
 */
export async function remindersTick(db: Db, send: SendSms, now = new Date()): Promise<TickResult> {
  const result: TickResult = { sent: 0, failed: 0, noReply: 0, cancelled: 0 };
  const settings = await loadReminderSettings(db);
  if (!settings.enabled) return result;
  const daytime = inSendingHours(settings, now);
  const texts = await loadSmsTexts(db);

  if (daytime) {
    // Due: a booked (not yet confirmed) patient visit from `remindAt` the day before it (a visit booked
    // later than that, also for the same day, gets its reminder right away), far enough ahead to answer,
    // of a patient without "brak przypomnienia", not marked "bez SMS" on the visit itself, booked more than
    // SMS_HOLD_MINUTES ago (a visit deleted in that time never gets one),
    // with no reminder for this start time yet, or one whose send failed and may be retried.
    const { rows: due } = await db.query(
      `SELECT a.id, a.starts_at, p.phone, s.name AS site_name, s.phone AS site_phone
         FROM appointments a
         JOIN patients p ON p.id = a.patient_id
         JOIN sites s ON s.id = a.site_id
         LEFT JOIN sms_reminders r ON r.appointment_id = a.id AND r.starts_at = a.starts_at
        WHERE a.status = 'booked' AND a.kind = 'visit' AND coalesce(p.phone, '') <> '' AND NOT p.no_reminders AND NOT a.no_sms
          AND (a.sms_hold_until IS NULL OR a.sms_hold_until <= $1)
          AND a.starts_at > $1::timestamptz + interval '2 hours'
          AND $1::timestamptz >= ${dayBeforeAt("a.starts_at", "$2")}
          AND (r.id IS NULL OR (r.status = 'failed' AND r.attempts < $3
                                AND r.updated_at < $1::timestamptz - make_interval(mins => $4)))
          AND (cardinality($5::text[]) = 0 OR right(regexp_replace(p.phone, '\\D', '', 'g'), 9) = ANY($5::text[]))
        ORDER BY a.starts_at
        LIMIT ${BATCH}`,
      // Compared by the last 9 digits, however the card spells the number.
      [now, settings.remindAt, MAX_ATTEMPTS, RETRY_AFTER_MINUTES, settings.testPhones.map((n) => n.replace(/\D/g, "").slice(-9))],
    );
    for (const visit of due) {
      const phone = normalizePhone(visit.phone);
      const { rows: claimed } = await db.query<{ id: number }>(
        `INSERT INTO sms_reminders (appointment_id, starts_at, phone, status, updated_at)
         VALUES ($1, $2, $3, 'sending', $4)
         ON CONFLICT (appointment_id, starts_at) DO UPDATE
           SET status = 'sending', attempts = sms_reminders.attempts + 1, phone = EXCLUDED.phone, updated_at = $4
           WHERE sms_reminders.status = 'failed' AND sms_reminders.attempts < $5
         RETURNING id`,
        [visit.id, visit.starts_at, phone ?? visit.phone, now, MAX_ATTEMPTS],
      );
      if (!claimed[0]) continue;
      const id = claimed[0].id;
      const outcome = phone
        ? await sendLogged(db, send, phone, reminderText(visit.starts_at, settings.noReply, texts, visit.site_name, visit.site_phone ?? "", settings.cancelAt), { kind: "reminder", appointmentId: visit.id, now })
        : { sent: false, reason: "nieprawidłowy numer telefonu pacjenta" };
      if (outcome.sent) {
        result.sent++;
        await db.query("UPDATE sms_reminders SET status = 'sent', sent_at = $2, reason = NULL, updated_at = $2 WHERE id = $1", [id, now]);
      } else {
        result.failed++;
        // A wrong number will not get better on retry.
        await db.query(
          `UPDATE sms_reminders SET status = 'failed', reason = $2, updated_at = $3, attempts = CASE WHEN $4 THEN $5 ELSE attempts END
            WHERE id = $1`,
          [id, outcome.reason ?? "nieznany błąd bramki", now, !phone, MAX_ATTEMPTS],
        );
      }
      await audit(db, null, "appointment.remind", "appointment", visit.id, { channel: "sms", sent: outcome.sent, reason: outcome.reason });
    }
  }

  // "Brak odpowiedzi": reminders still unanswered at `cancelAt` the day before the visit (when they went
  // out at least an hour before it), or visits about to start. A visit switched to "bez SMS" after its
  // reminder went out (confirmed by phone) is left alone.
  const { rows: silent } = await db.query(
    `SELECT r.id, r.appointment_id, r.phone, a.starts_at,
            ($1::timestamptz >= d.at AND r.sent_at <= d.at - make_interval(mins => $3)) AS past_deadline
       FROM sms_reminders r
       JOIN appointments a ON a.id = r.appointment_id AND a.starts_at = r.starts_at
       CROSS JOIN LATERAL (SELECT ${dayBeforeAt("a.starts_at", "$2")} AS at) d
      WHERE r.status = 'sent' AND a.status = 'booked' AND NOT a.no_sms AND a.starts_at > $1
        AND (($1::timestamptz >= d.at AND r.sent_at <= d.at - make_interval(mins => $3))
             OR a.starts_at <= $1::timestamptz + interval '2 hours')`,
    [now, settings.cancelAt, MIN_REPLY_MINUTES],
  );
  for (const r of silent) {
    const canCancel =
      settings.noReply === "cancel" && r.past_deadline && daytime && r.starts_at.getTime() - now.getTime() >= MIN_CANCEL_NOTICE_MS;
    if (!canCancel) {
      // Too late to cancel fairly, or at night: keep the visit and leave it to reception.
      const overdue = r.starts_at.getTime() - now.getTime() < MIN_CANCEL_NOTICE_MS;
      if (settings.noReply === "keep" || overdue) {
        await db.query("UPDATE sms_reminders SET status = 'no_reply', updated_at = $2 WHERE id = $1", [r.id, now]);
        result.noReply++;
      }
      continue;
    }
    const { rowCount } = await db.query(
      "UPDATE appointments SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status = 'booked'",
      [r.appointment_id],
    );
    if (!rowCount) continue;
    await db.query("UPDATE sms_reminders SET status = 'no_reply_cancelled', updated_at = $2 WHERE id = $1", [r.id, now]);
    await audit(db, null, "appointment.update", "appointment", r.appointment_id, { status: "cancelled", via: "sms", why: "no_reply" });
    await sendLogged(db, send, r.phone, noReplyCancelledText(r.starts_at, texts), { kind: "noReplyCancelled", appointmentId: r.appointment_id, now });
    result.cancelled++;
  }
  return result;
}

export type IncomingOutcome = "confirmed" | "cancelled" | "unclear" | "unmatched" | "ignored";

/**
 * A network's silent "SMS0" (a reachability check a phone never shows, but the TG200 passes on like any
 * other text). Not from a patient, so it is dropped before it reaches reception's list.
 */
export function isSilentSms(text: string): boolean {
  return text.trim().toUpperCase() === "SMS0";
}

/**
 * A text from a patient: TAK confirms every pending reminder for that number, NIE cancels the visit
 * (or, when the number has several, asks reception to call), anything else waits for reception.
 * Every text is kept in the inbox with what was made of it.
 */
export async function handleIncomingSms(db: Db, send: SendSms, sms: IncomingSms, now = new Date()): Promise<IncomingOutcome> {
  if (isSilentSms(sms.text)) return "ignored";
  const phone = normalizePhone(sms.from) ?? sms.from;
  const body = sms.text.slice(0, 2000);
  const { rows: pending } = await db.query(
    `SELECT r.id, r.status, r.appointment_id, a.starts_at, a.status AS visit_status
       FROM sms_reminders r
       JOIN appointments a ON a.id = r.appointment_id AND a.starts_at = r.starts_at
      WHERE r.phone = $1
        AND (r.status IN ('sent', 'unclear', 'no_reply', 'confirmed')
             -- No delivery report in time, yet the patient answers: it did go out.
             OR (r.status = 'failed' AND r.reason = $3))
        AND a.status IN ('booked', 'confirmed') AND a.starts_at > $2
      ORDER BY a.starts_at`,
    [phone, now, GATEWAY_TIMEOUT],
  );
  const keep = async (outcome: IncomingOutcome, reminderId: number | null) => {
    await db.query("INSERT INTO sms_inbox (phone, body, received_at, reminder_id, outcome) VALUES ($1, $2, $3, $4, $5)", [
      phone,
      body,
      now,
      reminderId,
      outcome,
    ]);
    return outcome;
  };
  // An answer to "is your visit still on?" after a call with the bot that broke off (call-checks.ts).
  const checked = await answerCallCheck(db, send, phone, body, now);
  if (checked) return keep(checked, null);
  if (!pending.length) return keep("unmatched", null);
  const texts = await loadSmsTexts(db);

  const answer = parseReply(body);
  const open = pending.filter((r) => r.status !== "confirmed");
  if (answer === "yes") {
    if (!open.length) return keep("confirmed", pending[0].id);
    for (const r of open) {
      await db.query("UPDATE appointments SET status = 'confirmed', updated_at = now() WHERE id = $1 AND status = 'booked'", [r.appointment_id]);
      await db.query("UPDATE sms_reminders SET status = 'confirmed', replied_at = $2, updated_at = $2 WHERE id = $1", [r.id, now]);
      await audit(db, null, "appointment.update", "appointment", r.appointment_id, { status: "confirmed", via: "sms" });
    }
    await sendLogged(db, send, phone, confirmedText(open[0].starts_at, texts), { kind: "confirmed", appointmentId: open[0].appointment_id, now });
    return keep("confirmed", open[0].id);
  }
  if (answer === "no" && pending.length === 1) {
    const r = pending[0];
    await db.query("UPDATE appointments SET status = 'cancelled', updated_at = now() WHERE id = $1", [r.appointment_id]);
    await db.query("UPDATE sms_reminders SET status = 'cancelled', replied_at = $2, updated_at = $2 WHERE id = $1", [r.id, now]);
    await audit(db, null, "appointment.update", "appointment", r.appointment_id, { status: "cancelled", via: "sms", why: "patient_reply" });
    await sendLogged(db, send, phone, cancelledText(r.starts_at, texts), { kind: "cancelled", appointmentId: r.appointment_id, now });
    return keep("cancelled", r.id);
  }
  // Something else after the visit was already confirmed ("Dziękuję", "Do zobaczenia"): reception can read
  // it, but no "we did not understand" text back.
  if (!open.length && answer !== "no") return keep("unclear", pending[0].id);
  // Unclear, or NIE with several visits on one number (a parent booking for children): reception decides.
  const firstUnclear = pending.every((r) => r.status !== "unclear");
  for (const r of pending) {
    if (r.status === "confirmed") continue;
    await db.query("UPDATE sms_reminders SET status = 'unclear', replied_at = $2, updated_at = $2 WHERE id = $1", [r.id, now]);
  }
  // One automatic answer per visit, so two automated phones cannot text each other forever.
  if (firstUnclear) {
    const kind = answer === "no" ? "severalVisits" : "unclear";
    await sendLogged(db, send, phone, kind === "severalVisits" ? severalVisitsText(texts) : unclearText(texts), {
      kind,
      appointmentId: pending[0].appointment_id,
      now,
    });
  }
  return keep("unclear", pending[0].id);
}

export interface ReminderLoop {
  stop(): void;
}

/** Runs `heldSmsTick` and `remindersTick` now and then every `everyMs`, one pass at a time. */
export function startReminderLoop(
  db: Db,
  send: SendSms,
  log: { info: (o: object, m: string) => void; error: (o: object, m: string) => void },
  // Every minute, so a held text goes out close to its SMS_HOLD_MINUTES; a pass with nothing due is two queries.
  everyMs = 60_000,
): ReminderLoop {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const held = await heldSmsTick(db, send);
      if (held.sent || held.dropped) log.info({ ...held }, "sms booking confirmations");
      const r = await remindersTick(db, send);
      if (r.sent || r.failed || r.noReply || r.cancelled) log.info({ ...r }, "sms reminders");
      const checks = await callChecksTick(db);
      if (checks.noReply || checks.closed) log.info({ ...checks }, "call checks");
    } catch (error) {
      log.error({ err: error }, "sms reminders failed");
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void run(), 10_000);
  const timer = setInterval(() => void run(), everyMs);
  first.unref();
  timer.unref();
  return {
    stop() {
      clearTimeout(first);
      clearInterval(timer);
    },
  };
}

const TIME = { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" } as const;

export interface SmsGatewayStatus {
  /** Texts can be sent (the gateway is configured). */
  sending: boolean;
  /** The connection for incoming answers is up. */
  receiving: boolean;
}

// Reception's "Do obsłużenia" list and the number on "Przypomnienia SMS" in the menu: one definition, so
// the two always agree. ATTENTION_WHERE reads `sms_reminders r` joined with its visit `a`.
const ATTENTION_WHERE = `r.status IN ('no_reply', 'unclear', 'failed') AND r.handled_at IS NULL
          AND a.starts_at > now() - interval '1 day'
          AND a.status IN ('booked', 'confirmed')`;
// Patients' texts Horarium could not act on and nobody has read yet ("Przeczytane"), from the last 14 days.
const UNREAD_INBOX_WHERE = `i.received_at > now() - interval '14 days' AND i.handled_at IS NULL AND i.outcome IN ('unclear', 'unmatched')`;

// Texts reception was told are being sent, and that failed or have no result ("o" is sms_outbox).
const TEXTS_WHERE = `o.needs_attention AND o.handled_at IS NULL AND o.created_at > now() - interval '14 days'
          AND (NOT o.sending OR o.created_at < now() - interval '${STUCK_MINUTES} minutes')`;

/** Settings page and reception's lists: reminders to call about, and answers Horarium could not act on. */
export function registerReminders(
  app: FastifyInstance,
  db: Db,
  /** all: anyone (one patient's "Łączność" on their card); desk: reception, hygienists and admins (everyone's texts). */
  guards: { desk: Guard; admin: Guard; all: Guard },
  gateway: () => SmsGatewayStatus,
) {
  app.get("/api/sms-reminders", { config: { access: "staff" }, preHandler: guards.desk }, async () => {
    const settings = await loadReminderSettings(db);
    const texts = await loadSmsTexts(db);
    const { rows: firstSite } = await db.query<{ name: string; phone: string | null }>("SELECT name, phone FROM sites ORDER BY name LIMIT 1");
    // What reception acts on: upcoming visits with no answer, unclear answers, failed sends, and texts
    // from numbers with no pending reminder, from the last 14 days, until someone marks them done.
    const { rows: attention } = await db.query(
      `SELECT r.id, r.status, r.reason, r.phone, r.sent_at, a.id AS appointment_id, a.starts_at, a.site_id,
              p.first_name || ' ' || p.last_name AS patient_name
         FROM sms_reminders r
         JOIN appointments a ON a.id = r.appointment_id AND a.starts_at = r.starts_at
         LEFT JOIN patients p ON p.id = a.patient_id
        WHERE ${ATTENTION_WHERE}
        ORDER BY a.starts_at
        LIMIT 200`,
    );
    const { rows: inbox } = await db.query(
      `SELECT i.id, i.phone, i.body, i.received_at, i.outcome, i.handled_at, a.id AS appointment_id, a.starts_at, a.site_id,
              p.first_name || ' ' || p.last_name AS patient_name
         FROM sms_inbox i
         LEFT JOIN sms_reminders r ON r.id = i.reminder_id
         LEFT JOIN appointments a ON a.id = r.appointment_id
         LEFT JOIN patients p ON p.id = a.patient_id
        WHERE i.received_at > now() - interval '14 days'
        ORDER BY i.received_at DESC
        LIMIT 200`,
    );
    const { rows: texted } = await db.query(
      `SELECT o.id, o.kind, o.phone, o.sending, o.reason, o.created_at, o.appointment_id, o.patient_id, a.starts_at, a.site_id,
              p.first_name || ' ' || p.last_name AS patient_name
         FROM sms_outbox o
         LEFT JOIN appointments a ON a.id = o.appointment_id
         LEFT JOIN patients p ON p.id = o.patient_id
        WHERE ${TEXTS_WHERE}
        ORDER BY o.created_at DESC
        LIMIT 200`,
    );
    const { rows: counts } = await db.query(
      `SELECT r.status, count(*)::int AS n FROM sms_reminders r
        WHERE r.created_at > now() - interval '7 days' GROUP BY r.status`,
    );
    return {
      settings,
      gateway: gateway(),
      lastWeek: Object.fromEntries(counts.map((c) => [c.status, c.n])),
      attention: attention.map((r) => ({
        reminderId: r.id,
        status: r.status,
        reason: r.reason,
        phone: r.phone,
        sentAt: r.sent_at?.toISOString() ?? null,
        appointmentId: r.appointment_id,
        startsAt: r.starts_at.toISOString(),
        siteId: r.site_id,
        patientName: r.patient_name,
      })),
      // Apart from `attention`: a tab opened before this existed would tick them off as reminders with that number.
      failedTexts: texted.map((o) => ({
        id: o.id,
        kind: o.kind,
        phone: o.phone,
        mayHaveGone: mayHaveGone(o.sending, o.reason),
        reason: o.reason,
        at: o.created_at.toISOString(),
        appointmentId: o.appointment_id,
        startsAt: o.starts_at?.toISOString() ?? null,
        siteId: o.site_id ?? null,
        patientId: o.patient_id,
        patientName: o.patient_name,
      })),
      inbox: inbox.map((i) => ({
        id: i.id,
        phone: i.phone,
        body: i.body,
        receivedAt: i.received_at.toISOString(),
        outcome: i.outcome,
        handled: Boolean(i.handled_at),
        appointmentId: i.appointment_id,
        startsAt: i.starts_at?.toISOString() ?? null,
        siteId: i.site_id ?? null,
        patientName: i.patient_name,
      })),
      preview: reminderText(new Date(Date.now() + 24 * 3_600_000), settings.noReply, texts, firstSite[0]?.name ?? "", firstSite[0]?.phone ?? "", settings.cancelAt),
      texts: SMS_TEXT_KEYS.map((key) => ({ key, body: texts[key], default: SMS_TEXT_DEFAULTS[key], ...SMS_TEXT_INFO[key] })),
    };
  });

  // The red number on "Przypomnienia SMS": visits to call about, texts that did not go out and unread texts. Polled by every desk screen.
  app.get("/api/sms-reminders/count", { config: { access: "staff" }, preHandler: guards.desk }, async () => {
    const { rows } = await db.query<{ attention: number; texts: number; inbox: number }>(
      `SELECT (SELECT count(*)::int FROM sms_reminders r
                 JOIN appointments a ON a.id = r.appointment_id AND a.starts_at = r.starts_at
                WHERE ${ATTENTION_WHERE}) AS attention,
              (SELECT count(*)::int FROM sms_outbox o WHERE ${TEXTS_WHERE}) AS texts,
              (SELECT count(*)::int FROM sms_inbox i WHERE ${UNREAD_INBOX_WHERE}) AS inbox`,
    );
    const { attention, texts, inbox } = rows[0];
    return { open: attention + texts + inbox, attention: attention + texts, inbox };
  });

  // "Łączność": texts sent to patients and their answers, newest first. Without `patient`, everyone's
  // from the last 30 days; with it, that patient's (answers matched by visit, or else by phone number).
  app.get<{ Querystring: { patient?: number } }>(
    "/api/sms-log",
    {
      config: { access: "staff" },
      preHandler: guards.all,
      schema: { querystring: { type: "object", properties: { patient: { type: "integer" } } } },
    },
    async (req, reply) => {
      const patient = req.query.patient ?? null;
      // One patient's texts: anyone who has the card open. Everyone's: the reminders page, front desk only.
      if (patient === null && req.user!.role === "doctor") {
        return reply.code(403).send({ error: "Brak uprawnień." });
      }
      const { rows } = await db.query(
        `WITH me AS (SELECT nullif(right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 9), '') AS tail FROM patients WHERE id = $1)
         SELECT * FROM (
           SELECT 'out' AS direction, o.id, o.created_at AS at, o.phone, o.body, o.kind, o.sent, o.sending, o.reason, NULL AS outcome,
                  o.patient_id, u.name AS user_name, a.starts_at, a.site_id, o.appointment_id
             FROM sms_outbox o
             LEFT JOIN users u ON u.id = o.user_id
             LEFT JOIN appointments a ON a.id = o.appointment_id
            WHERE ($1::int IS NULL AND o.created_at > now() - interval '30 days') OR o.patient_id = $1
           UNION ALL
           SELECT 'in', i.id, i.received_at, i.phone, i.body, NULL, NULL, NULL, NULL, i.outcome,
                  a.patient_id, NULL, a.starts_at, a.site_id, a.id
             FROM sms_inbox i
             LEFT JOIN sms_reminders r ON r.id = i.reminder_id
             LEFT JOIN appointments a ON a.id = r.appointment_id
            WHERE ($1::int IS NULL AND i.received_at > now() - interval '30 days')
               OR a.patient_id = $1
               OR (i.reminder_id IS NULL AND right(regexp_replace(i.phone, '\\D', '', 'g'), 9) = (SELECT tail FROM me))
         ) x
         LEFT JOIN LATERAL (SELECT p.first_name || ' ' || p.last_name AS patient_name FROM patients p WHERE p.id = x.patient_id) p ON true
         ORDER BY x.at DESC, x.id DESC
         LIMIT 300`,
        [patient],
      );
      return rows.map((r) => ({
        direction: r.direction as "out" | "in",
        id: r.id,
        at: (r.at as Date).toISOString(),
        phone: r.phone,
        body: r.body,
        kind: r.kind,
        sent: r.sent,
        ...(r.sending ? { sending: true } : {}),
        reason: r.reason,
        outcome: r.outcome,
        patientId: r.patient_id,
        patientName: r.patient_name ?? null,
        userName: r.user_name,
        appointmentId: r.appointment_id,
        startsAt: r.starts_at?.toISOString() ?? null,
        siteId: r.site_id ?? null,
      }));
    },
  );

  // The wording of the texts. A text left empty, or set back to the default, goes back to the default.
  app.put<{ Body: { texts: Partial<Record<SmsTextKey, string | null>> } }>(
    "/api/sms-texts",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.admin,
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["texts"],
          properties: {
            texts: {
              type: "object",
              additionalProperties: false,
              properties: Object.fromEntries(SMS_TEXT_KEYS.map((k) => [k, { type: ["string", "null"], maxLength: SMS_TEXT_MAX }])),
            },
          },
        },
      },
    },
    async (req, reply) => {
      const changes = Object.entries(req.body.texts) as [SmsTextKey, string | null][];
      for (const [key, body] of changes) {
        const unknown = unknownSmsVars(key, body ?? "");
        if (unknown.length) {
          const allowed = SMS_TEXT_INFO[key].vars.map((v) => `{${v}}`).join(", ") || "żadnych";
          return reply.code(400).send({
            error: `„${SMS_TEXT_INFO[key].label}”: nieznana wstawka ${unknown.map((v) => `{${v}}`).join(", ")}. Dozwolone: ${allowed}.`,
          });
        }
      }
      for (const [key, raw] of changes) {
        const body = raw?.replace(/\r\n/g, "\n").trim() ?? "";
        if (!body || body === SMS_TEXT_DEFAULTS[key]) await db.query("DELETE FROM sms_texts WHERE key = $1", [key]);
        else
          await db.query(
            `INSERT INTO sms_texts (key, body, updated_at) VALUES ($1, $2, now())
             ON CONFLICT (key) DO UPDATE SET body = EXCLUDED.body, updated_at = now()`,
            [key, body],
          );
      }
      await audit(db, req.user!.id, "settings.sms_texts", "settings", "sms_texts", req.body.texts);
      return { ok: true };
    },
  );

  app.put<{ Body: Omit<ReminderSettings, "testPhones"> & { testPhones?: string[] } }>(
    "/api/sms-reminders/settings",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.admin,
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["enabled", "remindAt", "cancelAt", "windowStart", "windowEnd", "noReply"],
          properties: {
            enabled: { type: "boolean" },
            remindAt: TIME,
            cancelAt: TIME,
            windowStart: TIME,
            windowEnd: TIME,
            noReply: { enum: ["keep", "cancel"] },
            testPhones: { type: "array", maxItems: 10, items: { type: "string", maxLength: 30 } },
          },
        },
      },
    },
    async (req, reply) => {
      const b = req.body;
      if (toMinutes(b.windowEnd) <= toMinutes(b.windowStart)) {
        return reply.code(400).send({ error: "Koniec godzin wysyłki musi być po początku." });
      }
      if (toMinutes(b.cancelAt) <= toMinutes(b.remindAt)) {
        return reply.code(400).send({ error: "Godzina odwołania musi być po godzinie przypomnienia." });
      }
      if (toMinutes(b.remindAt) < toMinutes(b.windowStart) || toMinutes(b.cancelAt) >= toMinutes(b.windowEnd)) {
        return reply.code(400).send({ error: "Godziny przypomnienia i odwołania muszą mieścić się w godzinach wysyłki." });
      }
      const testPhones = b.testPhones?.map((n) => n.trim()).filter(Boolean) ?? null;
      const normalized = testPhones?.map((n) => normalizePhone(n));
      if (normalized?.some((n) => !n)) return reply.code(400).send({ error: "Nieprawidłowy numer w trybie testowym." });
      await db.query(
        `UPDATE sms_reminder_settings SET enabled = $1, remind_at = $2, cancel_at = $3, window_start = $4, window_end = $5,
                no_reply = $6, test_phones = coalesce($7, test_phones), updated_at = now() WHERE id`,
        [b.enabled, b.remindAt, b.cancelAt, b.windowStart, b.windowEnd, b.noReply, normalized ?? null],
      );
      await audit(db, req.user!.id, "settings.sms_reminders", "settings", "sms_reminders", b);
      return loadReminderSettings(db);
    },
  );

  // Reception called the patient or read the text: it leaves the list.
  app.post<{ Params: { id: number } }>(
    "/api/sms-reminders/:id/done",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.desk,
      schema: { params: { type: "object", properties: { id: { type: "integer" } } } },
    },
    async (req, reply) => {
      // A failed send is not retried once reception has dealt with it.
      const { rows } = await db.query<{ appointment_id: number }>(
        `UPDATE sms_reminders SET handled_by = $2, handled_at = now(), updated_at = now(),
                attempts = CASE status WHEN 'failed' THEN ${MAX_ATTEMPTS} ELSE attempts END
          WHERE id = $1 AND status IN ('no_reply', 'unclear', 'failed') AND handled_at IS NULL
          RETURNING appointment_id`,
        [req.params.id, req.user!.id],
      );
      if (!rows[0]) return reply.code(404).send({ error: "Nie ma takiego przypomnienia do obsłużenia." });
      await audit(db, req.user!.id, "appointment.remind_done", "appointment", rows[0].appointment_id);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: number } }>(
    "/api/sms-outbox/:id/done",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.desk,
      schema: { params: { type: "object", properties: { id: { type: "integer" } } } },
    },
    async (req, reply) => {
      const { rowCount } = await db.query(`UPDATE sms_outbox o SET handled_by = $2, handled_at = now() WHERE o.id = $1 AND ${TEXTS_WHERE}`, [
        req.params.id,
        req.user!.id,
      ]);
      if (!rowCount) return reply.code(404).send({ error: "Nie ma takiego SMS-a do obsłużenia." });
      await audit(db, req.user!.id, "sms_outbox.done", "sms_outbox", req.params.id);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: number } }>(
    "/api/sms-inbox/:id/done",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.desk,
      schema: { params: { type: "object", properties: { id: { type: "integer" } } } },
    },
    async (req, reply) => {
      const { rowCount } = await db.query(
        "UPDATE sms_inbox SET handled_by = $2, handled_at = now() WHERE id = $1 AND handled_at IS NULL",
        [req.params.id, req.user!.id],
      );
      if (!rowCount) return reply.code(404).send({ error: "Nie ma takiej wiadomości do obsłużenia." });
      await audit(db, req.user!.id, "sms_inbox.done", "sms_inbox", req.params.id);
      return { ok: true };
    },
  );
}
