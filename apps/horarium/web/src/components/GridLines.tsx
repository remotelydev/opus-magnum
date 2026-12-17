import { DAY_END_MIN, DAY_START_MIN } from "../lib/time.ts";

/** Every 15 minutes of the calendar's day, from its start to its end (exclusive). */
const QUARTERS = Array.from({ length: (DAY_END_MIN - DAY_START_MIN) / 15 }, (_, i) => DAY_START_MIN + i * 15);

/**
 * The calendar's lines across a column (DayView, WeekView): a line every 15 minutes, as reception had
 * in Versum, but fainter than Versum's so a busy day does not look like squared paper; the full hours
 * stay stronger, so an hour can still be found at a glance. Above the hours/absence blocks, below visits.
 */
export function GridLines({ pxPerMinute }: { pxPerMinute: number }) {
  return (
    <>
      {QUARTERS.map((m) => (
        <div
          key={m}
          className={`pointer-events-none absolute inset-x-0 border-t ${m % 60 === 0 ? "border-border/60" : "border-border/25"}`}
          style={{ top: (m - DAY_START_MIN) * pxPerMinute }}
          data-grid={m % 60 === 0 ? "hour" : "quarter"}
        />
      ))}
    </>
  );
}
