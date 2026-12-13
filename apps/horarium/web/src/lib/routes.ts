// Addresses of the staff app. Every screen has its own address, so refreshing the page, the back button,
// a second tab and a link sent to a colleague all land where the user was. The addresses are Polish, as
// the clinic reads them: /terminarz?data=2026-12-09&placowka=turek, /pacjenci/123, /statystyki/kasa.
import type { User } from "./api.ts";
import { worksAtDesk } from "./api.ts";

export type View =
  | "calendar"
  | "patients"
  | "plans"
  | "bot"
  | "intake"
  | "sms"
  | "stats"
  | "trash"
  | "feedback"
  | "services"
  | "staff"
  | "schedule"
  | "opening"
  | "accounts";

export const VIEW_PATH: Record<View, string> = {
  calendar: "/terminarz",
  patients: "/pacjenci",
  plans: "/plany",
  bot: "/od-bota",
  intake: "/rejestracje",
  sms: "/sms",
  stats: "/statystyki",
  trash: "/kosz",
  feedback: "/pomysly",
  schedule: "/ustawienia/grafik",
  staff: "/ustawienia/pracownicy",
  opening: "/ustawienia/godziny",
  services: "/ustawienia/uslugi",
  accounts: "/ustawienia/konta",
};

export const VIEW_TITLE: Record<View, string> = {
  calendar: "Terminarz",
  patients: "Pacjenci",
  plans: "Plany leczenia",
  bot: "Od bota",
  intake: "Rejestracje",
  sms: "Przypomnienia SMS",
  stats: "Statystyki",
  trash: "Kosz",
  feedback: "Pomysły i uwagi",
  schedule: "Grafik pracy",
  staff: "Pracownicy",
  opening: "Godziny otwarcia",
  services: "Usługi i cennik",
  accounts: "Konta",
};

/** The section an address belongs to (for the menu's highlight), or null for an unknown address. */
export function viewOf(pathname: string): View | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  let best: View | null = null;
  for (const [view, base] of Object.entries(VIEW_PATH) as [View, string][]) {
    if ((path === base || path.startsWith(`${base}/`)) && (!best || base.length > VIEW_PATH[best].length)) best = view;
  }
  return best;
}

/** Who may open a section; the same rules as the menu. Anyone else gets "Brak dostępu". */
export function canOpen(view: View, user: Pick<User, "role">): boolean {
  switch (view) {
    case "bot":
    case "intake":
    case "sms":
      return worksAtDesk(user.role);
    case "stats":
      return user.role === "admin" || user.role === "doctor";
    case "schedule":
    case "staff":
    case "opening":
    case "services":
    case "accounts":
      return user.role === "admin";
    default:
      return true;
  }
}

// ---- Calendar ------------------------------------------------------------------------------------------

/** What the calendar shows, as written in its address. Anything left out takes the remembered choice. */
export interface CalendarSearch {
  data?: string;
  placowka?: string;
  /** "kompakt": the ticked people's week, one line each per day ("Kompaktowy"). */
  widok?: "dzien" | "tydzien" | "kompakt";
  osoba?: number;
  wizyta?: number;
}

