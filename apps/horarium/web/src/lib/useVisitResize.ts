import { useRef, useState, type MouseEvent, type PointerEvent } from "react";
import type { Appointment } from "./api.ts";
import { resizedEnd } from "./resize.ts";

type Drag = { id: number; startMin: number; endMin: number; y: number; next: number };

/**
 * A visit made longer or shorter by dragging its bottom edge in the calendar, as reception asked. While the
 * edge is held the tile follows on the quarter-hour grid (`preview`); on release `onPropose` gets the new end,
 * and the view asks before anything is saved, as it does after a visit is dragged to a new time.
 */
export function useVisitResize(pxPerMinute: number, onPropose: (appointment: Appointment, endMin: number) => void) {
  const [preview, setPreview] = useState<{ id: number; endMin: number } | null>(null);
  const drag = useRef<Drag | null>(null);

  const finish = (e: PointerEvent<HTMLElement>, a: Appointment, apply: boolean) => {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    setPreview(null);
    if (apply && d.next !== d.endMin) onPropose(a, d.next);
    // Cleared after the click that follows this release, so the click does not open the visit's panel.
    setTimeout(() => {
      drag.current = null;
    });
  };

  /** Props for the strip along a visit tile's bottom edge. */
  const handle = (a: Appointment, startMin: number, endMin: number) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { id: a.id, startMin, endMin, y: e.clientY, next: endMin };
      setPreview({ id: a.id, endMin });
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d || d.id !== a.id || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const next = resizedEnd(d.startMin, d.endMin, e.clientY - d.y, pxPerMinute);
      if (next !== d.next) {
        d.next = next;
        setPreview({ id: a.id, endMin: next });
      }
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => finish(e, a, true),
    onPointerCancel: (e: PointerEvent<HTMLElement>) => finish(e, a, false),
    onClick: (e: MouseEvent<HTMLElement>) => e.stopPropagation(),
  });

  return {
    preview,
    handle,
    /** True from the press on the edge until just after the release: the tile must not start a move. */
    active: () => drag.current !== null,
  };
}
