// The calendar's recently seen and neighbouring days (or one person's weeks), so moving between them does not wait
// for the server. They are only a first picture: whoever shows one asks the server at the same moment.
// In this tab's memory and nowhere else, and dropped by anything this user saves, by login, logout and a session's
// end (see request() in api.ts), and when the server says that visits changed. While it could not say so, nothing is
// kept (see signalUp).
import type { Appointment, ScheduleBlock } from "./api.ts";

export interface CalendarData {
  appointments: Appointment[];
  schedules: ScheduleBlock[];
}

/** Older data is not shown, not even for the moment the server needs to answer. */
export const KEEP_MS = 120_000;
/** A neighbour this old is fetched again, so one that stays open has neighbours young enough to show. */
export const RENEW_MS = 50_000;
/** Each neighbour is asked for at most this often, however often the visits change. */
export const AHEAD_GAP_MS = 10_000;
/** Clicking quickly through the days asks for nothing ahead: a neighbour is fetched once the user stays this long. */
export const SETTLE_MS = 300;
export const KEEP_MAX = 8;

const kept = new Map<string, { data: CalendarData; at: number }>();
const asked = new Map<string, number>();
let changes = 0;
let up = false;

export function keptData(key: string): CalendarData | null {
  const entry = kept.get(key);
  return entry && Date.now() - entry.at <= KEEP_MS ? entry.data : null;
}

/** Call before asking the server; the returned function keeps the answer, unless something changed meanwhile. */
export function startKeeping(key: string): (data: CalendarData) => void {
  const at = Date.now();
  const before = changes;
  const heard = up;
  return (data) => {
    if (!heard || changes !== before) return;
    kept.delete(key);
    kept.set(key, { data, at });
    if (kept.size > KEEP_MAX) kept.delete(kept.keys().next().value!);
  };
}

/** Everything kept is out of date, and so is every answer still on its way. */
export function forgetKept(): void {
  changes++;
  kept.clear();
}

/** Whether the server's "visits changed" can reach this tab: components/CallerCorner.tsx holds that stream. */
export function signalUp(now: boolean): void {
  up = now;
  if (!up) forgetKept();
}

/** Not in a hidden tab, not without a network, not where data is counted or the link is very slow (2G). */
function mayFetchAhead(): boolean {
  const { connection } = navigator as { connection?: { saveData?: boolean; effectiveType?: string } };
  return document.visibilityState === "visible" && navigator.onLine && !connection?.saveData && !connection?.effectiveType?.includes("2g");
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** Safari has no requestIdleCallback. */
const idle = () =>
  typeof requestIdleCallback === "function" ? new Promise<void>((done) => requestIdleCallback(() => done(), { timeout: 2_000 })) : pause(200);

export interface Neighbour {
  key: string;
  load: (signal: AbortSignal) => Promise<CalendarData>;
}

/** Fetches the neighbours that are not kept or getting old, one after another. Ends at the first failure or on abort. */
export async function fetchAhead(neighbours: Neighbour[], signal: AbortSignal): Promise<void> {
  await pause(SETTLE_MS);
  while (!up && !signal.aborted) await pause(SETTLE_MS);
  for (const [key, at] of asked) if (Date.now() - at >= AHEAD_GAP_MS) asked.delete(key);
  // The one not asked for the longest first, so frequent changes do not keep starting over with the same one.
  const order = [...neighbours].sort((a, b) => (asked.get(a.key) ?? 0) - (asked.get(b.key) ?? 0));
  for (const { key, load } of order) {
    if (signal.aborted) return;
    const entry = kept.get(key);
    if (entry && Date.now() - entry.at < RENEW_MS) continue;
    const last = asked.get(key);
    if (last !== undefined) await pause(AHEAD_GAP_MS - (Date.now() - last));
    await idle();
    if (signal.aborted || !up || !mayFetchAhead()) return;
    asked.set(key, Date.now());
    const keep = startKeeping(key);
    try {
      keep(await load(signal));
    } catch {
      // Only a head start: opening that day asks again and shows the error, if there still is one.
      return;
    }
  }
}
