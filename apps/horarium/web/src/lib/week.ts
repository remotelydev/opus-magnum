// The week view: one person's seven days side by side, in both clinics, as in Versum.
import type { Appointment, ScheduleBlock } from "./api.ts";
import { mondayOf } from "./schedule.ts";
import { addDays, toClinicTime } from "./time.ts";

export { mondayOf };

/** "Dzień" or "Tydzień" in the calendar header; remembered per browser. */
export type CalendarMode = "day" | "week";

const MODE_KEY = "horarium.calendarMode";

export function readMode(): CalendarMode {
  try {
    return localStorage.getItem(MODE_KEY) === "week" ? "week" : "day";
  } catch {
    return "day";
  }
}

export function saveMode(mode: CalendarMode): void {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    /* private mode: the choice lasts until reload */
  }
}

type Block = Pick<ScheduleBlock, "siteId" | "startsAt" | "endsAt" | "kind">;
type Visit = Pick<Appointment, "startsAt" | "status">;

/**
 * The days of the week from Monday. Sunday only when the person has hours or a visit then, so a
 * tablet does not give a seventh of its width to a day the clinic is closed.
 */
export function weekDays(monday: string, schedules: Block[], appointments: Visit[]): string[] {
  const days = Array.from({ length: 6 }, (_, i) => addDays(monday, i));
  const sunday = addDays(monday, 6);
  const busy =
    schedules.some((b) => b.kind === "work" && toClinicTime(b.startsAt).date === sunday) ||
    appointments.some((a) => a.status !== "cancelled" && toClinicTime(a.startsAt).date === sunday);
  return busy ? [...days, sunday] : days;
}

const shortFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "UTC", day: "numeric", month: "long" });
const yearFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });

/** "1–7 grudnia 2026", "28 grudnia 2026 – 3 stycznia 2027", "30 listopada – 6 grudnia 2026". */
export function formatWeek(monday: string): string {
  const sunday = addDays(monday, 6);
  const d = (x: string) => new Date(`${x}T12:00:00Z`);
  if (monday.slice(0, 4) !== sunday.slice(0, 4)) return `${yearFmt.format(d(monday))} – ${yearFmt.format(d(sunday))}`;
  if (monday.slice(0, 7) !== sunday.slice(0, 7)) return `${shortFmt.format(d(monday))} – ${yearFmt.format(d(sunday))}`;
  return `${Number(monday.slice(8))}–${yearFmt.format(d(sunday))}`;
}

const SHORT_WEEKDAYS = ["pon.", "wt.", "śr.", "czw.", "pt.", "sob.", "niedz."];

/** "pon. 1.12" for a column header. */
export function dayLabel(date: string): string {
  const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
  return `${SHORT_WEEKDAYS[(wd + 6) % 7]} ${Number(date.slice(8))}.${date.slice(5, 7)}`;
}

/** What the person does on a day: where and when they work, or that they are away. */
export interface DayPlan {
  /** Clinic of the day's work hours (one clinic a day); null on a day off. */
  siteId: string | null;
  /** "8:00–16:00" or "8:00–12:00, 13:00–18:00"; empty on a day off. */
  hours: string;
  /** An absence covers part or all of the day. */
  absent: boolean;
}

const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;

/** The person's day from their schedule blocks (already filtered to that person). */
export function dayPlan(date: string, schedules: Block[]): DayPlan {
  const ranges: Array<[number, number, string]> = [];
  let absent = false;
  for (const b of schedules) {
    const s = toClinicTime(b.startsAt);
    const e = toClinicTime(b.endsAt);
    if (s.date > date || e.date < date) continue;
    const from = s.date === date ? s.minutes : 0;
    const to = e.date === date ? e.minutes : 24 * 60;
    if (to <= from) continue;
    if (b.kind === "absence") absent = true;
    else ranges.push([from, to, b.siteId]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  return {
    siteId: ranges[0]?.[2] ?? null,
    hours: ranges.map(([a, b]) => `${hm(a)}–${hm(b)}`).join(", "),
    absent,
  };
}

/**
 * The clinic a visit moved to this time goes to: the work hours that cover it, else the clinic the person
 * works at that day, else `fallback` (the visit's own clinic). When hours in both clinics cover it
 * (Higieny on a Turek-week Friday afternoon) or the person works in both that day, the visit keeps its own.
 */
export function siteAt(date: string, minutes: number, schedules: Block[], fallback: string): string {
  const covering: string[] = [];
  const sameDay: string[] = [];
  for (const b of schedules) {
    if (b.kind !== "work") continue;
    const s = toClinicTime(b.startsAt);
    const e = toClinicTime(b.endsAt);
    if (s.date > date || e.date < date) continue;
    const from = s.date === date ? s.minutes : 0;
    const to = e.date === date ? e.minutes : 24 * 60;
    if (minutes >= from && minutes < to) covering.push(b.siteId);
    sameDay.push(b.siteId);
  }
  for (const sites of [covering, sameDay]) {
    if (!sites.length) continue;
    return sites.includes(fallback) ? fallback : sites[0]!;
  }
  return fallback;
}
