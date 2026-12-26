import { CheckIcon, ClipboardDocumentIcon, PhoneArrowDownLeftIcon, XMarkIcon } from "@heroicons/react/20/solid";
import { useEffect, useMemo, useState } from "react";
import { api, STATUS_LABEL, type PatientLookup, type Site } from "../lib/api.ts";
import { signalUp } from "../lib/kept-days.ts";
import { formatCaller, formatDuration, lookupDigits, ringKey, shownCalls, type LiveCall } from "../lib/live-calls.ts";
import { ALL_SITES, siteColor, siteName } from "../lib/sites.ts";
import { toClinicTime } from "../lib/time.ts";
import { requestsChanged, visitsChanged } from "../lib/visit-changes.ts";

const visitFmt = new Intl.DateTimeFormat("pl-PL", {
  timeZone: "Europe/Warsaw",
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const dayFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "numeric", month: "short", year: "numeric" });

const CALLS_URL = "/api/calls/stream";
export const VISITS_URL = "/api/visits/stream";
/** Longest wait before opening a refused stream again: doubles from the first to the last while refused. */
const RETRY_FIRST_MS = 5_000;
const RETRY_LAST_MS = 30_000;
/** Calls the server has not confirmed for this long since the tab was hidden go away: they may be long over. */
export const FORGET_MS = 60_000;

/**
 * The stream of calls (src/live-calls.ts), open only while the tab is visible: over plain HTTP a browser allows
 * six connections to a server for all its tabs together, and a stream holds one. A hidden tab gives no sign of
 * a call anyway, and the server sends the current calls as soon as the stream opens. The browser reconnects a
 * dropped stream by itself, but not a refused one (session ended, server restarting).
 *
 * The same stream says when visits changed. Only reception opens it (the server refuses the other roles);
 * they pass VISITS_URL, a stream without the calls. Both also say when requests changed, to all but doctors.
 */
export function watchCalls(onCalls: (calls: LiveCall[], demo?: boolean) => void, url = CALLS_URL): () => void {
  let source: EventSource | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let forget: ReturnType<typeof setTimeout> | undefined;
  let refused = 0;
  let lost = false;
  const close = () => {
    clearTimeout(retry);
    source?.close();
    signalUp(false);
  };
  const open = () => {
    close();
    const stream = new EventSource(url);
    source = stream;
    stream.onopen = () => {
      refused = 0;
      signalUp(true);
      // Something may have changed while nobody could tell this tab (the server restarted, or ended the stream).
      if (lost) {
        visitsChanged();
        requestsChanged();
      }
      lost = false;
    };
    stream.addEventListener("visits", visitsChanged);
    stream.addEventListener("requests", requestsChanged);
    stream.onmessage = (e) => {
      clearTimeout(forget);
      try {
        const data = JSON.parse(e.data) as { calls: LiveCall[]; demo: boolean };
        onCalls(data.calls, data.demo);
      } catch {
        // A broken message: the next one carries the whole list again.
      }
    };
    stream.onerror = () => {
      lost = true;
      signalUp(false);
      if (stream.readyState !== EventSource.CLOSED) return;
      // Random, so the desks do not all come back at the same moment.
      const longest = Math.min(RETRY_LAST_MS, RETRY_FIRST_MS * 2 ** refused++);
      clearTimeout(retry); // One retry at a time, also when a stream reports its end twice.
      retry = setTimeout(open, longest * (0.4 + 0.6 * Math.random()));
    };
  };
  const follow = () => {
    refused = 0;
    if (document.visibilityState !== "hidden") return open();
    close();
    clearTimeout(forget);
    forget = setTimeout(() => onCalls([]), FORGET_MS);
  };
  follow();
  document.addEventListener("visibilitychange", follow);
  window.addEventListener("online", follow);
  return () => {
    document.removeEventListener("visibilitychange", follow);
    window.removeEventListener("online", follow);
    clearTimeout(forget);
    close();
  };
}

/** The calls ringing at reception, as the phone system reports them; other roles only hear of changed visits. */
export function useLiveCalls(reception: boolean): { calls: LiveCall[]; demo: boolean } {
  const [state, setState] = useState<{ calls: LiveCall[]; demo: boolean }>({ calls: [], demo: false });
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    return watchCalls((calls, demo) => setState((was) => ({ calls, demo: demo ?? was.demo })), reception ? CALLS_URL : VISITS_URL);
  }, [reception]);
  return state;
}

