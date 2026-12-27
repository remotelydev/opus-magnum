import { useCallback, useEffect, useRef } from "react";
import { ApiError } from "./api.ts";
import { HIDDEN_MS, isHidden } from "./poll.ts";

export const REFRESH_MS = 30_000;
/** Coming back to a tab reloads its data once it is this old, so flicking between tabs does not load every time. */
export const FRESH_MS = 3_000;
/**
 * On coming back, a load running longer than this is taken for lost (its connection died) and started again. Doubled
 * each time until a load succeeds, so switching tabs often on a very slow link does not keep cancelling it.
 */
export const STUCK_MS = 5_000;
/** Data older than a refresh, not confirmed this long after the tab is looked at again, is called old. */
export const UNCONFIRMED_MS = 3_000;
export const UNCONFIRMED = "czekam na serwer, widać stan sprzed chwili.";
/** A load without an answer is started again after 30 s, then 60 s, then 2 min: a very slow link still gets through. */
const PATIENCE_MAX_MS = 120_000;
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 5_000;

/** The wait after the nth failure in a row: 1 s growing to 5 s, ±25% so the clinic's computers do not retry in step. */
export function retryDelay(failures: number, random = Math.random()): number {
  return Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 1.3 ** (failures - 1)) * (0.75 + random / 2);
}

/** The server's refusal (no access, a bad request) will not change in a second; a lost connection or a restart will. */
const passing = (e: unknown) => !(e instanceof ApiError) || e.status >= 500;

/**
 * Keeps one screen's data current: every 30 s (5 minutes in a hidden tab), sooner after a failed load, and at once
 * on `wake`.
 * One load at a time: a new one cancels the one before, so an older answer never replaces a newer one.
 * `load` must not show its answer once its signal is aborted.
 */
export function createRefresher(load: (signal: AbortSignal) => Promise<void>, onError: (e: Error) => void) {
  let running: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let startedAt = 0;
  let loadedAt = -Infinity;
  let failures = 0;
  let patience = REFRESH_MS;
  let stuck = STUCK_MS;
  let warning: ReturnType<typeof setTimeout> | undefined;
  const calm = () => {
    clearTimeout(warning);
    warning = undefined;
  };

  const run = async () => {
    running?.abort();
    const own = (running = new AbortController());
    const started = (startedAt = Date.now());
    clearTimeout(timer);
    timer = setTimeout(() => {
      patience = Math.min(patience * 2, PATIENCE_MAX_MS);
      void run();
    }, patience);
    let retry: number | undefined;
    try {
      await load(own.signal);
      if (running !== own) return;
      loadedAt = started;
      failures = 0;
      patience = REFRESH_MS;
      stuck = STUCK_MS;
    } catch (e) {
      if (running !== own) return;
      // One of the two requests can still be on its way.
      own.abort();
      if (passing(e)) retry = retryDelay(++failures);
      onError(e as Error);
    }
    running = null;
    calm();
    clearTimeout(timer);
    timer = setTimeout(() => void run(), retry ?? (isHidden() ? HIDDEN_MS : REFRESH_MS));
  };

  return {
    run,
    /** The tab is looked at again or the network is back: load now, or as soon as fresh data is FRESH_MS old. */
    wake() {
      // The first load after an outage often fails too: try again in a second, not after the wait that had grown.
      failures = 0;
      // A hidden tab's data can be minutes old: say so if the server does not answer soon.
      if (loadedAt > -Infinity && Date.now() - loadedAt > REFRESH_MS + FRESH_MS) {
        warning ??= setTimeout(() => onError(new Error(UNCONFIRMED)), UNCONFIRMED_MS);
      }
      if (running) {
        if (Date.now() - startedAt < stuck) return;
        stuck *= 2;
        void run();
        return;
      }
      const age = Date.now() - loadedAt;
      if (age >= FRESH_MS) return void run();
      clearTimeout(timer);
      timer = setTimeout(() => void run(), FRESH_MS - age);
    },
    stop() {
      calm();
      clearTimeout(timer);
      running?.abort();
      running = null;
    },
  };
}

/** Runs `load` while the screen is open (see createRefresher). Returns "load now", for after a change; its promise ends with that load. */
export function useRefresh(load: (signal: AbortSignal) => Promise<void>, onError: (e: Error) => void, enabled: boolean): () => Promise<void> {
  const current = useRef<ReturnType<typeof createRefresher> | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const refresher = (current.current = createRefresher(load, onError));
    void refresher.run();
    const onVisible = () => {
      if (document.visibilityState === "visible") refresher.wake();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", refresher.wake);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", refresher.wake);
      refresher.stop();
      current.current = null;
    };
  }, [load, onError, enabled]);
  return useCallback(async () => current.current?.run(), []);
}
