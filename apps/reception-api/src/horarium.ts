// Horarium, the clinic's calendar, on the same server: free times for the agent, and the agent's requests
// for reception. Both need HORARIUM_URL (e.g. http://app:8790 inside the clinic server's compose) and
// BOT_API_KEY, the same key Horarium has.
import type { BookingTicket } from "./ticket.js";

export interface HorariumEnv {
  url: string;
  key: string;
}

export type HorariumEnvResult = { ok: true; config: HorariumEnv } | { ok: false; missing: string[] };

export function resolveHorariumEnv(env: NodeJS.Dict<string> = process.env): HorariumEnvResult {
  const url = env.HORARIUM_URL?.trim().replace(/\/+$/, "");
  const key = env.BOT_API_KEY?.trim();
  const missing = [!url && "HORARIUM_URL", !key && "BOT_API_KEY"].filter((item): item is string => Boolean(item));
  return url && key ? { ok: true, config: { url, key } } : { ok: false, missing };
}

export class HorariumError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HorariumError";
    this.status = status;
  }
}

async function call<T>(
  env: HorariumEnv,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 8_000,
): Promise<T> {
  let response: Response;
  try {
    response = await fetchImpl(`${env.url}${path}`, {
      method,
      headers: { "x-bot-key": env.key, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new HorariumError(503, `horarium_unreachable: ${(error as Error).message}`);
  }
  const text = await response.text();
  if (!response.ok) {
    throw new HorariumError(response.status, text.slice(0, 300) || `horarium_http_${response.status}`);
  }
  return JSON.parse(text) as T;
}

export interface HorariumDay {
  open: boolean;
  opens: string | null;
  closes: string | null;
}

export interface HorariumSiteHours {
  id: string;
  /** Monday first. */
  week: HorariumDay[];
  days: (HorariumDay & { date: string; note: string | null })[];
}

/** Each site's week and its next two months day by day, as set on "Godziny otwarcia". */
export function horariumOpeningHours(env: HorariumEnv, fetchImpl?: typeof fetch): Promise<{ sites: HorariumSiteHours[] }> {
  return call(env, "GET", "/api/public/opening-hours?days=62", undefined, fetchImpl);
}

export interface FreeSlot {
  start: string;
  end: string;
  label: string;
  staffId: number;
  staff: string;
}

export interface FreeSlotQuery {
  kind?: string;
  part?: string;
  from?: string;
  time?: string;
  staffId?: number;
}

export async function horariumFreeSlots(
  env: HorariumEnv,
  site: string,
  query: FreeSlotQuery,
  fetchImpl?: typeof fetch,
): Promise<{
  site: string;
  slots: FreeSlot[];
  staff?: { staffId: number; name: string; specialties?: string }[];
  /** Everyone at the site with specialties; staffId only for those the bot may offer (kind "specjalistyczna"). */
  specialists?: { name: string; specialties: string; staffId?: number; onlySpecialist?: true }[];
  stale: boolean;
}> {
  const params = new URLSearchParams({ site });
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) {
      params.set(key, String(value));
    }
  }
  return call(env, "GET", `/api/bot/free-slots?${params}`, undefined, fetchImpl);
}

export interface CreatedRequest {
  ok: true;
  number: number;
  tentative: boolean;
  slotTaken: boolean;
}

export function horariumCreateRequest(
  env: HorariumEnv,
  ticket: BookingTicket,
  callId?: string,
  fetchImpl?: typeof fetch,
): Promise<CreatedRequest> {
  return call(
    env,
    "POST",
    "/api/bot/requests",
    {
      site: ticket.locationId,
      category: ticket.category,
      name: ticket.name,
      phone: ticket.phone,
      returning: ticket.returning,
      urgent: ticket.urgent,
      preferred: ticket.slot,
      ...(ticket.start && ticket.staffId ? { start: ticket.start, staffId: ticket.staffId, kind: ticket.kind } : {}),
      ...(callId ? { callId } : {}),
    },
    fetchImpl,
  );
}

export interface PatientVisit {
  visitId: number;
  label: string;
  start: string;
  staff: string;
  site: string;
  patient: string | null;
  tentative: boolean;
}

/** The caller's upcoming visits, by the number they call from and the surname they gave. */
export function horariumVisits(env: HorariumEnv, phone: string, name: string, fetchImpl?: typeof fetch): Promise<{ visits: PatientVisit[] }> {
  return call(env, "GET", `/api/bot/visits?${new URLSearchParams({ phone, name })}`, undefined, fetchImpl);
}

/** Cancels one of the caller's visits; Horarium refuses (404) a visit that is not on this number. "sending": the SMS is not confirmed yet. */
export function horariumCancelVisit(
  env: HorariumEnv,
  visitId: number,
  phone: string,
  name: string,
  callId?: string,
  fetchImpl?: typeof fetch,
): Promise<{ ok: true; cancelled: PatientVisit; sms: "sent" | "sending" | "failed" | "off" }> {
  return call(env, "POST", `/api/bot/visits/${visitId}/cancel`, { phone, name, ...(callId ? { callId } : {}) }, fetchImpl);
}

/**
 * A call that ended with a wish to cancel or move a visit undone: Horarium texts the patient about their one
 * visit, or puts an urgent callback request on "Od bota". 409 when this call was followed up already.
 */
export function horariumCallCheck(
  env: HorariumEnv,
  body: { site: string; phone: string; ask: "cancel" | "move"; callId?: string },
  fetchImpl?: typeof fetch,
): Promise<{ ok: true; action: "sms" | "request" }> {
  return call(env, "POST", "/api/bot/call-check", body, fetchImpl);
}

/** "Kto dzwoni": a call's state for reception's screen. Short timeout: it is only worth anything at once. */
export function horariumCallState(
  env: HorariumEnv,
  body: { id: string; site: string; caller: string | null; state: string },
  fetchImpl?: typeof fetch,
): Promise<{ ok: true; changed: boolean }> {
  return call(env, "POST", "/api/bot/calls", body, fetchImpl, 3_000);
}

/**
 * Is anyone at the site's reception desk now (Horarium's desk hours, and "dziś nie ma rejestracji")? "unset": the
 * site has no desk hours, so its opening hours decide. Short timeout: the caller is waiting.
 */
export function horariumDesk(
  env: HorariumEnv,
  site: string,
  fetchImpl?: typeof fetch,
): Promise<{ state: "present" | "absent" | "unset" }> {
  return call(env, "GET", `/api/bot/desk?site=${encodeURIComponent(site)}`, undefined, fetchImpl, 2_000);
}
