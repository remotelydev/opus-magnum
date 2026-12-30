// Routes for the clinic's Asterisk (apps/reception-api/phone): is the clinic open now, a callback request
// when nobody (bot or reception) answered, and the local transcript of a call with reception.
// Asterisk calls them on 127.0.0.1 with the x-phone-key header. Requests that came through the Cloudflare
// tunnel (agent.dentaplus.pl) are refused, whatever the key.
import { timingSafeEqual } from "node:crypto";
import { findLocation, type AppConfig } from "./config.js";
import { OPT_OUT } from "./elevenlabs-webhook.js";
import { isOpenAt } from "./script.js";
import { buildTicket, type BookingTicket } from "./ticket.js";
import { safeCallId, type Consent, type TranscriptMessage, type TranscriptRecord } from "./transcripts.js";

export const MISSED_CALL_NAME = "Nieodebrane połączenie";

const MISSED_REASONS: Record<string, string> = {
  bot: "Bot nie odebrał, oddzwonić",
  desk: "Recepcja nie odebrała, oddzwonić",
  transfer: "Nieudane przełączenie od bota, oddzwonić",
};

export type PhoneAuth = { ok: true } | { ok: false; status: 403 | 503; error: string };

export function checkPhoneAuth(
  headers: Record<string, string | string[] | undefined>,
  key: string | undefined,
): PhoneAuth {
  if (!key) {
    return { ok: false, status: 503, error: "missing_phone_key" };
  }
  if (headers["cf-connecting-ip"] !== undefined) {
    return { ok: false, status: 403, error: "not_through_tunnel" };
  }
  const given = Buffer.from(typeof headers["x-phone-key"] === "string" ? headers["x-phone-key"] : "");
  const expected = Buffer.from(key);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, status: 403, error: "invalid_phone_key" };
  }
  return { ok: true };
}

export const CALL_STATES = ["ringing", "answered", "unanswered", "ended"] as const;
export type CallState = (typeof CALL_STATES)[number];
export interface CallStateUpdate {
  id: string;
  site: string;
  caller: string | null;
  state: CallState;
}

/**
 * "Kto dzwoni": Asterisk's word that a call rings at reception, was answered, rang out or ended, for Horarium's
 * corner on reception's screen. Throws on a malformed request.
 */
export function callStateUpdate(config: AppConfig, input: { id?: string; site?: string; caller?: string; state?: string }): CallStateUpdate {
  const id = (input.id ?? "").trim();
  if (!/^[\w.-]{1,64}$/.test(id)) throw new Error("invalid_call_id");
  if (!input.site || !findLocation(config, input.site)) throw new Error("unknown_site");
  if (!CALL_STATES.includes(input.state as CallState)) throw new Error("invalid_state");
  let caller: string | null = (input.caller ?? "").replace(/[^\d+]/g, "") || null;
  if (caller && /^48\d{9}$/.test(caller)) caller = `+${caller}`;
  return { id, site: input.site, caller, state: input.state as CallState };
}

/** "open" or "closed" for the site's opening hours and closed dates (holidays included), as plain text. */
export function siteState(config: AppConfig, siteId: string, now = new Date()): "open" | "closed" | null {
  const location = findLocation(config, siteId);
  if (!location) {
    return null;
  }
  return isOpenAt(location.hours, now, config.timezone, location.closedDates ?? [], location.changedDays) ? "open" : "closed";
}

/**
 * What the phone hears from /phone/desk: "absent" only when Horarium says nobody is at the site's desk now. Without
 * an answer (Horarium down or not configured) "present", so the desk is tried as before desk hours existed.
 */
export async function deskForPhone(ask: () => Promise<{ state: string }>, onError?: (error: Error) => void): Promise<"present" | "absent"> {
  try {
    return (await ask()).state === "absent" ? "absent" : "present";
  } catch (error) {
    onError?.(error as Error);
    return "present";
  }
}

/** The callback request Horarium gets when a call reached nobody. Throws like buildTicket (e.g. invalid_phone). */
export function missedCallTicket(
  config: AppConfig,
  input: { site?: string; caller?: string; reason?: string },
): BookingTicket {
  let phone = (input.caller ?? "").replace(/[^\d+]/g, "");
  if (/^48\d{9}$/.test(phone)) {
    phone = `+${phone}`;
  }
  return buildTicket(config, {
    locationId: input.site,
    category: "callback",
    name: MISSED_CALL_NAME,
    phone,
    slot: MISSED_REASONS[input.reason ?? ""] ?? MISSED_REASONS.bot,
  });
}

export interface PhoneTranscriptBody {
  callId?: string;
  startedAt?: string;
  endedAt?: string;
  messages?: { role?: string; text?: string; at?: number }[];
}

/** A call with reception, transcribed on the server, as a transcript record. "Nie zgadzam się" / "nie zapisuj" from the caller opts out. */
export function phoneTranscript(body: PhoneTranscriptBody): { consent: Consent; record: TranscriptRecord } {
  const started = new Date(body.startedAt ?? "");
  const ended = new Date(body.endedAt ?? "");
  if (Number.isNaN(started.getTime()) || Number.isNaN(ended.getTime()) || ended < started) {
    throw new Error("invalid_times");
  }
  const messages: TranscriptMessage[] = (body.messages ?? [])
    .filter((m) => typeof m.text === "string" && m.text.trim())
    .map((m) => ({
      role: m.role === "reception" ? "reception" : "caller",
      text: (m.text as string).trim(),
      ...(typeof m.at === "number" && m.at >= 0 ? { at: new Date(started.getTime() + m.at * 1000).toISOString() } : {}),
    }));
  const optOut = messages.some((m) => m.role === "caller" && OPT_OUT.test(m.text));
  return {
    consent: optOut ? "no" : "yes",
    record: {
      callId: safeCallId(body.callId),
      startedAt: started.toISOString(),
      endedAt: ended.toISOString(),
      durationSeconds: Math.round((ended.getTime() - started.getTime()) / 1000),
      handler: "human",
      transcriptOk: messages.length > 0,
      language: "pl",
      outcome: "reception_call",
      messages,
    },
  };
}
