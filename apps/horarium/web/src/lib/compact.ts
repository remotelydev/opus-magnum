// "Kompaktowy": the calendar on a phone, as reception builds schedules. Several people at once, a week
// at a time: for each day, who works, at which hours and where, and how full their hours are.
import type { Appointment, ScheduleBlock } from "./api.ts";
import { addDays, toClinicTime } from "./time.ts";

type Block = Pick<ScheduleBlock, "staffId" | "siteId" | "startsAt" | "endsAt" | "kind">;
type Visit = Pick<Appointment, "staffId" | "siteId" | "startsAt" | "endsAt" | "status" | "kind">;

/** A stretch of a day in minutes since midnight. */
export interface Span {
  from: number;
  to: number;
}

/** One person on one day of the compact view. */
export interface CompactRow {
  staffId: number;
  /** Work hours, in order; empty when the person only has visits (or an absence) that day. */
  work: Array<Span & { siteId: string }>;
  /** Visits booked with them (not cancelled; notes in the calendar left out). */
  visits: Span[];
  /** An absence covers part or all of the day. */
  absent: boolean;
  /** "8:00–16:00" or "8:00–12:00, 13:00–18:00"; empty without work hours. */
  hours: string;
  /** Minutes of their work hours taken by visits, 0–1; null without work hours. */
  booked: number | null;
}

export interface CompactDay {
  date: string;
  /** The chosen people with something that day (work, a visit or an absence), in the order given. */
  rows: CompactRow[];
  /** The chosen people with nothing that day. */
  off: number[];
}

const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;

/** The part of [startsAt, endsAt) that falls on `date`, or null. */
function onDay(date: string, startsAt: string, endsAt: string): Span | null {
  const s = toClinicTime(startsAt);
  const e = toClinicTime(endsAt);
  if (s.date > date || e.date < date) return null;
  const from = s.date === date ? s.minutes : 0;
  const to = e.date === date ? e.minutes : 24 * 60;
  return to > from ? { from, to } : null;
}

/** Minutes covered by the spans, overlaps counted once. */
function covered(spans: Span[]): number {
  let total = 0;
  let end = -1;
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    const from = Math.max(s.from, end);
    if (s.to > from) total += s.to - from;
    end = Math.max(end, s.to);
  }
  return total;
}

/** Minutes of `visits` that fall inside `work`. */
function bookedMinutes(work: Span[], visits: Span[]): number {
  const clipped: Span[] = [];
  for (const v of visits) {
    for (const w of work) {
      const from = Math.max(v.from, w.from);
      const to = Math.min(v.to, w.to);
      if (to > from) clipped.push({ from, to });
    }
  }
  return covered(clipped);
}

/** Each day's rows for the chosen people (`staffIds`, in display order). */
export function compactDays(dates: string[], staffIds: number[], schedules: Block[], appointments: Visit[]): CompactDay[] {
  return dates.map((date) => {
    const rows: CompactRow[] = [];
    const off: number[] = [];
    for (const staffId of staffIds) {
      const work: CompactRow["work"] = [];
      let absent = false;
      for (const b of schedules) {
        if (b.staffId !== staffId) continue;
        const span = onDay(date, b.startsAt, b.endsAt);
        if (!span) continue;
        if (b.kind === "absence") absent = true;
        else work.push({ ...span, siteId: b.siteId });
      }
      const visits: Span[] = [];
      for (const a of appointments) {
        if (a.staffId !== staffId || a.status === "cancelled" || a.kind === "note") continue;
        if (toClinicTime(a.startsAt).date !== date) continue;
        const span = onDay(date, a.startsAt, a.endsAt);
        if (span) visits.push(span);
      }
      if (!work.length && !visits.length && !absent) {
        off.push(staffId);
        continue;
      }
      work.sort((a, b) => a.from - b.from);
      visits.sort((a, b) => a.from - b.from);
      const workMinutes = covered(work);
      rows.push({
        staffId,
        work,
        visits,
        absent,
        hours: work.map((w) => `${hm(w.from)}–${hm(w.to)}`).join(", "),
        booked: workMinutes ? Math.min(1, bookedMinutes(work, visits) / workMinutes) : null,
      });
    }
    return { date, rows, off };
  });
}

/**
 * The hours the bars span: from the earliest start to the latest end in the view, to whole hours,
 * at least 8:00–18:00 wide so a short day does not stretch across the screen.
 */
export function compactAxis(days: CompactDay[]): Span {
  let from = Infinity;
  let to = -Infinity;
  for (const d of days) {
    for (const r of d.rows) {
      for (const s of [...r.work, ...r.visits]) {
        from = Math.min(from, s.from);
        to = Math.max(to, s.to);
      }
    }
  }
  if (from === Infinity) return { from: 8 * 60, to: 18 * 60 };
  return { from: Math.min(8 * 60, Math.floor(from / 60) * 60), to: Math.max(18 * 60, Math.ceil(to / 60) * 60) };
}

/** The week's days from Monday; Sunday only when one of the chosen people has something then. */
export function compactWeek(monday: string, staffIds: number[], schedules: Block[], appointments: Visit[]): CompactDay[] {
  const all = compactDays(Array.from({ length: 7 }, (_, i) => addDays(monday, i)), staffIds, schedules, appointments);
  return all[6]!.rows.length ? all : all.slice(0, 6);
}

/**
 * Who counts as "wg grafiku" for a week: anyone with work hours or a visit on any of its days, so the
 * compact view starts with everyone who is in that week.
 */
export function workingInWeek(monday: string, schedules: Block[], appointments: Visit[]): Set<number> {
  const ids = new Set<number>();
  const end = addDays(monday, 7);
  for (const b of schedules) {
    if (b.kind !== "work") continue;
    const s = toClinicTime(b.startsAt).date;
    const e = toClinicTime(b.endsAt);
    if (s < end && (e.date > monday || (e.date === monday && e.minutes > 0))) ids.add(b.staffId);
  }
  for (const a of appointments) {
    if (a.status === "cancelled" || a.kind === "note") continue;
    const d = toClinicTime(a.startsAt).date;
    if (d >= monday && d < end) ids.add(a.staffId);
  }
  return ids;
}

const SHORT_WEEKDAYS = ["Pon", "Wt", "Śr", "Czw", "Pt", "Sob", "Niedz"];

/** "Pon 14.12" for a day's heading. */
export function compactDayLabel(date: string): string {
  const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
  return `${SHORT_WEEKDAYS[(wd + 6) % 7]} ${Number(date.slice(8))}.${date.slice(5, 7)}`;
}

/** "Kompaktowy" on or off, remembered per browser. */
const COMPACT_KEY = "horarium.calendarCompact";

export function readCompact(): boolean {
  try {
    return localStorage.getItem(COMPACT_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveCompact(on: boolean): void {
  try {
    if (on) localStorage.setItem(COMPACT_KEY, "1");
    else localStorage.removeItem(COMPACT_KEY);
  } catch {
    /* private mode: the choice lasts until reload */
  }
}
