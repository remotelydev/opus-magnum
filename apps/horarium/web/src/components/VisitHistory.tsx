import { StatusBadge } from "@opus-magnum/dentaplus-ui/components/status";
import type { ReactNode } from "react";
import { STATUS_LABEL, type Appointment, type Site, type Staff } from "../lib/api.ts";
import { siteName } from "../lib/sites.ts";
import { formatMinutes, toClinicTime } from "../lib/time.ts";

const dateFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const formatDate = (iso: string) => dateFmt.format(new Date(`${iso.slice(0, 10)}T12:00:00Z`));
const money = new Intl.NumberFormat("pl-PL", { style: "currency", currency: "PLN" });

interface Props {
  /** Newest first. */
  visits: Appointment[];
  staff: Staff[];
  sites: Site[];
  /** Show only this many, newest first. */
  limit?: number;
  /** Smaller type for the visit panel beside the calendar. */
  compact?: boolean;
  /** Opens the visit in the calendar. */
  onOpenVisit?: (siteId: string, date: string, appointmentId: number) => void;
  /** Other entries of the record shown among the visits by time (phone consultations), each its own list item. */
  extra?: { at: string; key: string; node: ReactNode }[];
  /** "soonest": the visits come soonest first (those ahead), so the extra entries go in that way too. */
  order?: "newest" | "soonest";
}

/**
 * A patient's visits, each with when, what, who and where (the clinic), and its note written out in
 * full so earlier visits can be read through. Used in the patient card and in the visit panel.
 */
export function VisitHistory({ visits, staff, sites, limit, compact = false, onOpenVisit, extra = [], order = "newest" }: Props) {
  const shown = limit ? visits.slice(0, limit) : visits;
  // In the visits' order: newest first, an extra entry goes in before the first visit that is older than it
  // (soonest first: before the first one that is later).
  const sign = order === "newest" ? 1 : -1;
  const rows: ({ visit: Appointment } | { at: string; key: string; node: ReactNode })[] = shown.map((visit) => ({ visit }));
  for (const e of [...extra].sort((a, b) => sign * (Date.parse(b.at) - Date.parse(a.at)))) {
    const i = rows.findIndex((r) => sign * (Date.parse(e.at) - Date.parse("visit" in r ? r.visit.startsAt : r.at)) > 0);
    rows.splice(i < 0 ? rows.length : i, 0, e);
  }
  if (!rows.length) return <p className="text-sm text-muted-foreground">Brak.</p>;
  const doctor = (id: number) => staff.find((s) => s.id === id)?.name ?? "?";
  const text = compact ? "text-xs" : "text-sm";

  return (
    // Each visit is its own card with a shaded header (date, what, status), so one visit never runs into the next.
    // Every description is written out in full; nothing is folded away.
    <ol className={`${compact ? "space-y-1.5" : "space-y-2.5"} ${text}`} data-testid="visit-list">
      {rows.map((row) => {
        if (!("visit" in row)) return <li key={row.key}>{row.node}</li>;
        const a = row.visit;
        const t = toClinicTime(a.startsAt);
        const pad = compact ? "px-2" : "px-3";
        return (
          <li key={a.id} className="overflow-hidden rounded-lg border border-border bg-surface">
            <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted ${pad} ${compact ? "py-1" : "py-1.5"}`}>
              {onOpenVisit ? (
                <button
                  className="tabular-nums font-semibold underline-offset-2 hover:underline"
                  onClick={() => onOpenVisit(a.siteId, t.date, a.id)}
                  title="Pokaż tę wizytę w terminarzu"
                >
                  {formatDate(t.date)}, {formatMinutes(t.minutes)}
                </button>
              ) : (
                <span className="tabular-nums font-semibold">
                  {formatDate(t.date)}, {formatMinutes(t.minutes)}
                </span>
              )}
              {compact ? (
                <span className="min-w-0 flex-1 font-medium">{a.serviceName ?? a.title ?? "Wizyta"}</span>
              ) : (
                <>
                  {/* Date and status on the first line, the service on its own line below, so a narrow column reads cleanly. */}
                  <span className="ml-auto">
                    <StatusBadge status={a.status} />
                  </span>
                  <span className="basis-full font-medium" data-testid="visit-service">
                    {a.serviceName ?? a.title ?? "Wizyta"}
                  </span>
                </>
              )}
            </div>
            <div className={`space-y-1 ${pad} ${compact ? "py-1.5" : "py-2"}`}>
              <p className="text-muted-foreground">
                {doctor(a.staffId)} · <span data-testid="visit-site">{siteName(sites, a.siteId)}</span>
                {compact ? ` · ${STATUS_LABEL[a.status]}` : ""}
                {a.tags?.length ? ` · ${a.tags.join(", ")}` : ""}
              </p>
              {a.treatmentNotes && (
                <p className="whitespace-pre-line" data-testid="treatment">
                  <span className="font-medium">Opis leczenia: </span>
                  {a.treatmentNotes}
                </p>
              )}
              {a.services && a.services.length > 0 && (
                <p data-testid="services">
                  <span className="font-medium">Wykonano: </span>
                  {a.services.join(", ")}
                </p>
              )}
              {a.payments && a.payments.length > 0 && (
                <p className="text-muted-foreground" data-testid="payments">
                  <span className="font-medium">Płatność: </span>
                  {a.payments.map((p) => `${money.format(p.amount)} (${p.methodLabel ?? p.method})`).join(", ")}
                </p>
              )}
              {a.notes && (
                <p className="whitespace-pre-line text-muted-foreground">
                  <span className="font-medium">Notatka: </span>
                  {a.notes}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
