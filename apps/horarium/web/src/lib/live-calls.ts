// "Kto dzwoni": which calls the corner shows, and how a caller's number is written and looked up.
import { ALL_SITES } from "./sites.ts";

export type CallState = "ringing" | "answered" | "unanswered" | "ended";

/** As the server sends it (src/live-calls.ts). */
export interface LiveCall {
  id: string;
  site: string;
  caller: string | null;
  state: CallState;
  ringingAt: string;
  answeredAt: string | null;
  endedAt: string | null;
}

/** A call that rang and nobody at reception answered (the bot or "oddzwonimy" took it): shown this long. */
export const UNANSWERED_MS = 10_000;
/** A finished conversation stays this long, so the card is still at hand while notes are made. */
export const ENDED_MS = 60_000;
/** At most this many calls at once (Turek and Poddębice ring on their own lines). */
export const MAX_SHOWN = 3;

/** One ring of a call: closing it hides that ring, a new ring of the same call (from the bot) shows again. */
export const ringKey = (c: Pick<LiveCall, "id" | "ringingAt">) => `${c.id}@${c.ringingAt}`;

/** The calls for this clinic (or both, on "Wszystkie") worth showing now, newest first. */
export function shownCalls(calls: LiveCall[], site: string, closed: ReadonlySet<string>, now: number): LiveCall[] {
  return calls
    .filter((c) => site === ALL_SITES || c.site === site)
    .filter((c) => !closed.has(ringKey(c)))
    .filter((c) => {
      if (c.state === "ringing" || c.state === "answered") return true;
      const ended = c.endedAt ? Date.parse(c.endedAt) : 0;
      return now - ended < (c.state === "unanswered" ? UNANSWERED_MS : ENDED_MS);
    })
    .sort((a, b) => b.ringingAt.localeCompare(a.ringingAt))
    .slice(0, MAX_SHOWN);
}

/** The digits to look the card up by: a Polish number's last nine (cards keep +48…, the network may not send it). */
export function lookupDigits(caller: string): string {
  const digits = caller.replace(/\D/g, "");
  return digits.length === 11 && digits.startsWith("48") ? digits.slice(2) : digits;
}

/** "+48690649589" → "690 649 589"; a foreign number stays as it came. */
export function formatCaller(caller: string): string {
  const digits = caller.replace(/\D/g, "");
  const national = digits.length === 11 && digits.startsWith("48") ? digits.slice(2) : digits.length === 9 ? digits : null;
  return national ? national.replace(/(\d{3})(\d{3})(\d{3})/, "$1 $2 $3") : caller;
}

/** "1:05", "12:30", "1:02:03" */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
