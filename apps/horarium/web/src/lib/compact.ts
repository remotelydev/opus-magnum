// "Kompaktowy": the day view squeezed for a phone, as in Versum's reception view: every ticked person
// in a narrow column side by side, the hours going down, so a whole team fits one screen.

/** "lek. dent. Anna Wróblewska" → ["Anna", "Wróblewska"]: the title left out, first name over surname. */
export function shortName(name: string): [string, string] {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((w) => !/\.$/.test(w));
  if (!words.length) return [name, ""];
  if (words.length === 1) return [words[0]!, ""];
  return [words.slice(0, -1).join(" "), words.at(-1)!];
}

/** "8:00–14:00" → "8–14", "8:30–14:00" → "8:30–14": short enough for a narrow column. */
export function shortHours(hours: string): string {
  return hours.replace(/(\d{1,2}):00/g, "$1");
}

/** "Kompaktowy" on or off, remembered per browser. */
const COMPACT_KEY = "horarium.calendarCompact";

export function readCompact(): boolean {
  try {
    return localStorage.getItem(COMPACT_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveCompact(on: boolean): void {
  try {
    if (on) localStorage.setItem(COMPACT_KEY, "1");
    else localStorage.removeItem(COMPACT_KEY);
  } catch {
    /* private mode: the choice lasts until reload */
  }
}

/** "lek. dent. Anna Wróblewska" → ["lek. dent.", "Anna Wróblewska"]: the title goes small above the name. */
export function splitTitle(name: string): [string, string] {
  const words = name.trim().split(/\s+/);
  const first = words.findIndex((w) => !/\.$/.test(w));
  return first <= 0 ? ["", name] : [words.slice(0, first).join(" "), words.slice(first).join(" ")];
}
