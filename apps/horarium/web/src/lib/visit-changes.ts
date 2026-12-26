// "Visits changed", as the server's stream says it (components/CallerCorner.tsx holds the stream). The calendars
// fetch again at once instead of at their next 30 s refresh, which stays as the fallback.
import { useEffect } from "react";
import { forgetKept } from "./kept-days.ts";

/** Each tab waits a random moment up to this, so the desks do not all ask the server together. */
export const SPREAD_MS = 250;

const listeners = new Set<() => void>();

export function visitsChanged() {
  forgetKept();
  for (const listener of listeners) listener();
}

/** Runs `reload` after a change, one at a time: changes during one lead to a single further one after it. */
export function onVisitsChanged(reload: () => unknown): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let again = false;
  let stopped = false;
  const listener = () => {
    if (busy) again = true;
    else timer ??= setTimeout(run, Math.random() * SPREAD_MS);
  };
  const run = async () => {
    timer = undefined;
    busy = true;
    try {
      await reload();
    } catch {
      // The calendar shows its own errors; the 30 s refresh tries again.
    }
    busy = false;
    if (!again || stopped) return;
    again = false;
    listener();
  };
  listeners.add(listener);
  return () => {
    stopped = true;
    clearTimeout(timer);
    listeners.delete(listener);
  };
}

export function useVisitsChanged(reload: () => unknown, enabled: boolean) {
  useEffect(() => (enabled ? onVisitsChanged(reload) : undefined), [reload, enabled]);
}
