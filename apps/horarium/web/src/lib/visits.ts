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
  // From the bot: confirmed in its own box in the panel ("Potwierdź wizytę"), or cancelled here.
  if (status === "tentative") return ["cancelled"];
  if (status === "arrived") return ["done", "cancelled"];
  const others = STATUS_ACTIONS.filter((s) => s !== status);
  return hasPatient && dayStarted && (status === "booked" || status === "confirmed") ? ["arrived", ...others] : others;
}

/**
 * What a status button says: a verb for what it does, not the status it sets ("Odwołana" on a red button read
 * as the visit's state). "booked" undoes: a confirmation, or a cancellation / no-show.
 */
export function statusActionLabel(target: AppointmentStatus, current: AppointmentStatus): string {
  switch (target) {
    case "arrived":
      return "Pacjent przyszedł";
    case "confirmed":
      return "Potwierdź";
    case "cancelled":
      return "Odwołaj";
    case "no_show":
      return "Nie przyszedł";
    case "done":
      return "Zakończ";
    case "booked":
      return current === "confirmed" ? "Cofnij potwierdzenie" : current === "cancelled" || current === "no_show" ? "Przywróć wizytę" : "Przywróć";
    default:
      return target;
  }
}

/** "Notatka w grafiku": a note in a doctor's column, with no patient (so no SMS) and no slot held. */
export const isNote = (a: Pick<Appointment, "kind">) => a.kind === "note";

/** What a calendar tile, the visit panel and the move dialog call it: the patient, the note's text, or a block. */
export function appointmentLabel(a: Pick<Appointment, "kind" | "notes" | "patientName" | "title">): string {
  if (isNote(a)) return a.notes?.trim() || "Notatka";
  return a.patientName ?? a.title ?? "Blokada";
}

/** A note looks like a yellow sticky note with a dashed edge, so nobody takes it for a patient's visit. */
export const NOTE_CLASSES =
  "border-dashed border-warning bg-[color-mix(in_srgb,var(--dp-warning)_18%,var(--dp-surface))] text-foreground";
