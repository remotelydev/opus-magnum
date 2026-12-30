import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { StatusBadge } from "@opus-magnum/dentaplus-ui/components/status";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type BotRequest, type Site } from "../lib/api.ts";
import { poll } from "../lib/poll.ts";
import { toClinicTime } from "../lib/time.ts";
import { useRequestsChanged } from "../lib/visit-changes.ts";
import { DeskToday } from "./DeskToday.tsx";

const timeFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const when = (iso: string) => timeFmt.format(new Date(iso));
const DAY = 24 * 60 * 60 * 1000;

export const CATEGORY_LABEL: Record<BotRequest["category"], string> = { book: "Wizyta", callback: "Oddzwonić", other: "Inna sprawa" };
const OUTCOME_LABEL: Record<NonNullable<BotRequest["outcome"]>, string> = { booked: "Wizyta potwierdzona", called: "Załatwione", dismissed: "Odrzucone" };

/**
 * "Od bota": every call the reception bot (Recepcja AI) took, urgent ones first. A booking at a free time is
 * already in the calendar as a dashed visit "do potwierdzenia": "Pokaż w terminarzu" opens it, and confirming
 * it there clears it from this list. Callbacks and other matters are closed here with "Załatwione".
 */
export function BotRequestsPage({
  sites,
  onOpenVisit,
  onOpenPatient,
  onCountChanged,
}: {
  sites: Site[];
  onOpenVisit: (siteId: string, day: string, appointmentId: number) => void;
  onOpenPatient: (id: number) => void;
  onCountChanged?: () => void;
}) {
  const [data, setData] = useState<{ open: BotRequest[]; handled: BotRequest[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const asked = useRef(0);

  /** Only the newest answer counts: an older one can come back later. */
  const load = useCallback(() => {
    const own = ++asked.current;
    return api
      .botRequests()
      .then((r) => own === asked.current && (setData(r), setError(null)))
      .catch((e: Error) => own === asked.current && setError(e.message));
  }, []);

  // New calls show up without a reload while the list is open: at once when the server says so, else in 20 s (5 minutes in a hidden tab).
  useEffect(() => {
    void load();
    const stop = poll(load, 20_000);
    return () => {
      stop();
      // A counter, not a DOM node: the latest value is the one to move past.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      asked.current++;
    };
  }, [load]);
  useRequestsChanged(load);

  const handle = async (r: BotRequest, outcome: "called" | "dismissed" | "open") => {
    setBusy(r.id);
    setError(null);
    try {
      await api.handleBotRequest(r.id, outcome);
      void load();
      onCountChanged?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const siteName = (id: string) => sites.find((s) => s.id === id)?.name ?? id;

  const card = (r: BotRequest) => (
    <li key={r.id} className="space-y-1.5 rounded-lg border border-border bg-surface p-3 text-sm" data-request={r.id}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {r.urgent && <span className="rounded-sm bg-destructive px-1.5 inline-block text-[11px] font-semibold leading-5 text-white first-letter:uppercase">pilne</span>}
        <span className="font-medium">{CATEGORY_LABEL[r.category]}</span>
        <span className="text-muted-foreground">
          · {siteName(r.siteId)} ·{" "}
          {/* Still open a day after the call: the date in red, so an overdue callback stands out. */}
          <span className={!r.handledAt && Date.now() - Date.parse(r.createdAt) > DAY ? "font-medium text-destructive" : undefined}>{when(r.createdAt)}</span>
        </span>
      </div>
      <p>
        <strong>{r.name}</strong>, <a href={`tel:${r.phone}`} className="tabular-nums">{r.phone}</a>
        {r.returning === true && <span className="text-muted-foreground"> · stały pacjent</span>}
        {r.returning === false && <span className="text-muted-foreground"> · nowy pacjent</span>}
        {r.patientId && (
          <Button size="sm" variant="link" className="ml-1 h-auto px-0" onClick={() => onOpenPatient(r.patientId!)}>
            karta: {r.patientName}
          </Button>
        )}
      </p>
      {r.preferred && <p className="text-muted-foreground">Prosi o: {r.preferred}</p>}
      {r.visit ? (
        <p className="flex flex-wrap items-center gap-2">
          <span>
            Termin: {when(r.visit.startsAt)} · {r.visit.staffName}
          </span>
          <StatusBadge status={r.visit.status} />
          <Button size="sm" variant="link" className="h-auto px-0" onClick={() => onOpenVisit(r.visit!.siteId, toClinicTime(r.visit!.startsAt).date, r.visit!.id)}>
            Pokaż w terminarzu →
          </Button>
        </p>
      ) : (
        r.category === "book" && <p className="text-muted-foreground">Bez terminu w kalendarzu: zadzwoń i umów.</p>
      )}
      {r.handledAt ? (
        <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
          {OUTCOME_LABEL[r.outcome!]} · {r.handledBy ?? "?"} · {when(r.handledAt)}
          {r.outcome !== "booked" && (
            <Button size="sm" variant="link" className="h-auto px-0" disabled={busy === r.id} onClick={() => handle(r, "open")}>
              Przywróć na listę
            </Button>
          )}
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5 pt-1">
          <Button size="sm" variant="outline" disabled={busy === r.id} onClick={() => handle(r, "called")}>
            Załatwione
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy === r.id}
            onClick={() => handle(r, "dismissed")}
            title={r.visit?.status === "tentative" ? "Odrzuca zgłoszenie i odwołuje wizytę do potwierdzenia" : "Odrzuca zgłoszenie"}
          >
            Odrzuć
          </Button>
        </div>
      )}
    </li>
  );

  return (
    <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-4 lg:px-6 lg:py-5">
      <div className="mx-auto max-w-3xl space-y-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Zgłoszenia od Recepcji AI</h1>
          <p className="text-sm text-muted-foreground">
            Rozmowy, które odebrał bot. Wizyta z terminem czeka w terminarzu jako przerywana „do potwierdzenia”: potwierdź ją albo odwołaj w
            jej panelu. Pozostałe sprawy zamknij przyciskiem „Załatwione”.
          </p>
        </div>
        <DeskToday />
        {error && <p className="text-sm text-destructive">{error}</p>}
        {!data ? (
          <p className="text-sm text-muted-foreground">Ładowanie…</p>
        ) : (
          <>
            {data.open.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">Brak nowych zgłoszeń.</p>
            ) : (
              <ul className="space-y-2" data-testid="bot-open">{data.open.map(card)}</ul>
            )}
            {data.handled.length > 0 && (
              <section className="space-y-2">
                <h2 className="text-sm font-medium text-muted-foreground">Załatwione w ostatnich 30 dniach</h2>
                <ul className="space-y-2 opacity-80">{data.handled.map(card)}</ul>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