const positiveInt = (value: unknown): number | undefined => {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

/** A real calendar day written as 2026-12-09, else undefined. */
export function validDate(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const [y, m, d] = value.split("-").map(Number);
  const t = new Date(Date.UTC(y!, m! - 1, d!));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m! - 1 && t.getUTCDate() === d ? value : undefined;
}

/** Reads the calendar's address; a mistyped part is dropped rather than breaking the page. */
export function parseCalendarSearch(raw: Record<string, unknown>): CalendarSearch {
  const out: CalendarSearch = {};
  const data = validDate(raw.data);
  if (data) out.data = data;
  if (typeof raw.placowka === "string" && /^[a-z0-9_-]{1,40}$/.test(raw.placowka)) out.placowka = raw.placowka;
  if (raw.widok === "dzien" || raw.widok === "tydzien" || raw.widok === "kompakt") out.widok = raw.widok;
  const osoba = positiveInt(raw.osoba);
  if (osoba) out.osoba = osoba;
  const wizyta = positiveInt(raw.wizyta);
  if (wizyta) out.wizyta = wizyta;
  return out;
}

// ---- Patients ------------------------------------------------------------------------------------------

/** /pacjenci, /pacjenci/nowy, /pacjenci/123 and /pacjenci/123/plan; null for anything else. */
export type PatientAddress = { kind: "list" } | { kind: "new" } | { kind: "card"; id: number; tab: "card" | "plan" };

export function parsePatientPath(rest: string | undefined): PatientAddress | null {
  const parts = (rest ?? "").split("/").filter(Boolean);
  if (parts.length === 0) return { kind: "list" };
  if (parts.length === 1 && parts[0] === "nowy") return { kind: "new" };
  const id = positiveInt(parts[0]);
  if (!id) return null;
  if (parts.length === 1) return { kind: "card", id, tab: "card" };
  if (parts.length === 2 && parts[1] === "plan") return { kind: "card", id, tab: "plan" };
  return null;
}

export function patientPath(id: number | "new", tab: "card" | "plan" = "card"): string {
  if (id === "new") return "/pacjenci/nowy";
  return tab === "plan" ? `/pacjenci/${id}/plan` : `/pacjenci/${id}`;
}

// ---- Statistics ----------------------------------------------------------------------------------------

export type StatsTab = "financial" | "employees" | "services" | "returning" | "worktime" | "cash" | "origins" | "commissions";

export const STATS_SLUG: Record<StatsTab, string> = {
  financial: "finanse",
  employees: "pracownicy",
  services: "uslugi",
  returning: "powroty",
  worktime: "czas-pracy",
  cash: "kasa",
  origins: "zrodla",
  commissions: "prowizje",
};

/** The report in /statystyki/<slug>: the first one for a bare /statystyki, null for an unknown slug. */
export function parseStatsPath(rest: string | undefined): StatsTab | null {
  const slug = (rest ?? "").replace(/^\/+|\/+$/g, "");
  if (!slug) return "financial";
  const found = (Object.entries(STATS_SLUG) as [StatsTab, string][]).find(([, s]) => s === slug);
  return found ? found[0] : null;
}

export const statsPath = (tab: StatsTab) => (tab === "financial" ? "/statystyki" : `/statystyki/${STATS_SLUG[tab]}`);

// ---- Work schedule -------------------------------------------------------------------------------------

/** /ustawienia/grafik or /ustawienia/grafik/12: the person, undefined for none, null for a bad address. */
export function parseSchedulePath(rest: string | undefined): number | undefined | null {
  const parts = (rest ?? "").split("/").filter(Boolean);
  if (parts.length === 0) return undefined;
  if (parts.length > 1) return null;
  return positiveInt(parts[0]) ?? null;
}

// ---- Logging in and out --------------------------------------------------------------------------------

export const LOGIN_PATH = "/logowanie";
export const LOGGED_OUT_PATH = "/wylogowano";

/**
 * Where to go after logging in: an address inside the app only (never another site, nor the login and
 * logged-out pages themselves), else the calendar.
 */
export function safeReturn(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return VIEW_PATH.calendar;
  const path = value.split(/[?#]/)[0]!.replace(/\/+$/, "");
  if (path === LOGIN_PATH || path === LOGGED_OUT_PATH || path === "" || path === "/rejestracja") return VIEW_PATH.calendar;
  return value;
}

/** The browser tab's title: "Jan Kowalski · Horarium". */
export const pageTitle = (...parts: Array<string | null | undefined>) =>
  [...parts.filter((p): p is string => !!p), "Horarium"].join(" · ");

/** The calendar's address, parts in a fixed order; parts left out take the remembered choice. */
export function calendarHref(search: CalendarSearch): string {
  const params = new URLSearchParams();
  if (search.data) params.set("data", search.data);
  if (search.placowka) params.set("placowka", search.placowka);
  if (search.widok) params.set("widok", search.widok);
  if (search.osoba) params.set("osoba", String(search.osoba));
  if (search.wizyta) params.set("wizyta", String(search.wizyta));
  const query = params.toString();
  return query ? `${VIEW_PATH.calendar}?${query}` : VIEW_PATH.calendar;
}

/** The login page, with the address to come back to once logged in. */
export function loginHref(back: string | null | undefined): string {
  const target = back ? safeReturn(back) : null;
  return target && target !== VIEW_PATH.calendar ? `${LOGIN_PATH}?${new URLSearchParams({ powrot: target })}` : LOGIN_PATH;
}
