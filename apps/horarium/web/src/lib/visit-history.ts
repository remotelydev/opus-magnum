// Wording of a visit's history for reception: one headline per event, one line per change.
import { STATUS_LABEL, type VisitChange, type VisitEvent, type VisitTerm } from "./api.ts";

const TZ = "Europe/Warsaw";
const dayFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: TZ, weekday: "short", day: "numeric", month: "numeric", year: "numeric" });
const clockFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const stampFmt = new Intl.DateTimeFormat("pl-PL", {
  timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
});

/** "06.03.2025, 13:05": when something happened. */
export const formatStamp = (iso: string) => stampFmt.format(new Date(iso));

/** "czw., 6.03.2025, 12:00–12:30"; only the start when the end is not known. */
export function formatTerm(t: VisitTerm): string {
  const start = new Date(t.startsAt);
  const day = dayFmt.format(start);
  return t.endsAt === t.startsAt
    ? `${day}, ${clockFmt.format(start)}`
    : `${day}, ${clockFmt.format(start)}–${clockFmt.format(new Date(t.endsAt))}`;
}

const fromTo = (label: string, from: string | null, to: string | null, none: string) =>
  from === null && to === null ? none : from === null ? `${label}: ${to ?? "brak"}` : `${label}: ${from} → ${to ?? "brak"}`;
const quoted = (xs: string[]) => xs.map((x) => `„${x}”`).join(", ");

export function describeChange(c: VisitChange): string {
  switch (c.field) {
    case "time":
      return c.from ? `Termin: ${formatTerm(c.from)} → ${formatTerm(c.to)}` : `Nowy termin: ${formatTerm(c.to)}`;
    case "status":
      return c.from ? `Status: ${STATUS_LABEL[c.from]} → ${STATUS_LABEL[c.to]}` : `Status: ${STATUS_LABEL[c.to]}`;
    case "staff":
      return fromTo("Lekarz", c.from, c.to, "Zmieniono lekarza");
    case "site":
      return fromTo("Placówka", c.from, c.to, "Zmieniono placówkę");
    case "service":
      return fromTo("Usługa", c.from, c.to, "Zmieniono usługę");
    case "patient":
      return fromTo("Pacjent", c.from, c.to, "Zmieniono pacjenta");
    case "tags":
      return [c.added.length ? `dodano ${quoted(c.added)}` : "", c.removed.length ? `usunięto ${quoted(c.removed)}` : ""]
        .filter(Boolean)
        .join(", ")
        .replace(/^/, "Etykiety: ");
    case "notes":
      return "Zmieniono notatkę";
    case "description":
      return "Zmieniono opis wizyty";
    case "payment":
      return "Zmieniono płatność";
    case "treatment":
      return "Zmieniono opis leczenia";
  }
}

/** What happened, in a word or three: the line reception reads first. */
export function headline(e: VisitEvent): string {
  if (e.kind === "created") return e.via === "bot" ? "Umówiona przez bota" : "Umówiona";
  if (e.kind === "reminder") return "Wysłano przypomnienie SMS";
  if (e.kind === "notified") return e.note ?? "SMS do pacjenta";
  if (e.kind === "closed") return "Zakończona (usługi i płatność)";
  const status = e.changes.find((c) => c.field === "status");
  const to = status && "to" in status ? status.to : null;
  if (e.changes.some((c) => c.field === "time")) return to === "cancelled" ? "Przełożona i odwołana" : "Przełożona";
  if (to === "cancelled") return "Odwołana";
  if (to === "deleted") return "Usunięta";
  if (to === "arrived") return "Pacjent przyszedł";
  if (to === "confirmed") return status && "from" in status && status.from === "arrived" ? "Cofnięto „Obecny”" : "Potwierdzona";
  if (to === "no_show") return "Pacjent nie przyszedł";
  if (to === "done") return "Zakończona";
  if (to === "booked") return "Przywrócona";
  const tags = e.changes.find((c) => c.field === "tags");
  const added = tags && "added" in tags ? tags.added.map((t) => t.toLowerCase()) : [];
  if (added.includes("odwołano")) return "Odwołana";
  if (added.includes("obecny")) return "Pacjent przyszedł";
  if (added.includes("pacjent potwierdzony")) return "Potwierdzona";
  if (e.changes.some((c) => c.field === "staff" || c.field === "site")) return "Zmiana lekarza lub placówki";
  return "Zmieniona";
}

/** Who did it, as reception says it. */
export function author(e: VisitEvent): string {
  if (e.by) return e.by;
  if (e.via === "sms") return e.note?.startsWith("Brak odpowiedzi") ? "automatycznie" : "pacjent (SMS)";
  if (e.kind === "reminder") return "automatycznie";
  if (e.via === "bot") return "bot";
  return e.via === "versum" ? "nie wiadomo kto" : "system";
}
