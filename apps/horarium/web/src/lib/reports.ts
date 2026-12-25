// Helpers for the statistics screen: date ranges, durations and the Excel download.
import { addDays } from "./time.ts";

/** How long the statistics period is: one day, week, month or year, or any range typed by hand. */
export type Unit = "day" | "week" | "month" | "year" | "range";
export const UNIT_LABEL: Record<Unit, string> = { day: "Dzień", week: "Tydzień", month: "Miesiąc", year: "Rok", range: "Zakres" };

/**
 * The period on screen. For a day, week, month or year, `anchor` is any date inside it (what the user
 * typed or stepped to); for a range, `from` and `to` are its first and last day.
 */
export type Period = { unit: Exclude<Unit, "range">; anchor: string } | { unit: "range"; from: string; to: string };

const pad = (n: number) => String(n).padStart(2, "0");
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Moves a date by whole months, keeping the day where the month has it (31 Jan + 1 → 28 Feb). */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const yy = Math.floor(total / 12);
  const mm = (total % 12) + 1;
  return `${yy}-${pad(mm)}-${pad(Math.min(d, daysInMonth(yy, mm)))}`;
}

/** Whole days between two dates, `to` included: 1 for a single day. */
export function rangeDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000) + 1;
}

/**
 * The clinic days a period covers. A day, week (from Monday), month or year in full, except that the
 * one still running ends today: there is nothing to count after it.
 */
export function periodRange(period: Period, today: string): { from: string; to: string } {
  if (period.unit === "range") return { from: period.from, to: period.to };
  const a = period.anchor;
  const [y, m] = a.split("-").map(Number);
  let from: string;
  let to: string;
  switch (period.unit) {
    case "day":
      from = to = a;
      break;
    case "week": {
      const weekday = (new Date(`${a}T12:00:00Z`).getUTCDay() + 6) % 7;
      from = addDays(a, -weekday);
      to = addDays(from, 6);
      break;
    }
    case "month":
      from = `${y}-${pad(m)}-01`;
      to = `${y}-${pad(m)}-${pad(daysInMonth(y, m))}`;
      break;
    case "year":
      from = `${y}-01-01`;
      to = `${y}-12-31`;
      break;
  }
  return { from, to: from <= today && to > today ? today : to };
}

/**
 * The period before (-1) or after (+1): a day, week, month or year further, and a typed range by its
 * own length (1–14 Dec → 15–28 Dec).
 */
export function stepPeriod(period: Period, by: -1 | 1): Period {
  switch (period.unit) {
    case "day":
      return { ...period, anchor: addDays(period.anchor, by) };
    case "week":
      return { ...period, anchor: addDays(period.anchor, 7 * by) };
    case "month":
      return { ...period, anchor: addMonths(period.anchor, by) };
    case "year":
      return { ...period, anchor: addMonths(period.anchor, 12 * by) };
    case "range": {
      const { from, to } = period;
      // Whole months stay whole months (1 Jan–31 Mar → 1 Apr–30 Jun), whatever their lengths.
      const [fy, fm, fd] = from.split("-").map(Number);
      const [ty, tm, td] = to.split("-").map(Number);
      if (fd === 1 && td === daysInMonth(ty, tm)) {
        const months = ty * 12 + tm - (fy * 12 + fm) + 1;
        const start = addMonths(from, months * by);
        const end = addDays(addMonths(start, months), -1);
        return { unit: "range", from: start, to: end };
      }
      const days = rangeDays(from, to) * by;
      return { unit: "range", from: addDays(from, days), to: addDays(to, days) };
    }
  }
}

/** The same kind of period around today: what "Dziś" goes back to. */
export function currentPeriod(period: Period, today: string): Period {
  if (period.unit !== "range") return { unit: period.unit, anchor: today };
  const days = rangeDays(period.from, period.to);
  return { unit: "range", from: addDays(today, 1 - days), to: today };
}

