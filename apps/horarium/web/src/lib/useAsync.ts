// A screen's two waits, each as one value instead of loose `data`, `busy` and `error` states that can disagree.
import { useCallback, useEffect, useState } from "react";

/** `stale` is what was on screen before a reload failed. */
export type Load<T> = { status: "loading" } | { status: "failed"; error: string; stale?: T } | { status: "ready"; data: T };
export type Submit = { status: "idle" } | { status: "saving" } | { status: "failed"; error: string };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
function shown<T>(load: Load<T>): T | undefined {
  if (load.status === "ready") return load.data;
  return load.status === "failed" ? load.stale : undefined;
}

/** Fetches on mount and on `reload()`. `fetcher` must keep its identity between renders. */
export function useLoad<T>(fetcher: () => Promise<T>) {
  const [load, setLoad] = useState<Load<T>>({ status: "loading" });
  const reload = useCallback(() => {
    fetcher().then(
      (data) => setLoad({ status: "ready", data }),
      (e: unknown) => setLoad((old) => ({ status: "failed", error: message(e), stale: shown(old) })),
    );
  }, [fetcher]);
  useEffect(reload, [reload]);
  return { load, data: shown(load), reload };
}

/** Runs one save. It stays "saving" after success: the caller closes the form. */
export function useSubmit() {
  const [state, setState] = useState<Submit>({ status: "idle" });
  const fail = useCallback((error: string) => setState({ status: "failed", error }), []);
  const run = useCallback(
    async (work: () => Promise<unknown>) => {
      setState({ status: "saving" });
      try {
        await work();
      } catch (e) {
        fail(message(e));
      }
    },
    [fail],
  );
  return { state, run, fail };
}