/** Ticks while a call is on screen: durations and the moment a finished call leaves. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/**
 * "Kto dzwoni": the bottom right corner of reception's screen while a patient's call rings at reception
 * (the desk phone, or Poddębice's mobile, which shows Turek's number). The caller's number and, when a card
 * has it, who it is and their next visits. Only calls for the clinic chosen in the calendar.
 */
export function CallerCorner({
  calls,
  demo,
  site,
  sites,
  onOpenPatient,
  onOpenVisit,
}: {
  calls: LiveCall[];
  demo: boolean;
  site: string;
  sites: Site[];
  onOpenPatient: (patientId: number) => void;
  onOpenVisit: (siteId: string, day: string, appointmentId: number) => void;
}) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const now = useNow(calls.length > 0);
  const shown = useMemo(() => shownCalls(calls, site, closed, now), [calls, site, closed, now]);
  const close = (call: LiveCall) => setClosed((was) => new Set(was).add(ringKey(call)));

  if (!shown.length && !demo) return null;
  return (
    <div
      className="pointer-events-none fixed right-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 flex w-[min(22rem,calc(100vw-1.5rem))] flex-col items-end gap-2 md:right-4 md:bottom-4"
      aria-live="polite"
      data-testid="caller-corner"
    >
      {shown.map((call) => (
        <CallCard
          key={ringKey(call)}
          call={call}
          now={now}
          sites={sites}
          onClose={() => close(call)}
          onOpenPatient={onOpenPatient}
          onOpenVisit={onOpenVisit}
        />
      ))}
      {demo && <DemoButton site={site} />}
    </div>
  );
}

