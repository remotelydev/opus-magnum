import { useEffect, useState } from "react";

/** How long a drawer takes to slide out (styles.css, [data-closing] .drawer-left). */
export const DRAWER_EXIT_MS = 200;

/**
 * Keeps an overlay on screen for `exitMs` after `open` turns false, so it can animate out.
 * `mounted`: render it. `closing`: it is on its way out (put data-closing on it). Opening it again
 * while it leaves turns it straight back.
 */
export function usePresence(open: boolean, exitMs = DRAWER_EXIT_MS): { mounted: boolean; closing: boolean } {
  const [leaving, setLeaving] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);

  // Adjusting state while rendering (React's pattern for reacting to a prop change).
  if (open !== wasOpen) {
    setWasOpen(open);
    setLeaving(!open);
  }

  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setLeaving(false), exitMs);
    return () => clearTimeout(timer);
  }, [leaving, exitMs]);

  return { mounted: open || leaving, closing: !open && leaving };
}

let sidePanels = 0;

/**
 * For the visit and note panels, which are remounted for every visit: true when another such panel was
 * already on screen, so picking the next visit swaps the content in place instead of sliding the panel
 * in again. Only a panel opening over a calendar with none shown slides in.
 */
export function useSwapsInPlace(): boolean {
  // Read while rendering, before the previous panel's cleanup has run, so it still counts.
  const [instant] = useState(() => sidePanels > 0);
  useEffect(() => {
    sidePanels += 1;
    return () => {
      sidePanels -= 1;
    };
  }, []);
  return instant;
}
