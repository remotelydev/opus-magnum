// "Wszystkie" in the site switcher: both clinics on one calendar, each in its own colour.
import type { ScheduleBlock, Site, Staff } from "./api.ts";
import { fromClinicTime, toClinicTime } from "./time.ts";

/** The site switcher's value for both clinics at once; the API reads `site=all` the same way. */
export const ALL_SITES = "all";

const SITE_COLORS: Record<string, string> = { turek: "#2563eb", poddebice: "#ea580c" };
const FALLBACK = ["#7c3aed", "#0d9488", "#db2777"];

export function siteColor(siteId: string): string {
  return SITE_COLORS[siteId] ?? FALLBACK[[...siteId].reduce((n, c) => n + c.charCodeAt(0), 0) % FALLBACK.length]!;
}

export function siteName(sites: Site[], siteId: string): string {
  return sites.find((s) => s.id === siteId)?.name ?? siteId;
}

/** One calendar column: a person (every clinic's visits when "Wszystkie" is on). */
export interface CalendarColumn {
  key: string;
  staff: Staff;
  siteId: string | null;
}

/** One column per ticked person. */
export function calendarColumns(people: Staff[]): CalendarColumn[] {
  return people.map((s) => ({ key: String(s.id), staff: s, siteId: null }));
}

/**
 * Which clinic a new visit is in, read from the schedule, when the calendar shows both clinics.
 * - "schedule": the schedule has the column in exactly one clinic at that time: that clinic is filled in.
 * - "both": the schedule has it in both clinics then (Higieny on a Friday afternoon): nothing is filled in.
 * - "outside": no hours at that time (a calendar column such as Higieny), or none that day: nothing is filled in.
 * - "day": a person outside their hours on a day they work in one clinic: that clinic (one clinic a day).
 * With nothing filled in, reception has to pick the clinic before saving.
 */
export type SiteHint =
  | { siteId: string; reason: "schedule" | "day" }
  | { siteId: null; reason: "both" | "outside"; sites: string[] };

export function suggestSite(blocks: ScheduleBlock[], staff: Pick<Staff, "id" | "kind">, date: string, startMin: number): SiteHint {
  const at = fromClinicTime(date, startMin).getTime();
  const work = blocks.filter((b) => b.kind === "work" && b.staffId === staff.id);
  const now = [...new Set(work.filter((b) => Date.parse(b.startsAt) <= at && at < Date.parse(b.endsAt)).map((b) => b.siteId))];
  if (now.length === 1) return { siteId: now[0]!, reason: "schedule" };
  if (now.length > 1) return { siteId: null, reason: "both", sites: now };
  const day = [...new Set(work.filter((b) => toClinicTime(b.startsAt).date === date).map((b) => b.siteId))];
  if (staff.kind === "person" && day.length === 1) return { siteId: day[0]!, reason: "day" };
  return { siteId: null, reason: "outside", sites: day };
}
