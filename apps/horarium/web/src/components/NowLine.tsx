import { useSyncExternalStore } from "react";
import { formatMinutes, nowLineAt, DAY_START_MIN } from "../lib/time.ts";

// One clock for every line on screen: it ticks every 30 s while something listens, and stops after.
let now = Date.now();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const l of listeners) l();
    }, 30_000);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

const snapshot = () => now;

/** Minutes from the calendar's top to the current time on `date`, or null when it is not today (or after hours). */
export function useNowOffset(date: string): number | null {
  const t = useSyncExternalStore(subscribe, snapshot, snapshot);
  return nowLineAt(date, new Date(t));
}

/**
 * The thin red line at the current time across a calendar column, as reception asked ("linia czasu").
 * `faint`: another day of the week (pass today's date), so today's column stands out while the line still
 * crosses the whole week.
 */
export function NowLine({ date, pxPerMinute, faint = false }: { date: string; pxPerMinute: number; faint?: boolean }) {
  const offset = useNowOffset(date);
  if (offset === null) return null;
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute inset-x-0 z-[11] h-[1.5px] -translate-y-1/2 ${faint ? "bg-destructive/25" : "bg-destructive"}`}
      style={{ top: offset * pxPerMinute }}
      data-testid={faint ? "now-line-faint" : "now-line"}
    />
  );
}

/** The current time beside the line, in the hours column on the left. */
export function NowLabel({ date, pxPerMinute }: { date: string; pxPerMinute: number }) {
  const offset = useNowOffset(date);
  if (offset === null) return null;
  return (
    <div
      className="pointer-events-none absolute right-0.5 z-[1] -translate-y-1/2 rounded-full bg-destructive px-1 text-[10px] font-bold leading-4 tabular-nums text-destructive-foreground sm:right-1 sm:px-1.5"
      // The hours column starts 8 px (mt-2) above the calendar columns.
      style={{ top: offset * pxPerMinute + 8 }}
      data-testid="now-label"
    >
      {formatMinutes(offset + DAY_START_MIN)}
    </div>
  );
}

