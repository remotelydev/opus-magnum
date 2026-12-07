// "Powróć" from the patient card: the view the card was opened from comes back as it was left, with its
// date, filters and scroll position. Filters are kept here while the user is on the card, scroll positions are
// noted the moment the card opens and handed back once when that view is shown again. Going anywhere by the
// menu (or to a visit in the calendar) forgets both, so views open as before.
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

export interface ScrollPosition {
  top: number;
  left: number;
}

const scrolls = new Map<string, ScrollPosition>();
const values = new Map<string, unknown>();

/** Note where every remembered scroll area is (elements with data-scroll-key), before the view goes away. */
export function captureScrolls(root: ParentNode = document): void {
  scrolls.clear();
  for (const el of root.querySelectorAll<HTMLElement>("[data-scroll-key]")) {
    scrolls.set(el.dataset.scrollKey!, { top: el.scrollTop, left: el.scrollLeft });
  }
}

/** Moving elsewhere by the menu or to a visit: nothing is brought back. */
export function forgetReturn(): void {
  scrolls.clear();
  values.clear();
}

export function peekScroll(key: string): ScrollPosition | null {
  return scrolls.get(key) ?? null;
}

/**
 * Puts a scroll area back where it was when the patient card opened, once `ready` (its content drawn).
 * Returns true when there was a position to bring back, so the view skips its own first scroll.
 */
export function useRestoredScroll(ref: RefObject<HTMLElement | null>, key: string, ready = true): boolean {
  // Read during render without changing anything; forgotten only once applied (safe under StrictMode).
  const [saved] = useState(() => peekScroll(key));
  const pending = useRef(saved);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!pending.current || !el || !ready) return;
    el.scrollTop = pending.current.top;
    el.scrollLeft = pending.current.left;
    pending.current = null;
    scrolls.delete(key);
  });
  return saved !== null;
}

/** useState that survives a trip to the patient card and back ("Powróć"), e.g. a list's filters. */
export function useRemembered<T>(key: string, initial: T): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => (values.has(key) ? (values.get(key) as T) : initial));
  const set = useCallback(
    (next: T) => {
      values.set(key, next);
      setValue(next);
    },
    [key],
  );
  return [value, set];
}

/** What "Powróć" on the patient card says, by the view it goes back to. */
export const BACK_LABEL: Record<string, string> = {
  calendar: "Powrót do terminarza",
  plans: "Powrót do planów leczenia",
  sms: "Powrót do przypomnień SMS",
  intake: "Powrót do rejestracji",
  bot: "Powrót do zgłoszeń od bota",
  patients: "Powrót do listy pacjentów",
};

export const backLabel = (view: string) => BACK_LABEL[view] ?? "Powróć";
