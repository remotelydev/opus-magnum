import type { Appointment, AppointmentStatus } from "./api.ts";
import { formatMinutes, toClinicTime } from "./time.ts";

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

/** "Blokada": a doctor's time closed for a chosen period (may span days), with an optional note. No visit goes in. */
export const isBlock = (a: Pick<Appointment, "kind">) => a.kind === "block";

/** What a calendar tile, the visit panel and the move dialog call it: the patient, the note's text, or a block. */
export function appointmentLabel(a: Pick<Appointment, "kind" | "notes" | "patientName" | "title">): string {
  if (isNote(a)) return a.notes?.trim() || "Notatka";
  if (isBlock(a)) return a.notes?.trim() || "Blokada";
  return a.patientName ?? a.title ?? "Blokada";
}

/** A note looks like a yellow sticky note with a dashed edge, so nobody takes it for a patient's visit. */
export const NOTE_CLASSES =
  "border-dashed border-warning bg-[color-mix(in_srgb,var(--dp-warning)_18%,var(--dp-surface))] text-foreground";

/** A block is grey and hatched, like time off, so it reads as "closed" at a glance and never as a visit. */
export const BLOCK_CLASSES = "calendar-blocked border-solid border-muted-foreground text-foreground";

/** The tile's look: a note, a block, or the visit's status colour. */
export const tileClasses = (a: Pick<Appointment, "kind" | "status">, statusClasses: (s: Appointment["status"]) => string) =>
  isNote(a) ? NOTE_CLASSES : isBlock(a) ? BLOCK_CLASSES : statusClasses(a.status);

/** "2.01" from "2027-01-02". */
const shortDay = (date: string) => `${Number(date.slice(8, 10))}.${date.slice(5, 7)}`;

/** A block's period as reception reads it: "29.12 · 14:00–18:00", or "29.12 14:00 – 2.01 18:00" over several days. */
export function blockRange(a: Pick<Appointment, "startsAt" | "endsAt">): string {
  const start = toClinicTime(a.startsAt);
  const end = toClinicTime(a.endsAt);
  return start.date === end.date
    ? `${shortDay(start.date)} · ${formatMinutes(start.minutes)}–${formatMinutes(end.minutes)}`
    : `${shortDay(start.date)} ${formatMinutes(start.minutes)} – ${shortDay(end.date)} ${formatMinutes(end.minutes)}`;
}
