// Words and small helpers for "Plan leczenia" (the patient card tab and the "Plany leczenia" list).
import type { ContactChannel, ContactOutcome, PlanListState, PlanState, PlanStatus } from "./api.ts";

export const PLAN_STATE_LABEL: Record<PlanState, string> = {
  stalled: "Przerwane leczenie",
  follow_up: "Ponowny kontakt",
  on_break: "Przerwa terapeutyczna",
  scheduled: "Umówiona wizyta",
  in_progress: "W trakcie",
  completed: "Zakończony",
  cancelled: "Anulowany",
};

/** Badge colours: red for patients to chase, amber for a call planned, blue for a pause, green when on track. */
export const PLAN_STATE_CLASS: Record<PlanState, string> = {
  stalled: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200",
  follow_up: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  on_break: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  scheduled: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  in_progress: "bg-muted text-foreground",
  completed: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  cancelled: "bg-muted text-muted-foreground",
};

export const PLAN_STATUS_LABEL: Record<PlanStatus, string> = { active: "W realizacji", completed: "Zakończony", cancelled: "Anulowany" };

/** The tabs of the "Plany leczenia" list. "Umówieni" comes first and is the tab the page opens on. */
// The work first: "Przerwali leczenie" is who reception calls, so the page opens on it.
export const PLAN_LIST_TABS: { state: PlanListState; label: string }[] = [
  { state: "stalled", label: "Przerwali leczenie" },
  { state: "follow_up", label: "Ponowny kontakt" },
  { state: "scheduled", label: "Umówieni" },
  { state: "on_break", label: "Przerwa terapeutyczna" },
  { state: "in_progress", label: "Bez umówionej wizyty" },
  { state: "completed", label: "Zakończone" },
  { state: "cancelled", label: "Anulowane" },
];

export const CHANNEL_LABEL: Record<ContactChannel, string> = { phone: "Telefon", sms: "SMS", visit: "W gabinecie", other: "Inny" };
export const OUTCOME_LABEL: Record<ContactOutcome, string> = {
  reached: "rozmowa z pacjentem",
  no_answer: "nie odebrał",
  booked: "umówiono wizytę",
  declined: "rezygnuje z leczenia",
  sent: "wysłano przypomnienie",
};

/** Planned pauses the clinic uses most, offered when adding a break (days can be changed). */
export const BREAK_PRESETS: { name: string; days: number }[] = [
  { name: "Osteointegracja implantu (żuchwa)", days: 90 },
  { name: "Osteointegracja implantu (szczęka)", days: 180 },
  { name: "Gojenie po ekstrakcji", days: 90 },
  { name: "Gojenie po augmentacji / podniesieniu zatoki", days: 180 },
  { name: "Obserwacja po leczeniu kanałowym", days: 180 },
  { name: "Gojenie dziąseł po zabiegu", days: 30 },
];

const TOOTH = /^([1-4][1-8]|[5-8][1-5])$/;

/**
 * Teeth typed as "36, 37" or "36 37 46" (FDI). Returns the numbers, sorted and without repeats, or the
 * words that are not teeth.
 */
export function parseTeeth(text: string): { teeth: string[]; invalid: string[] } {
  const words = text.split(/[\s,;]+/).filter(Boolean);
  const invalid = words.filter((w) => !TOOTH.test(w));
  return { teeth: [...new Set(words.filter((w) => TOOTH.test(w)))].sort(), invalid };
}

/** "3 z 5" progress as a whole percent; a plan with no procedures counts as 0%. */
export const percent = (done: number, total: number) => (total ? Math.round((done / total) * 100) : 0);

const dayFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
/** "YYYY-MM-DD" → "3 lut 2026". */
export const formatPlanDay = (day: string) => dayFmt.format(new Date(`${day.slice(0, 10)}T12:00:00Z`));

/** Days between two "YYYY-MM-DD" (b − a). */
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

/** One line under the plan's badge: what is next and when. */
export function stateLine(p: { state: PlanState; dueOn: string | null; lastActivityOn: string }, today: string): string {
  const due = p.dueOn ? formatPlanDay(p.dueOn) : "";
  switch (p.state) {
    case "stalled":
      return `Bez wizyty od ${formatPlanDay(p.lastActivityOn)} (${daysBetween(p.lastActivityOn, today)} dni)`;
    case "follow_up":
      return `Zadzwonić ponownie ${due}`;
    case "on_break":
      return `Przerwa do ${due}`;
    case "scheduled":
      return `Następna wizyta ${due}`;
    case "in_progress":
      return `Ostatnio ${formatPlanDay(p.lastActivityOn)}; bez umówionej wizyty`;
    default:
      return "";
  }
}
