import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Appointment, type ScheduleBlock } from "./api.ts";
import { ALL_SITES } from "./sites.ts";
import { addDays, fromClinicTime } from "./time.ts";
import { useVisitsChanged } from "./visit-changes.ts";

const REFRESH_MS = 30_000;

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
  const latest = useRef(key);
  latest.current = key;

  const range = useMemo(
    () => ({ from: fromClinicTime(monday, 0).toISOString(), to: fromClinicTime(addDays(monday, 7), 0).toISOString() }),
    [monday],
  );

  const reload = useCallback(async () => {
    if (staffId === null) return;
    try {
      const [appointments, schedules] = await Promise.all([
        api.appointments(ALL_SITES, range.from, range.to, staffId),
        api.schedules(ALL_SITES, range.from, range.to),
      ]);
      // A slow answer for a week or person the user already left must not overwrite the new one.
      if (latest.current !== key) return;
      setData({ key, appointments, schedules: schedules.filter((b) => b.staffId === staffId) });
      setError(null);
    } catch (e) {
      if (latest.current === key) setError((e as Error).message);
    }
  }, [staffId, range, key]);

  useEffect(() => {
    if (!enabled || staffId === null) return;
    reload();
    const timer = setInterval(reload, REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload, enabled, staffId]);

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
