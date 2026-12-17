import { DAY_END_MIN, SLOT_MIN, formatMinutes, parseHhmm } from "./time.ts";

/** Below this many pixels a press on a visit's bottom edge is a click, not a drag: the visit keeps its end. */
export const RESIZE_DEAD_PX = 4;

/**
 * The new end of a visit whose bottom edge was dragged by `dy` pixels: on the quarter-hour grid ("co 15 minut"),
 * at least the first quarter after the start, at most the end of the calendar day. A drag shorter than
 * RESIZE_DEAD_PX leaves the end as it was, so an end off the grid (9:00–9:20) does not move on a plain click.
 */
export function resizedEnd(startMin: number, endMin: number, dy: number, pxPerMinute: number): number {
  if (Math.abs(dy) < RESIZE_DEAD_PX) return endMin;
  const raw = endMin + dy / pxPerMinute;
  const snapped = Math.round(raw / SLOT_MIN) * SLOT_MIN;
  const shortest = (Math.floor(startMin / SLOT_MIN) + 1) * SLOT_MIN;
  return Math.min(Math.max(snapped, shortest), Math.max(DAY_END_MIN, endMin));
}

/** One step of a minutes field ("Czas (min)", arrows or the spinner): to the next quarter hour up or down,
 *  so 20 goes to 30 and back to 15, never below `min`. */
export function stepMinutes(value: number, direction: 1 | -1, min = 5): number {
  const v = Number.isFinite(value) ? value : 0;
  const next = direction > 0 ? Math.floor(v / SLOT_MIN) * SLOT_MIN + SLOT_MIN : Math.ceil(v / SLOT_MIN) * SLOT_MIN - SLOT_MIN;
  return Math.max(next, min);
}

/** ArrowUp / ArrowDown in an hour field ("Godzina"): the next quarter hour, so 9:10 goes to 9:15 or 9:00.
 *  Text that is not an hour yet stays as it is. */
export function stepHhmm(text: string, direction: 1 | -1): string {
  const minutes = parseHhmm(text);
  if (minutes === null) return text;
  const next = Math.min(Math.max(stepMinutes(minutes, direction, 0), 0), 24 * 60 - SLOT_MIN);
  return formatMinutes(next);
}
