import { useCallback, useMemo, useState } from "react";
import { api, type Appointment, type ScheduleBlock } from "./api.ts";
import { useRefresh } from "./refresh.ts";
import { ALL_SITES } from "./sites.ts";
import { addDays, fromClinicTime } from "./time.ts";
import { useVisitsChanged } from "./visit-changes.ts";

/**
 * One person's visits and schedule for a week starting on `monday`, in both clinics: a doctor who
 * works Monday in Turek and Tuesday in Poddębice shows both days. Refreshed every 30 s like the day.
 */
export function useWeekData(staffId: number | null, monday: string, enabled = true) {
  const key = `${staffId}|${monday}`;
  const [data, setData] = useState<{ key: string; appointments: Appointment[]; schedules: ScheduleBlock[] }>({
    key: "",
    appointments: [],
    schedules: [],
  });
  const [error, setError] = useState<string | null>(null);

  const range = useMemo(
    () => ({ from: fromClinicTime(monday, 0).toISOString(), to: fromClinicTime(addDays(monday, 7), 0).toISOString() }),
    [monday],
  );

  const load = useCallback(
    async (signal: AbortSignal) => {
      if (staffId === null) return;
      const [appointments, schedules] = await Promise.all([
        api.appointments(ALL_SITES, range.from, range.to, staffId, signal),
        api.schedules(ALL_SITES, range.from, range.to, signal),
      ]);
      if (signal.aborted) return;
      setData({ key, appointments, schedules: schedules.filter((b) => b.staffId === staffId) });
      setError(null);
    },
    [staffId, range, key],
  );
  const onError = useCallback((e: Error) => setError(e.message), []);
  const reload = useRefresh(load, onError, enabled && staffId !== null);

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
