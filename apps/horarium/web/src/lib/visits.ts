import type { Appointment } from "./api.ts";

/**
 * A patient's visits split into what is still ahead and what is history. A visit closed or marked
 * "nie przyszedł" is history even before its booked time, so a visit finished early (or closed ahead
 * of time) shows with the earlier ones, not as upcoming. Both lists keep the input order (newest first).
 */
export function splitVisits<T extends Pick<Appointment, "startsAt" | "status">>(visits: T[], now: number): { upcoming: T[]; past: T[] } {
  const isPast = (a: T) => a.status === "done" || a.status === "no_show" || new Date(a.startsAt).getTime() < now;
  return { upcoming: visits.filter((a) => !isPast(a)), past: visits.filter(isPast) };
}
