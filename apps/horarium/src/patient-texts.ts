// Texts sent because someone asked for them just now: a moved visit, reception's own wording, a plan reminder,
// a visit cancelled through the bot. The gateway confirms a text only after seconds or minutes, so the request
// waits for it briefly and the rest happens in the background. The text is in sms_outbox before it goes to the
// gateway, so a restart in the middle leaves a trace. Nothing here ever sends a text a second time.
import { audit, type Db } from "./db.js";
import { GATEWAY_TIMEOUT, type SendSms, type SmsResult } from "./sms.js";
import type { SmsTextKey } from "./sms-texts.js";

/** How long a request waits for the gateway: enough for "no connection" or "login refused" to be told at once. */
export const ANSWER_WITHIN_MS = 1_000;
/** On shutdown a text already at the gateway gets this long to be confirmed (Docker kills the server after 10 s). */
const CLOSE_WITHIN_MS = 5_000;
/**
 * The same text again this soon after the first request is the same action: a retry, or two people at once.
 * Shorter for a text a person types: saying the same thing again a minute later may be on purpose.
 */
const REPEAT_SECONDS = { moved: 120, other: 10 };
/** A text with no result for this long goes on reception's list even though the server is still running. */
export const STUCK_MINUTES = 10;

/** What a person is told whose text was not sent because the same one was just sent, or is on its way. */
export const repeatedText = (state: "sent" | "sending", phone: string) =>
  state === "sent"
    ? `Taki sam SMS wysłano przed chwilą do pacjenta (${phone}), więc drugi nie wyszedł.`
    : `Taki sam SMS do pacjenta (${phone}) jest już wysyłany, więc drugi nie wyjdzie.`;

const NOT_STARTED = "serwer Horarium został wyłączony przed wysłaniem";
/** Kept with a text that has no result yet: true whenever it is read, also after going back to an older version. */
const NO_RESULT_YET = "bramka SMS jeszcze nie potwierdziła, nie wiadomo, czy SMS wyszedł";
export const INTERRUPTED = "serwer Horarium uruchomił się ponownie w trakcie wysyłania";
/** The connection broke after the text was handed over. */
const CONNECTION_LOST = "połączenie z bramką SMS zerwało się w trakcie wysyłania";

/** The text may have gone out although no confirmation came: reception should ask before sending it again. */
export const mayHaveGone = (sending: boolean, reason: string | null) => sending || [INTERRUPTED, GATEWAY_TIMEOUT, CONNECTION_LOST].includes(reason ?? "");

/** What a text is about, as sms_outbox keeps it. */
export interface TextMeta {
  kind: SmsTextKey | "custom";
  appointmentId?: number | null;
  patientId?: number | null;
  userId?: number | null;
  siteId?: string | null;
}

/**
 * The clinic whose own SIM card a text goes out of: the visit's clinic; for a text not about a visit (from the
 * patient's card, a plan reminder), the clinic of the patient's next visit, else of their last one.
 */
export async function textSite(db: Pick<Db, "query">, meta: TextMeta): Promise<string | null> {
  if (meta.siteId) return meta.siteId;
  if (!meta.appointmentId && !meta.patientId) return null;
  const { rows } = await db.query<{ site_id: string }>(
    `SELECT site_id FROM appointments
      WHERE CASE WHEN $1::int IS NOT NULL THEN id = $1::int
                 ELSE patient_id = $2::int AND kind = 'visit' AND status NOT IN ('cancelled', 'deleted') END
      ORDER BY starts_at < now(),
               CASE WHEN starts_at >= now() THEN starts_at END ASC,
               starts_at DESC
      LIMIT 1`,
    [meta.appointmentId ?? null, meta.patientId ?? null],
  );
  return rows[0]?.site_id ?? null;
}

/** Why a waiting text should not go out after all. `handled`: a newer text replaces it, so reception has nothing to do. */
export interface Dropped {
  reason: string;
  handled?: boolean;
}

export interface TextResult extends SmsResult {
  /** Not confirmed, but it may have gone out. Never set when requests wait for the gateway (SMS_BACKGROUND not "on"). */
  unknown?: true;
}

export interface PatientTextRequest extends TextMeta {
  to: string;
  text: string;
  /** Asked when the text's turn at the gateway comes, which may be minutes after the request. */
  stillWanted?: (outboxId: number) => Promise<Dropped | null>;
  /** Records the result where this kind of text records it. Called once, also when the request is long over. */
  onResult?: (result: TextResult) => Promise<unknown>;
}

export interface PatientTextAnswer {
  state: "sent" | "failed" | "sending";
  reason?: string;
  unknown?: true;
  /** The same text was already sent or is on its way: no second one went out. */
  repeated?: true;
}

export interface PatientTexts {
  send(request: PatientTextRequest): Promise<PatientTextAnswer>;
  close(): Promise<void>;
}

interface OpenText {
  outcome: Promise<TextResult>;
  /** The result is in the database. */
  recorded: Promise<unknown>;
  /** Someone was told "jest wysyłany", so they do not know the result. */
  background: boolean;
  /** Ends a text that has not reached the gateway. */
  drop: () => void;
}

/** The promise's value, or null (after calling `late`) when it takes longer than `ms`. */
function within<T>(promise: Promise<T>, ms: number, late?: () => void): Promise<T | null> {
  let timer: NodeJS.Timeout;
  const limit = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      late?.();
      resolve(null);
    }, ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

