import { useCallback, useState, type PointerEvent as ReactPointerEvent } from "react";

/** Keeps a panel's width within [min, max] and leaves room for the calendar beside it. */
export function clampWidth(width: number, min: number, max: number, viewport: number, keepFree = 360): number {
  return Math.round(Math.max(min, Math.min(width, max, viewport - keepFree)));
}

function readWidth(key: string): number | null {
  try {
    const n = Number(localStorage.getItem(key));
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/**
 * A right-hand panel widened or narrowed by dragging its left edge; the width is remembered on this computer.
 * `width` is null until the person drags (the panel keeps its default size); a double click on the edge resets it.
 */
export function useResizableWidth(key: string, { min = 280, max = 960 } = {}) {
  const [width, setWidth] = useState<number | null>(() => readWidth(key));

  const save = useCallback(
    (w: number | null) => {
      setWidth(w);
      try {
        if (w === null) localStorage.removeItem(key);
        else localStorage.setItem(key, String(w));
      } catch {
        // Private mode: the width lasts until the page is reloaded.
      }
    },
    [key],
  );

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const panel = e.currentTarget.parentElement;
      if (!panel) return;
      const right = panel.getBoundingClientRect().right;
      const handle = e.currentTarget;
      handle.setPointerCapture(e.pointerId);
      let last = panel.getBoundingClientRect().width;
      const move = (ev: PointerEvent) => {
        last = clampWidth(right - ev.clientX, min, max, window.innerWidth);
        setWidth(last);
      };
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
        document.body.style.removeProperty("cursor");
        document.body.style.removeProperty("user-select");
        save(last);
      };
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    },
    [min, max, save],
  );

  return { width, onPointerDown, reset: () => save(null) };
}
