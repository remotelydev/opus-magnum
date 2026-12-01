import type { Appointment, AppointmentStatus } from "./api.ts";

/**
 * A patient's visits split into what is still ahead and what is history. A visit closed or marked
 * "nie przyszedł" is history even before its booked time, so a visit finished early (or closed ahead
 * of time) shows with the earlier ones, not as upcoming. Both lists keep the input order (newest first).
 */
export function splitVisits<T extends Pick<Appointment, "startsAt" | "status">>(visits: T[], now: number): { upcoming: T[]; past: T[] } {
  const isPast = (a: T) => a.status === "done" || a.status === "no_show" || new Date(a.startsAt).getTime() < now;
  return { upcoming: visits.filter((a) => !isPast(a)), past: visits.filter(isPast) };
}

const STATUS_ACTIONS: AppointmentStatus[] = ["confirmed", "done", "no_show", "cancelled", "booked"];

/**
 * The status buttons reception sees. "Obecny" is the quick one: the patient walked in. It is offered on
 * the visit's day (or later, for one never closed), never ahead of time. Once the patient is in, "nie
 * przyszedł", "potwierdzona" and "przywróć" no longer fit: "Cofnij „Obecny”" takes it back to confirmed.
 */
export function statusActions(status: AppointmentStatus, hasPatient: boolean, dayStarted: boolean): AppointmentStatus[] {
  if (status === "arrived") return ["done", "cancelled"];
  const others = STATUS_ACTIONS.filter((s) => s !== status);
  return hasPatient && dayStarted && (status === "booked" || status === "confirmed") ? ["arrived", ...others] : others;
}
