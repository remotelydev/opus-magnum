import type { PatternDay } from "./api.ts";
import { addDays } from "./time.ts";

/** ISO order: index 0 is Monday (weekday 1), index 6 is Sunday (weekday 7). */
export const WEEKDAY_NAMES = ["poniedziałek", "wtorek", "środa", "czwartek", "piątek", "sobota", "niedziela"] as const;

/** ISO weekday of a "YYYY-MM-DD" date: 1 = Monday ... 7 = Sunday. */
export function isoWeekday(date: string): number {
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

/** The Monday of the week a date falls in. */
export function mondayOf(date: string): string {
  return addDays(date, 1 - isoWeekday(date));
}

/** The first day on or after `date` that falls on an ISO weekday (1 = Monday ... 7 = Sunday). */
export function nextWeekday(date: string, weekday: number): string {
  return addDays(date, (weekday - isoWeekday(date) + 7) % 7);
}

/** The last day of the month `months` after the month of `date`. */
export function endOfMonthAfter(date: string, months: number): string {
  const [y, m] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + months + 1, 0)).toISOString().slice(0, 10);
}

/** Hours per week of a pattern, e.g. 37.5; a range every other week counts half. */
export function weeklyHours(days: Pick<PatternDay, "starts" | "ends" | "everyWeeks">[]): number {
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  return days.reduce((sum, d) => sum + Math.max(0, minutes(d.ends) - minutes(d.starts)) / (d.everyWeeks ?? 1), 0) / 60;
}

/**
 * "Przedłuż grafik": the days to lay out for a person so their hours reach `until`, starting the day
 * after their last day with hours (never before today), so hours already entered are never replaced.
 * Null when nothing is missing.
 */
export function extendRange(lastDay: string | null, today: string, until: string): { from: string; to: string } | null {
  const from = lastDay && lastDay >= today ? addDays(lastDay, 1) : today;
  return from <= until ? { from, to: until } : null;
}
