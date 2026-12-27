// "Visits changed", as the server's stream says it (components/CallerCorner.tsx holds the stream). The calendars
// fetch again at once instead of at their next 30 s refresh, which stays as the fallback. "Requests changed" does the
// same for reception's lists and menu numbers: the bot's requests, missed calls and patients' texts.
import { useEffect } from "react";
import { forgetKept } from "./kept-days.ts";

/** Each tab waits a random moment up to this, so the desks do not all ask the server together. */
export const SPREAD_MS = 250;

const visits = new Set<() => void>();
const requests = new Set<() => void>();

export function visitsChanged() {
  forgetKept();
  for (const listener of visits) listener();
}

export function requestsChanged() {
  for (const listener of requests) listener();
}

/** Runs `reload` after a change, one at a time: changes during one lead to a single further one after it. */
export function onVisitsChanged(reload: () => unknown, listeners = visits): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let again = false;
  let stopped = false;
  const listener = () => {
    if (busy) again = true;
    else timer ??= setTimeout(() => void run(), Math.random() * SPREAD_MS);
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

export const onRequestsChanged = (reload: () => unknown) => onVisitsChanged(reload, requests);

export function useVisitsChanged(reload: () => unknown, enabled: boolean) {
  useEffect(() => (enabled ? onVisitsChanged(reload) : undefined), [reload, enabled]);
}

export function useRequestsChanged(reload: () => unknown, enabled = true) {
  useEffect(() => (enabled ? onRequestsChanged(reload) : undefined), [reload, enabled]);
}