export function createPatientTexts(
  db: Db,
  send: SendSms,
  onError: (err: unknown) => void,
  wait = { answer: ANSWER_WITHIN_MS, close: CLOSE_WITHIN_MS },
): PatientTexts {
  let closing = false;
  /** Texts without a result yet, by their id in sms_outbox. */
  const open = new Map<number, OpenText>();

  /** The result if it comes soon; otherwise the text goes on in the background, and a failure goes on reception's list. */
  async function answer(text: OpenText): Promise<PatientTextAnswer> {
    const quick = await within(text.outcome, wait.answer, () => (text.background = true));
    if (!quick) return { state: "sending" };
    await text.recorded;
    return quick.sent ? { state: "sent" } : { state: "failed", reason: quick.reason, unknown: quick.unknown };
  }

  /** Stores the text, or finds the identical one just stored for the same visit or patient. */
  async function store(r: PatientTextRequest): Promise<{ id: number; earlier?: "sent" | "sending" }> {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('sms_outbox ' || $1))", [r.to]);
      // Only the newest one counts: moved to 10:00, to 11:00 and back to 10:00 is three texts.
      const { rows: last } = await client.query<{ id: number; body: string; sent: boolean; sending: boolean; recent: boolean }>(
        `SELECT id, body, sent, sending, created_at > now() - make_interval(secs => CASE WHEN sending THEN ${STUCK_MINUTES * 60} ELSE $5::int END) AS recent
           FROM sms_outbox
          WHERE created_at > now() - interval '${STUCK_MINUTES} minutes' AND phone = $1 AND kind = $2
            AND appointment_id IS NOT DISTINCT FROM $3::int AND ($4::int IS NULL OR patient_id = $4)
          ORDER BY id DESC LIMIT 1`,
        [r.to, r.kind, r.appointmentId ?? null, r.patientId ?? null, r.kind === "moved" ? REPEAT_SECONDS.moved : REPEAT_SECONDS.other],
      );
      if (last[0]?.recent && last[0].body === r.text && (last[0].sending || last[0].sent)) {
        await client.query("COMMIT");
        return { id: last[0].id, earlier: last[0].sending ? "sending" : "sent" };
      }
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO sms_outbox (phone, body, kind, sent, sending, reason, needs_attention, appointment_id, patient_id, user_id)
         VALUES ($1, $2, $3, false, true, $7, true, $4::int, coalesce($5::int, (SELECT patient_id FROM appointments WHERE id = $4::int)), $6) RETURNING id`,
        [r.to, r.text, r.kind, r.appointmentId ?? null, r.patientId ?? null, r.userId ?? null, NO_RESULT_YET],
      );
      await client.query("COMMIT");
      return { id: rows[0].id };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  return {
    async send(r) {
      const siteId = await textSite(db, r);
      const { id, earlier } = await store(r);
      if (earlier) {
        const same = open.get(id);
        return { ...(same ? await answer(same) : { state: earlier }), repeated: true };
      }

      let started = false;
      let handled = false;
      let finish!: (result: SmsResult) => void;
      const outcome = new Promise<TextResult>((resolve) => {
        finish = ({ sent, handedOver, reason: told }) => {
          const reason = handedOver ? CONNECTION_LOST : told;
          resolve({ sent, reason, ...(!sent && mayHaveGone(false, reason ?? null) ? { unknown: true } : {}) });
        };
      });
      const beforeSend = async (): Promise<string | null> => {
        if (closing) return NOT_STARTED;
        let dropped: Dropped | null = null;
        try {
          dropped = (await r.stillWanted?.(id)) ?? null;
        } catch (error) {
          onError(error);
        }
        // The server may have begun to close, and recorded this text as not sent, during the question.
        if (closing) return NOT_STARTED;
        handled = dropped?.handled ?? false;
        started = !dropped;
        return dropped?.reason ?? null;
      };

      const record = async (result: TextResult) => {
        await db.query("UPDATE sms_outbox SET sending = false, sent = $2, reason = $3, needs_attention = $4 WHERE id = $1", [
          id,
          result.sent,
          result.sent ? null : (result.reason ?? null),
          !result.sent && entry.background && !handled,
        ]);
        await r.onResult?.(result);
      };
      const entry: OpenText = {
        outcome,
        recorded: outcome.then(record),
        background: false,
        drop: () => !started && finish({ sent: false, reason: NOT_STARTED }),
      };
      open.set(id, entry);
      entry.recorded.catch(onError).finally(() => open.delete(id));
      send(r.to, r.text, { siteId, beforeSend }).then(finish, (error) => {
        onError(error);
        finish({ sent: false, reason: "nieznany błąd bramki" });
      });
      return answer(entry);
    },

    async close() {
      closing = true;
      for (const text of open.values()) text.drop();
      // Whatever has no result after this stays without one, and the next start records it as not known.
      await within(Promise.allSettled([...open.values()].map((text) => text.recorded)), wait.close);
    },
  };
}

/**
 * At start: texts without a result were cut off when the server stopped. They may or may not have gone out, so
 * they are not sent again; reception finds them on "Do obsłużenia". Returns how many.
 */
export async function recordInterruptedTexts(db: Db): Promise<number> {
  const { rows } = await db.query<{ kind: string; appointment_id: number | null; patient_id: number | null; user_id: number | null }>(
    "UPDATE sms_outbox SET sending = false, reason = $1 WHERE needs_attention AND sending RETURNING kind, appointment_id, patient_id, user_id",
    [INTERRUPTED],
  );
  for (const r of rows) {
    const result = { sent: false, unknown: true, reason: INTERRUPTED };
    if (r.kind === "moved" && r.appointment_id) await audit(db, r.user_id, "appointment.notify", "appointment", r.appointment_id, { channel: "sms", ...result });
    else if (r.user_id && r.patient_id) await audit(db, r.user_id, "patient.sms", "patient", r.patient_id, result);
  }
  return rows.length;
}
