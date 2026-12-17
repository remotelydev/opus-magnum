// A caller who mentions cancelling or moving a visit must never get lost. The agent cancels only after a clear
// "tak", so a call that ends before that (the caller hangs up after saying it, the line drops, the answer is
// unclear) cancelled nothing and, until now, told reception nothing either. After every bot call ElevenLabs
// sends the transcript; when the caller spoke of cancelling or moving a visit and the call ended without a
// cancellation or a request for reception, reception gets an urgent callback request on "Od bota".
import type { AppConfig } from "./config.js";
import { CANCEL_TOOL, TICKET_TOOL } from "./agent.js";
import type { PostCallEvent } from "./elevenlabs-webhook.js";
import { buildTicket, type BookingTicket } from "./ticket.js";

export const VISIT_CHANGE_NAME = "Rozmowa z botem";

// Stems, with and without Polish letters (speech-to-text writes either): "odwołać", "przełożyć",
// "przenieść", "zmienić termin", "nie przyjdę", "nie dam rady przyjść", "rezygnuję".
const CANCEL = /odwo[łl]|anulow|rezygn|nie\s+(?:przyjd|b[ęe]d[ęe]\s+(?:m[oó]g|mog)|dam\s+rady|mog[ęe]\s+przyj)/i;
const MOVE = /prze[łl]o[żz]|przenie[śs]|przesun|zmieni[ćc]\s+(?:termin|godzin|dzie[ńn]|wizyt)|zmian[aęy]\s+(?:terminu|godziny|wizyty)|inny\s+termin/i;

const SLOTS = {
  cancel: "Chciał(a) odwołać wizytę, nie odwołano. Oddzwonić",
  move: "Chciał(a) przełożyć wizytę, bez zgłoszenia. Oddzwonić",
} as const;

export type VisitChange = keyof typeof SLOTS;

interface ToolResultTurn {
  is_error?: boolean;
  result_value?: string;
}

/** What the caller asked about their visit, from their own lines; cancelling wins over moving. */
export function visitChangeAsked(callerLines: string[]): VisitChange | null {
  if (callerLines.some((line) => CANCEL.test(line))) return "cancel";
  if (callerLines.some((line) => MOVE.test(line))) return "move";
  return null;
}

/** A tool result that reached reception: an "ok" answer, not an error the agent was given. */
function succeeded(result: ToolResultTurn): boolean {
  if (result.is_error) return false;
  try {
    const value = JSON.parse(result.result_value ?? "") as { ok?: unknown; error?: unknown };
    return value.ok === true && value.error === undefined;
  } catch {
    return false;
  }
}

function lastNine(value: string): string {
  return value.replace(/\D/g, "").slice(-9);
}

function phoneOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let phone = value.replace(/[^\d+]/g, "");
  if (/^48\d{9}$/.test(phone)) phone = `+${phone}`;
  return /^\+?\d{9,15}$/.test(phone) ? phone : null;
}

/**
 * The callback request for a bot call that left a wish to cancel or move a visit unhandled, or null.
 * The site is the line the caller dialled (each site has its own number), else the site the agent greeted with.
 * A hidden number gets nothing: there is nobody to call back.
 */
export function visitChangeAlert(config: AppConfig, event: PostCallEvent): BookingTicket | null {
  if (event.type !== "post_call_transcription") return null;
  const data = event.data ?? {};
  const turns = data.transcript ?? [];
  const asked = visitChangeAsked(
    turns.filter((t) => t.role === "user" && typeof t.message === "string").map((t) => t.message as string),
  );
  if (!asked) return null;

  // Handled during the call: the visit was cancelled, or the agent sent reception a request (a move, a callback).
  const results = turns.flatMap((t) => t.tool_results ?? []);
  if (results.some((r) => (r.tool_name === CANCEL_TOOL || r.tool_name === TICKET_TOOL) && succeeded(r))) return null;

  const vars = data.conversation_initiation_client_data?.dynamic_variables ?? {};
  const phone = phoneOf(vars.system__caller_id) ?? phoneOf(data.metadata?.phone_call?.external_number);
  if (!phone) return null;

  const dialled = phoneOf(vars.system__called_number) ?? phoneOf(data.metadata?.phone_call?.agent_number);
  const greeting = turns.find((t) => t.role === "agent" && typeof t.message === "string")?.message ?? "";
  const site =
    (dialled && config.locations.find((l) => lastNine(l.phone) === lastNine(dialled))) ||
    config.locations.find((l) => greeting.toLowerCase().includes(l.name.replace(/^.*?\s/, "").toLowerCase()));
  if (!site) return null;

  return {
    ...buildTicket(config, { locationId: site.id, category: "callback", name: VISIT_CHANGE_NAME, phone, slot: SLOTS[asked] }),
    urgent: true,
  };
}
