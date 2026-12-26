import { useCallback } from "react";
import { api } from "./api.ts";
import type { Neighbour } from "./kept-days.ts";
import { ALL_SITES } from "./sites.ts";
import { addDays, fromClinicTime } from "./time.ts";
import { useCalendarData } from "./useCalendarData.ts";

const weekKey = (staffId: number | null, monday: string) => `week|${staffId}|${monday}`;

function weekOf(staffId: number, monday: string): Neighbour {
  const from = fromClinicTime(monday, 0).toISOString();
  const to = fromClinicTime(addDays(monday, 7), 0).toISOString();
  return {
    key: weekKey(staffId, monday),
    load: async (signal) => {
      const [appointments, schedules] = await Promise.all([
        api.appointments(ALL_SITES, from, to, staffId, signal),
        api.schedules(ALL_SITES, from, to, signal),
      ]);
      return { appointments, schedules: schedules.filter((b) => b.staffId === staffId) };
    },
  };
}

/**
 * One person's visits and schedule for a week starting on `monday`, in both clinics: a doctor who
 * works Monday in Turek and Tuesday in Poddębice shows both days. Refreshed every 30 s like the day.
 */
export function useWeekData(staffId: number | null, monday: string, enabled = true) {
  // Without a person the hook is off (see below), so the 0 is never asked for.
  const load = useCallback((signal: AbortSignal) => weekOf(staffId ?? 0, monday).load(signal), [staffId, monday]);
  const neighbours = useCallback(
    () => [weekOf(staffId ?? 0, addDays(monday, 7)), weekOf(staffId ?? 0, addDays(monday, -7))],
    [staffId, monday],
  );
  return useCalendarData(weekKey(staffId, monday), load, neighbours, enabled && staffId !== null);
}
