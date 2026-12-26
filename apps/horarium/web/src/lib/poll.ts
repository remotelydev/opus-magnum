// Timers that ask the server. A hidden tab asks seldom, but still asks: that is how it learns that the session
// ended and leaves the patients' data for the login screen.

export const HIDDEN_MS = 5 * 60_000;

export const isHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

/** Runs `load` every `every` ms, every 5 minutes while the tab is hidden, and at once when it is looked at again. */
export function poll(load: () => unknown, every: number): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const start = () => {
    clearInterval(timer);
    timer = setInterval(load, isHidden() ? HIDDEN_MS : every);
  };
  const follow = () => {
    if (!isHidden()) void load();
    start();
  };
  start();
  document.addEventListener("visibilitychange", follow);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", follow);
  };
}
