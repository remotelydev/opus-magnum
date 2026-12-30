import { useCallback } from "react";
import { api } from "./api.ts";
import type { Neighbour } from "./kept-days.ts";
import { ALL_SITES, onlySite } from "./sites.ts";
import { addDays, fromClinicTime } from "./time.ts";
import { useCalendarData } from "./useCalendarData.ts";

const weekKey = (site: string, staffId: number | null, monday: string) => `week|${site}|${staffId}|${monday}`;

function weekOf(site: string, staffId: number, monday: string): Neighbour {
  const from = fromClinicTime(monday, 0).toISOString();
  const to = fromClinicTime(addDays(monday, 7), 0).toISOString();
  return {
    key: weekKey(site, staffId, monday),
    load: async (signal) => {
      const [appointments, schedules] = await Promise.all([
        api.appointments(ALL_SITES, from, to, staffId, signal),
        api.schedules(ALL_SITES, from, to, signal),
      ]);
      return {
        appointments: onlySite(appointments, site),
        schedules: onlySite(schedules.filter((b) => b.staffId === staffId), site),
      };
    },
  };
}

/**
 * One person's visits and schedule for a week starting on `monday`, in the clinic chosen in the switcher.
 * With "Wszystkie" both clinics: a doctor who works Monday in Turek and Tuesday in Poddębice shows both days.
 * With one clinic only its hours: Higieny in Turek do not show Poddębice's Friday hours, which made a click
 * there look like a Turek slot. Refreshed every 30 s like the day.
 */
export function useWeekData(site: string, staffId: number | null, monday: string, enabled = true) {
  // Without a person the hook is off (see below), so the 0 is never asked for.
  const load = useCallback((signal: AbortSignal) => weekOf(site, staffId ?? 0, monday).load(signal), [site, staffId, monday]);
  const neighbours = useCallback(
    () => [weekOf(site, staffId ?? 0, addDays(monday, 7)), weekOf(site, staffId ?? 0, addDays(monday, -7))],
    [site, staffId, monday],
  );
  return useCalendarData(weekKey(site, staffId, monday), load, neighbours, enabled && staffId !== null);
}
