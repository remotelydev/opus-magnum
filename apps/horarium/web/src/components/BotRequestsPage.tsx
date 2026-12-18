import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { StatusBadge } from "@opus-magnum/dentaplus-ui/components/status";
import { useEffect, useState } from "react";
import { api, type BotRequest, type PhoneForward, type Site } from "../lib/api.ts";
import { toClinicTime } from "../lib/time.ts";

const timeFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const when = (iso: string) => timeFmt.format(new Date(iso));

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
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let current = true;
    api
      .botRequests()
      .then((r) => current && (setData(r), setError(null)))
      .catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [reloadKey]);

  // New calls show up without a reload while the list is open.
  useEffect(() => {
    const timer = setInterval(() => setReloadKey((k) => k + 1), 20_000);
    return () => clearInterval(timer);
  }, []);

  const handle = async (r: BotRequest, outcome: "called" | "dismissed" | "open") => {
    setBusy(r.id);
    setError(null);
    try {
      await api.handleBotRequest(r.id, outcome);
      setReloadKey((k) => k + 1);
      onCountChanged?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const siteName = (id: string) => sites.find((s) => s.id === id)?.name ?? id;

  // "Przekierowanie na komórkę" (Poddębice): on while someone is at that desk, so calls ring its mobile, not the bot.
  const [forwards, setForwards] = useState<PhoneForward[]>([]);
  const [forwardBusy, setForwardBusy] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    api
      .phoneForward()
      .then((r) => current && setForwards(r))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [reloadKey]);
  const toggleForward = async (f: PhoneForward) => {
    setForwardBusy(f.siteId);
    setError(null);
    try {
      await api.setPhoneForward(f.siteId, !f.on);
      setForwards(await api.phoneForward());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setForwardBusy(null);
    }
  };

  const card = (r: BotRequest) => (
    <li key={r.id} className="space-y-1.5 rounded-lg border border-border bg-surface p-3 text-sm" data-request={r.id}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {r.urgent && <span className="rounded-sm bg-destructive px-1.5 text-[11px] font-semibold uppercase leading-5 text-white">pilne</span>}
        <span className="font-medium">{CATEGORY_LABEL[r.category]}</span>
        <span className="text-muted-foreground">· {siteName(r.siteId)} · {when(r.createdAt)}</span>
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
    <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-4">
      <div className="mx-auto max-w-3xl space-y-4">
        <div>
          <h1 className="text-base font-semibold">Zgłoszenia od Recepcji AI</h1>
          <p className="text-sm text-muted-foreground">
            Rozmowy, które odebrał bot. Wizyta z terminem czeka w terminarzu jako przerywana „do potwierdzenia”: potwierdź ją albo odwołaj w
            jej panelu. Pozostałe sprawy zamknij przyciskiem „Załatwione”.
          </p>
        </div>
        {forwards.map((f) => (
          <section
            key={f.siteId}
            className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm ${f.on ? "border-primary bg-primary/5" : "border-border bg-surface"}`}
            data-forward={f.siteId}
          >
            <div className="space-y-0.5">
              <p className="font-medium">
                Telefon {f.site}: {f.on ? "przekierowanie na komórkę recepcji" : "odbiera Recepcja AI"}
              </p>
              <p className="text-muted-foreground">
                {f.on ? "Wyłącz, gdy nikogo nie ma na recepcji, wtedy odbierze Ola." : "Włącz, gdy ktoś jest na recepcji, wtedy dzwoni komórka zamiast Oli."}
                {f.changedAt && ` Zmienione ${when(f.changedAt)}${f.changedBy ? `, ${f.changedBy}` : ""}.`}
              </p>
            </div>
            <Button size="sm" variant={f.on ? "outline" : "primary"} disabled={forwardBusy === f.siteId} onClick={() => toggleForward(f)}>
              {f.on ? "Wyłącz przekierowanie" : "Włącz przekierowanie"}
            </Button>
          </section>
        ))}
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