function CallCard({
  call,
  now,
  sites,
  onClose,
  onOpenPatient,
  onOpenVisit,
}: {
  call: LiveCall;
  now: number;
  sites: Site[];
  onClose: () => void;
  onOpenPatient: (patientId: number) => void;
  onOpenVisit: (siteId: string, day: string, appointmentId: number) => void;
}) {
  const ringing = call.state === "ringing";
  const status =
    call.state === "ringing"
      ? "Dzwoni"
      : call.state === "answered"
        ? `Rozmowa ${formatDuration(now - Date.parse(call.answeredAt ?? call.ringingAt))}`
        : call.state === "unanswered"
          ? "Nieodebrane"
          : "Zakończona";
  return (
    <section
      className="call-card pointer-events-auto w-full overflow-hidden rounded-xl border border-border bg-surface text-sm shadow-lg ring-1 ring-black/5"
      aria-label={`Połączenie: ${call.caller ? formatCaller(call.caller) : "numer zastrzeżony"}`}
      data-state={call.state}
      data-testid="caller-card"
    >
      <header className="flex items-center gap-2 border-b border-border px-3 py-2" style={{ boxShadow: `inset 3px 0 0 ${siteColor(call.site)}` }}>
        <span className={`relative flex size-6 items-center justify-center rounded-full ${ringing ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
          {ringing && <span className="call-pulse absolute inset-0 rounded-full bg-primary" aria-hidden="true" />}
          <PhoneArrowDownLeftIcon className="relative size-3.5" aria-hidden="true" />
        </span>
        <span className="font-medium tabular-nums">{status}</span>
        <span className="truncate text-muted-foreground">· {siteName(sites, call.site)}</span>
        <button
          type="button"
          onClick={onClose}
          className="-mr-1 ml-auto flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:size-9"
          aria-label="Zamknij"
          title="Zamknij"
        >
          <XMarkIcon className="size-4" aria-hidden="true" />
        </button>
      </header>
      <div className="px-3 pt-2 pb-3">
        {call.caller ? <CallerNumber caller={call.caller} /> : <p className="text-base font-semibold">Numer zastrzeżony</p>}
        {call.caller && <CardsFor caller={call.caller} sites={sites} onOpenPatient={onOpenPatient} onOpenVisit={onOpenVisit} />}
      </div>
    </section>
  );
}

function CallerNumber({ caller }: { caller: string }) {
  const [copied, setCopied] = useState(false);
  const text = formatCaller(caller);
  const copy = () => {
    navigator.clipboard
      ?.writeText(text.replace(/\s/g, ""))
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {});
  };
  return (
    <div className="flex items-center gap-1.5">
      <p className="text-lg font-semibold tracking-wide tabular-nums" data-testid="caller-number">
        {text}
      </p>
      <button
        type="button"
        onClick={copy}
        className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        aria-label={copied ? "Skopiowano" : "Kopiuj numer"}
        title={copied ? "Skopiowano" : "Kopiuj numer"}
      >
        {copied ? <CheckIcon className="size-4 text-primary" aria-hidden="true" /> : <ClipboardDocumentIcon className="size-4" aria-hidden="true" />}
      </button>
    </div>
  );
}

/** The cards with this number (a family can share one), looked up once per call. */
function CardsFor({
  caller,
  sites,
  onOpenPatient,
  onOpenVisit,
}: {
  caller: string;
  sites: Site[];
  onOpenPatient: (patientId: number) => void;
  onOpenVisit: (siteId: string, day: string, appointmentId: number) => void;
}) {
  const [found, setFound] = useState<PatientLookup[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    const digits = lookupDigits(caller);
    api
      .lookupPatients(digits)
      // The search also matches part of a number; the corner wants this number only.
      .then((r) => live && setFound(r.filter((p) => p.phone && lookupDigits(p.phone) === digits)))
      .catch(() => live && setError(true));
    return () => {
      live = false;
    };
  }, [caller]);

  if (error) return <p className="mt-1 text-muted-foreground">Nie udało się sprawdzić kart.</p>;
  if (!found) return <p className="mt-1 text-muted-foreground">Szukam karty…</p>;
  if (!found.length) return <p className="mt-1 text-muted-foreground">Nowy numer: nie ma karty z tym telefonem.</p>;
  return (
    <ul className="mt-1.5 max-h-64 space-y-2 overflow-auto" data-testid="caller-cards">
      {found.length > 1 && <li className="text-xs text-muted-foreground">Ten numer ma {found.length} {found.length >= 5 ? "kart" : "karty"}:</li>}
      {found.slice(0, 4).map((p) => (
        <li key={p.id}>
          <button type="button" onClick={() => onOpenPatient(p.id)} className="text-left font-medium text-primary hover:underline" title="Otwórz kartę pacjenta">
            {p.firstName} {p.lastName}
          </button>
          {p.birthDate && <span className="ml-1.5 text-xs text-muted-foreground">ur. {p.birthDate.slice(0, 4)}</span>}
          {p.upcoming.length ? (
            <ul className="mt-0.5 space-y-0.5">
              {p.upcoming.slice(0, 2).map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    onClick={() => onOpenVisit(v.siteId, toClinicTime(v.startsAt).date, v.id)}
                    className="flex w-full items-center gap-1.5 rounded-sm px-1 py-0.5 text-left text-xs hover:bg-muted"
                    title="Pokaż wizytę w terminarzu"
                  >
                    <span className="size-2 shrink-0 rounded-full" style={{ background: siteColor(v.siteId) }} aria-label={siteName(sites, v.siteId)} />
                    <span className="font-medium">{visitFmt.format(new Date(v.startsAt))}</span>
                    <span className="min-w-0 truncate text-muted-foreground">
                      {v.staffName}
                      {v.status !== "booked" ? ` · ${STATUS_LABEL[v.status]}` : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-0.5 text-xs text-muted-foreground">
              Brak umówionych wizyt{p.lastVisit ? ` · ostatnia ${dayFmt.format(new Date(p.lastVisit))}` : ""}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The Mac preview has no phone system: this plays a made-up call (a demo patient, or a new number). */
function DemoButton({ site }: { site: string }) {
  const [busy, setBusy] = useState(false);
  const play = (known: boolean) => {
    setBusy(true);
    api
      .demoCall(site === ALL_SITES ? "poddebice" : site, known)
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  return (
    <div className="pointer-events-auto flex gap-1 rounded-full border border-dashed border-border bg-surface/90 p-1 text-xs shadow-sm">
      <span className="px-2 py-1 text-muted-foreground">Podgląd:</span>
      <button type="button" disabled={busy} onClick={() => play(true)} className="rounded-full px-2 py-1 font-medium hover:bg-muted disabled:opacity-50">
        Zadzwoń jako pacjent
      </button>
      <button type="button" disabled={busy} onClick={() => play(false)} className="rounded-full px-2 py-1 font-medium hover:bg-muted disabled:opacity-50">
        Nowy numer
      </button>
    </div>
  );
}
