// The Higieny calendar's weekly pattern, as the clinic gave it on 17.12.2026:
//   Turek      poniedziałki 14:00–20:00, co tydzień
//   Turek      wtorki        8:00–14:00, co drugi tydzień od 22.12.2026
//   Turek      piątki       14:00–20:00, co drugi tydzień od 18.12.2026
//   Poddębice  piątki        9:00–18:00, co tydzień
// On a Friday of a Turek week both clinics have hygiene from 14:00 to 18:00: the calendar does not suggest a
// clinic then, reception picks it. scripts/set-hygiene-schedule.ts writes it to the database; the demo uses it too.
import type { PatternDay } from "./settings.js";

export const HYGIENE_PATTERN: Array<Required<Pick<PatternDay, "weekday" | "starts" | "ends" | "everyWeeks">> & {
  site: "turek" | "poddebice";
  validFrom: string | null;
}> = [
  { weekday: 1, site: "turek", starts: "14:00", ends: "20:00", everyWeeks: 1, validFrom: null },
  { weekday: 2, site: "turek", starts: "08:00", ends: "14:00", everyWeeks: 2, validFrom: "2026-12-22" },
  { weekday: 5, site: "turek", starts: "14:00", ends: "20:00", everyWeeks: 2, validFrom: "2026-12-18" },
  { weekday: 5, site: "poddebice", starts: "09:00", ends: "18:00", everyWeeks: 1, validFrom: null },
];
