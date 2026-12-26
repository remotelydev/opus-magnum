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
/**
 * After two changes closer together than this, nothing is fetched ahead until it has been this quiet: the next
 * change would drop it before anyone looks. Changes within SAME_MS count as one (a save and the signal it causes).
 */
export const CALM_MS = 6_000;
const SAME_MS = 1_500;
/** Clicking quickly through the days asks for nothing ahead: a neighbour is fetched once the user stays this long. */
export const SETTLE_MS = 300;
export const KEEP_MAX = 8;

const kept = new Map<string, { data: CalendarData; at: number }>();
let changes = 0;
let up = false;
let changedAt = -Infinity;
let calmFrom = 0;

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

function drop(): void {
  changes++;
  kept.clear();
}

/** Something changed: everything kept is out of date, and so is every answer still on its way. */
export function forgetKept(): void {
  drop();
  const now = Date.now();
  if (now - changedAt < SAME_MS) return;
  if (now - changedAt < CALM_MS) calmFrom = now + CALM_MS;
  changedAt = now;
}

/** Whether the server's "visits changed" can reach this tab: components/CallerCorner.tsx holds that stream. */
export function signalUp(now: boolean): void {
  up = now;
  if (!up) drop();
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
  while ((!up || Date.now() < calmFrom) && !signal.aborted) await pause(SETTLE_MS);
  for (const { key, load } of neighbours) {
    const entry = kept.get(key);
    if (entry && Date.now() - entry.at < RENEW_MS) continue;
    await idle();
    if (signal.aborted || !up || !mayFetchAhead()) return;
    const keep = startKeeping(key);
    try {
      keep(await load(signal));
    } catch {
      // Only a head start: opening that day asks again and shows the error, if there still is one.
      return;
    }
  }
}
