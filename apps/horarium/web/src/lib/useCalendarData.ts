import { useCallback, useEffect, useState } from "react";
import { fetchAhead, keptData, startKeeping, type CalendarData, type Neighbour } from "./kept-days.ts";
import { useRefresh } from "./refresh.ts";
import { useVisitsChanged } from "./visit-changes.ts";

const NOTHING: CalendarData = { appointments: [], schedules: [] };
/** A kept day or week the server has not confirmed for this long says so. */
const UNCONFIRMED_MS = 3_000;
const UNCONFIRMED = "czekam na serwer, widać stan sprzed chwili.";

/**
 * One day's or week's visits and schedules, refreshed every 30 s. What was kept from before is shown at once and
 * always fetched again; once the server answered, the neighbours are fetched ahead. `load` and `neighbours` must
 * change only together with `key`.
 */
export function useCalendarData(key: string, load: Neighbour["load"], neighbours: () => Neighbour[], enabled: boolean) {
  const [data, setData] = useState({ key: "", confirmed: true, ...NOTHING });
  const [error, setError] = useState<string | null>(null);

  // Taken once, on the way to this key: a later forgetKept() must not empty the screen before the answer comes.
  const loaded = data.key === key;
  const kept = enabled && !loaded ? keptData(key) : null;
  if (kept) setData({ key, confirmed: false, ...kept });

  const refresh = useCallback(
    async (signal: AbortSignal) => {
      const keep = startKeeping(key);
      const fresh = await load(signal);
      if (signal.aborted) return;
      keep(fresh);
      setData({ key, confirmed: true, ...fresh });
      setError(null);
    },
    [key, load],
  );
  const onError = useCallback((e: Error) => setError(e.message), []);
  const reload = useRefresh(refresh, onError, enabled);
  useVisitsChanged(reload, enabled);

  const waiting = enabled && loaded && !data.confirmed;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setError((e) => e ?? UNCONFIRMED), UNCONFIRMED_MS);
    return () => {
      clearTimeout(timer);
      setError((e) => (e === UNCONFIRMED ? null : e));
    };
  }, [waiting, key]);

  useEffect(() => {
    if (!enabled || data.key !== key || !data.confirmed) return;
    const moved = new AbortController();
    // This one too: loaded before the stream of changes was up (the page just opened), it was not kept.
    void fetchAhead([...neighbours(), { key, load }], moved.signal);
    return () => moved.abort();
  }, [enabled, data, key, load, neighbours]);

  const { appointments, schedules } = loaded ? data : (kept ?? NOTHING);
  return { loaded: loaded || kept !== null, confirmed: loaded && data.confirmed, appointments, schedules, error, reload };
}
