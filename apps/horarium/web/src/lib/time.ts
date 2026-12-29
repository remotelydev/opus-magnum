import { calendar } from "@opus-magnum/dentaplus-ui/tokens";

// All calendar maths happens in the clinic's time zone, whatever the browser is set to.
export const CLINIC_TZ = "Europe/Warsaw";
export const DAY_START_MIN = calendar.dayStartMinutes;
export const DAY_END_MIN = calendar.dayEndMinutes;
export const SLOT_MIN = calendar.slotMinutes;

const partsFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: CLINIC_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formattedParts(date: Date) {
  const p = Object.fromEntries(partsFmt.formatToParts(date).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

const HOUR_MS = 3_600_000;
// In these years Warsaw is a whole number of hours from UTC and its clock changes on a full UTC hour. So within one
// UTC hour the local date stays the same and only the minutes grow.
const FAST_FROM = Date.UTC(1950, 0, 1);
const FAST_TO = Date.UTC(2100, 0, 1);
const HOURS_MAX = 2000;
/** UTC hour -> the clinic's time when it starts. Formatting is slow, and the calendar asks for every visit on every draw. */
const hourStarts = new Map<number, { date: string; minutes: number }>();

function zonedParts(date: Date) {
  const ms = Number(date);
  // Other years and invalid dates (which throw) go the slow way.
  if (!(ms >= FAST_FROM && ms < FAST_TO)) return formattedParts(date);
  const hour = Math.floor(ms / HOUR_MS);
  let start = hourStarts.get(hour);
  if (!start) {
    start = formattedParts(new Date(hour * HOUR_MS));
    if (hourStarts.size >= HOURS_MAX) hourStarts.clear();
    hourStarts.set(hour, start);
  }
  return { date: start.date, minutes: start.minutes + Math.floor((ms - hour * HOUR_MS) / 60_000) };
}

/** "2026-12-01" for the clinic's current day. */
export function todayInClinic(now = new Date()): string {
  return zonedParts(now).date;
}

/** Minutes since local midnight and the local date of an instant. */
export function toClinicTime(iso: string | Date): { date: string; minutes: number } {
  return zonedParts(typeof iso === "string" ? new Date(iso) : iso);
}

/** Instant for a clinic-local date and minutes since midnight (handles DST). */
export function fromClinicTime(date: string, minutes: number): Date {
  const [y, m, d] = date.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, minutes);
  // Correct by the zone offset at the guess, then once more in case we crossed a DST switch.
  let utc = guess;
  for (let i = 0; i < 2; i++) {
    const local = zonedParts(new Date(utc));
    const [ly, lm, ld] = local.date.split("-").map(Number);
    const localAsUtc = Date.UTC(ly, lm - 1, ld, 0, local.minutes);
    utc += guess - localAsUtc;
  }
  return new Date(utc);
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

/** Start of the calendar slot at `offsetPx` from the top of a column: what a click there books. */
export function slotAt(offsetPx: number, pxPerMinute: number): number {
  const raw = DAY_START_MIN + offsetPx / pxPerMinute;
  return Math.min(Math.max(Math.floor(raw / SLOT_MIN) * SLOT_MIN, DAY_START_MIN), DAY_END_MIN - SLOT_MIN);
}

/**
 * Where the "now" line goes on a calendar day: minutes from DAY_START_MIN, or null when `date` is not the
 * clinic's today or the time is outside the calendar's hours.
 */
export function nowLineAt(date: string, now = new Date()): number | null {
  const t = toClinicTime(now);
  if (t.date !== date || t.minutes < DAY_START_MIN || t.minutes > DAY_END_MIN) return null;
  return t.minutes - DAY_START_MIN;
}

export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function parseHhmm(text: string): number | null {
  const match = /^(\d{1,2})[:.](\d{2})$/.exec(text.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  return h < 24 && m < 60 ? h * 60 + m : null;
}

const dayFmt = new Intl.DateTimeFormat("pl-PL", {
  timeZone: "UTC",
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});

export function formatDay(date: string): string {
  return dayFmt.format(new Date(`${date}T12:00:00Z`));
}

export interface Placed<T> {
  item: T;
  top: number;
  height: number;
  lane: number;
  lanes: number;
  /** Items that overlap, directly or through others, share a cluster number (and the lane count). */
  cluster: number;
}

/**
 * Lay out one calendar column: position by time, and split overlapping items into side-by-side
 * lanes (e.g. a cancelled visit under a new one). top/height are in minutes from DAY_START_MIN.
 */
export function layoutColumn<T extends { startMin: number; endMin: number }>(items: T[]): Placed<T>[] {
  const sorted = [...items].sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
  const placed: Placed<T>[] = [];
  let cluster: Placed<T>[] = [];
  let clusterEnd = -Infinity;
  let laneEnds: number[] = [];
  let clusterNo = -1;

  const flush = () => {
    for (const p of cluster) p.lanes = laneEnds.length;
    cluster = [];
    laneEnds = [];
  };

  for (const item of sorted) {
    if (item.startMin >= clusterEnd) {
      flush();
      clusterEnd = -Infinity;
      clusterNo++;
    }
    let lane = laneEnds.findIndex((end) => end <= item.startMin);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(item.endMin);
    } else {
      laneEnds[lane] = item.endMin;
    }
    const top = Math.max(item.startMin, DAY_START_MIN) - DAY_START_MIN;
    const bottom = Math.min(item.endMin, DAY_END_MIN) - DAY_START_MIN;
    const p: Placed<T> = { item, top, height: Math.max(bottom - top, SLOT_MIN), lane, lanes: 1, cluster: clusterNo };
    cluster.push(p);
    placed.push(p);
    clusterEnd = Math.max(clusterEnd, item.endMin);
  }
  flush();
  return placed;
}

/** Share of a column, on its right, that cancelled and no-show visits take. The rest of their time stays
 *  free, so a new patient can be booked in a cancelled visit's place with one click. */
export const CANCELLED_BAND = 0.4;
/** Empty strip on the right of every column (px): a click there beside a visit books a second visit at that
 *  time ("podwójna wizyta"). */
export const DOUBLE_GUTTER_PX = 18;

export interface PlacedVisit<T> extends Placed<T> {
  /** Left edge and width as fractions of the column's width (without the gutter). */
  left: number;
  width: number;
}

/**
 * Lay out a column's visits. Live visits share the column in lanes (double visits side by side); cancelled
 * and no-show ones sit in a narrow band on the right, and live visits beside them leave that band free.
 */
export function layoutVisits<T extends { startMin: number; endMin: number; live: boolean }>(items: T[]): PlacedVisit<T>[] {
  const dead = layoutColumn(items.filter((i) => !i.live));
  const live = layoutColumn(items.filter((i) => i.live));
  const narrowed = new Set<number>();
  for (const p of live) {
    if (dead.some((d) => d.item.startMin < p.item.endMin && d.item.endMin > p.item.startMin)) narrowed.add(p.cluster);
  }
  return [
    ...dead.map((p) => ({ ...p, left: 1 - CANCELLED_BAND + (p.lane * CANCELLED_BAND) / p.lanes, width: CANCELLED_BAND / p.lanes })),
    ...live.map((p) => {
      const area = narrowed.has(p.cluster) ? 1 - CANCELLED_BAND : 1;
      return { ...p, left: (p.lane * area) / p.lanes, width: area / p.lanes };
    }),
  ];
}

/** True when a live visit takes the given minute: a click beside it books a double visit. `blocks: false`
 *  (a note in the calendar) is live on screen but never makes the time taken. */
export const liveVisitAt = (items: { startMin: number; endMin: number; live: boolean; blocks?: boolean }[], minute: number) =>
  items.some((i) => (i.blocks ?? i.live) && i.startMin <= minute && i.endMin > minute);

/**
 * The part of an entry drawn on one day, in minutes of that day: a block over several days ("Blokada") runs from
 * the top of the calendar on the days after its start and to the bottom on the days before its end. Null when
 * nothing of it falls within the calendar's hours that day.
 */
export function minutesOnDay(startsAt: string, endsAt: string, date: string): { startMin: number; endMin: number } | null {
  const start = toClinicTime(startsAt);
  const end = toClinicTime(endsAt);
  if (start.date > date || end.date < date) return null;
  const startMin = start.date === date ? start.minutes : DAY_START_MIN;
  const endMin = end.date === date ? end.minutes : DAY_END_MIN;
  if (Math.min(endMin, DAY_END_MIN) <= Math.max(startMin, DAY_START_MIN)) return null;
  return { startMin, endMin };
}

/** True when a block ("Blokada") covers the minute: a click there opens the block, it never books a visit. */
export const lockedAt = (items: { startMin: number; endMin: number; live: boolean; locks?: boolean }[], minute: number) =>
  items.some((i) => i.locks && i.live && i.startMin <= minute && i.endMin > minute);

/** Statuses that no longer hold their time in the calendar. */
export const isLiveStatus = (status: string) => status !== "cancelled" && status !== "no_show" && status !== "deleted";
