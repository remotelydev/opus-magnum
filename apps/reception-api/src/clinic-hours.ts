// Opening hours as the clinic sets them in Horarium ("Godziny otwarcia": the week, holidays, changed days),
// for the bot's answers and the telephone's routing. Kept in memory and refreshed in the background, so no
// caller waits for Horarium. Until it has answered, the hours in config/default.json apply.
import type { DayHours, LocationConfig, WeekHours } from "./config.js";
import { horariumOpeningHours, resolveHorariumEnv, type HorariumSiteHours } from "./horarium.js";

export const REFRESH_MINUTES = 5;

const WEEK: (keyof WeekHours)[] = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

const hoursOf = (d: { open: boolean; opens: string | null; closes: string | null }): DayHours | null =>
  d.open && d.opens && d.closes ? { open: d.opens, close: d.closes } : null;

/** The site with Horarium's week, and every day that differs from that week as a changed date. */
export function withClinicHours(location: LocationConfig, site: HorariumSiteHours | undefined): LocationConfig {
  // A site with no hours entered at all keeps the file's.
  if (!site || !site.week.some((d) => d.open)) {
    return location;
  }
  const hours = Object.fromEntries(WEEK.map((day, i) => [day, hoursOf(site.week[i])])) as WeekHours;
  const changedDays: Record<string, DayHours | null> = {};
  for (const day of site.days) {
    const usual = hours[WEEK[(new Date(`${day.date}T12:00:00Z`).getUTCDay() + 6) % 7]];
    const actual = hoursOf(day);
    if (day.note !== null || usual?.open !== actual?.open || usual?.close !== actual?.close) {
      changedDays[day.date] = actual;
    }
  }
  return { ...location, hours, changedDays };
}

export function createClinicHours(onError: (error: unknown) => void) {
  let sites: HorariumSiteHours[] = [];
  const refresh = async () => {
    const env = resolveHorariumEnv();
    if (!env.ok) return;
    try {
      sites = (await horariumOpeningHours(env.config)).sites;
    } catch (error) {
      // The last answer stays.
      onError(error);
    }
  };
  let timer: NodeJS.Timeout | undefined;
  return {
    refresh,
    start() {
      void refresh();
      timer = setInterval(() => void refresh(), REFRESH_MINUTES * 60_000);
    },
    stop: () => clearInterval(timer),
    apply: (location: LocationConfig) => withClinicHours(location, sites.find((s) => s.id === location.id)),
  };
}