/** Another length for the period on screen, starting from where it is now. */
export function switchUnit(period: Period, unit: Unit, today: string): Period {
  const { from, to } = periodRange(period, today);
  if (unit === "range") return { unit, from, to };
  // From a typed range, the day/week/month around its end; otherwise keep the date the user is at.
  return { unit, anchor: period.unit === "range" ? to : period.anchor };
}

/**
 * A date typed by hand, as people write it in Poland: "5.12.2026", "05.12.26", "5.12" (this year),
 * "5 12 2026", "5/12/2026" or "2026-12-05". Null when it is not a real day.
 */
export function parseDate(text: string, today: string): string | null {
  const t = text.trim();
  let y: number;
  let m: number;
  let d: number;
  const iso = /^(\d{4})[-./ ](\d{1,2})[-./ ](\d{1,2})$/.exec(t);
  const pl = /^(\d{1,2})[-./ ]+(\d{1,2})(?:[-./ ]+(\d{2}|\d{4}))?\.?$/.exec(t);
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (pl) {
    [d, m] = [Number(pl[1]), Number(pl[2])];
    y = pl[3] === undefined ? Number(today.slice(0, 4)) : pl[3].length === 2 ? 2000 + Number(pl[3]) : Number(pl[3]);
  } else return null;
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m) || y < 1900 || y > 2200) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** "2026-12-05" → "05.12.2026", how the date fields show it. */
export function formatDate(date: string): string {
  const [y, m, d] = date.split("-");
  return `${d}.${m}.${y}`;
}

const MONTHS = ["styczeń", "luty", "marzec", "kwiecień", "maj", "czerwiec", "lipiec", "sierpień", "wrzesień", "październik", "listopad", "grudzień"];
const WEEKDAYS = ["niedziela", "poniedziałek", "wtorek", "środa", "czwartek", "piątek", "sobota"];

/** What the period is, in words beside the date: "grudzień 2026", "7.12 – 13.12.2026", "sobota". */
export function describePeriod(period: Period, today: string): string {
  const { from, to } = periodRange(period, today);
  const [y, m] = from.split("-").map(Number);
  const short = (date: string) => formatDate(date).slice(0, 5);
  const span = from.slice(0, 4) === to.slice(0, 4) ? `${short(from)} – ${formatDate(to)}` : `${formatDate(from)} – ${formatDate(to)}`;
  switch (period.unit) {
    case "day":
      return from === today ? "dziś" : WEEKDAYS[new Date(`${from}T12:00:00Z`).getUTCDay()];
    case "week":
      return span;
    case "month":
      return `${MONTHS[m - 1]} ${y}`;
    case "year":
      return String(y);
    case "range": {
      const n = rangeDays(from, to);
      return n === 1 ? "1 dzień" : `${n} dni`;
    }
  }
}

/** 135 → "2 h 15 min", 45 → "45 min", 0 → "0 min" (as Versum writes it). */
export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

const cashTimeFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", dateStyle: "short", timeStyle: "short" });

/** "1.12.2026, 08:30". One formatter for all rows: toLocaleString with options builds a new one per call. */
export const formatCashTime = (iso: string) => cashTimeFmt.format(new Date(iso));

/** "12,5%"; a dash when there is nothing to divide by. */
export function percent(part: number, whole: number): string {
  if (!whole) return "—";
  return `${(Math.round((part / whole) * 1000) / 10).toLocaleString("pl-PL")}%`;
}

/**
 * A table as CSV that Excel opens straight away in Polish settings: semicolons, decimal commas, UTF-8
 * with a byte-order mark so "ę" and "ł" survive.
 */
export function toCsv(rows: (string | number)[][]): string {
  const cell = (v: string | number) => {
    const text = typeof v === "number" ? String(v).replace(".", ",") : v;
    return /[";\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return "﻿" + rows.map((r) => r.map(cell).join(";")).join("\r\n") + "\r\n";
}

export function downloadCsv(name: string, rows: (string | number)[][]): void {
  const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
