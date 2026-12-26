import { useCallback } from "react";
import { api } from "./api.ts";
import type { Neighbour } from "./kept-days.ts";
import { addDays, fromClinicTime } from "./time.ts";
import { useCalendarData } from "./useCalendarData.ts";

function dayOf(site: string, date: string): Neighbour {
  const from = fromClinicTime(date, 0).toISOString();
  const to = fromClinicTime(addDays(date, 1), 0).toISOString();
  return {
    key: `${site}|${date}`,
    load: async (signal) => {
      const [appointments, schedules] = await Promise.all([
        api.appointments(site, from, to, undefined, signal),
        api.schedules(site, from, to, signal),
      ]);
      return { appointments, schedules };
    },
  };
}

/**
 * One site's visits and schedules for one day, refreshed every 30 s. Shared by the calendar and the
 * staff panel, so both know who works that day from a single request.
 */
export function useDayData(site: string, date: string, enabled = true) {
  const load = useCallback((signal: AbortSignal) => dayOf(site, date).load(signal), [site, date]);
  const neighbours = useCallback(() => [dayOf(site, addDays(date, 1)), dayOf(site, addDays(date, -1))], [site, date]);
  return useCalendarData(`${site}|${date}`, load, neighbours, enabled);
}
