import { useCallback, useMemo, useState } from "react";
import { api, type Appointment, type ScheduleBlock } from "./api.ts";
import { useRefresh } from "./refresh.ts";
import { addDays, fromClinicTime } from "./time.ts";
import { useVisitsChanged } from "./visit-changes.ts";

/**
 * One site's visits and schedules for one day, refreshed every 30 s. Shared by the calendar and the
 * staff panel, so both know who works that day from a single request.
 */
export function useDayData(site: string, date: string, enabled = true) {
  const key = `${site}|${date}`;
  const [data, setData] = useState<{ key: string; appointments: Appointment[]; schedules: ScheduleBlock[] }>({
    key: "",
    appointments: [],
    schedules: [],
  });
  const [error, setError] = useState<string | null>(null);

  const range = useMemo(
    () => ({ from: fromClinicTime(date, 0).toISOString(), to: fromClinicTime(addDays(date, 1), 0).toISOString() }),
    [date],
  );

  const load = useCallback(
    async (signal: AbortSignal) => {
      const [appointments, schedules] = await Promise.all([
        api.appointments(site, range.from, range.to, undefined, signal),
        api.schedules(site, range.from, range.to, signal),
      ]);
      if (signal.aborted) return;
      setData({ key, appointments, schedules });
      setError(null);
    },
    [site, range, key],
  );
  const onError = useCallback((e: Error) => setError(e.message), []);
  const reload = useRefresh(load, onError, enabled);

  useVisitsChanged(reload, enabled);

  const loaded = data.key === key;
  return {
    loaded,
    appointments: loaded ? data.appointments : [],
    schedules: loaded ? data.schedules : [],
    error,
    reload,
  };
}
