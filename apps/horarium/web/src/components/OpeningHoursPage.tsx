import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input, Label } from "@opus-magnum/dentaplus-ui/components/field";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type OpeningDay, type SiteOpening } from "../lib/api.ts";
import { WEEKDAY_NAMES } from "../lib/schedule.ts";
import { todayInClinic } from "../lib/time.ts";
import { DateInput, TimeInput } from "./SizedInput.tsx";

const dateFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "UTC", weekday: "short", day: "numeric", month: "long", year: "numeric" });
const formatDate = (iso: string) => dateFmt.format(new Date(`${iso}T12:00:00Z`));

/** Opening hours or desk hours: where they are saved, and how a day of each is named. */
interface HoursKind {
  load: () => Promise<{ sites: SiteOpening[] }>;
  saveWeek: (site: string, week: OpeningDay[]) => Promise<unknown>;
  saveException: (site: string, date: string, body: { opens: string | null; closes: string | null; note: string | null }) => Promise<unknown>;
  deleteException: (site: string, date: string) => Promise<unknown>;
  /** A day off: "zamknięte" or "bez rejestracji"; a working day's checkbox: "otwarte" or "rejestracja". */
  off: string;
  on: string;
  exceptionsTitle: string;
  noExceptions: string;
  placeholder: string;
}

const OPENING: HoursKind = {
  load: api.openingHours,
  saveWeek: api.saveOpeningWeek,
  saveException: api.saveOpeningException,
  deleteException: api.deleteOpeningException,
  off: "zamknięte",
  on: "otwarte",
  exceptionsTitle: "Święta i zmienione dni",
  noExceptions: "Brak. Dodaj np. Wigilię albo dzień ze skróconymi godzinami.",
  placeholder: "np. Wigilia",
};

const DESK: HoursKind = {
  load: api.deskHours,
  saveWeek: api.saveDeskWeek,
  saveException: api.saveDeskException,
  deleteException: api.deleteDeskException,
  off: "bez rejestracji",
  on: "rejestracja",
  exceptionsTitle: "Dni bez rejestracji albo z innymi godzinami",
  noExceptions: "Brak. Recepcja może też zaznaczyć „dziś nie ma rejestracji” w zakładce Od bota.",
  placeholder: "np. urlop",
};

/** Settings → opening hours of each site, plus holidays and changed days; then the hours its reception desk is staffed. */
export function OpeningHoursPage() {
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-4 lg:px-6 lg:py-5">
      <div className="mx-auto max-w-5xl space-y-4">
        <h1 className="text-xl font-semibold tracking-tight">Godziny otwarcia</h1>
        <p className="text-xs text-muted-foreground">
          Godziny placówek podaje bot recepcji i strona kliniki (adres <code>/api/public/opening-hours</code>). Dni
          zamknięte w wyjątkach są pomijane przy układaniu grafiku pracy.
        </p>
        <HoursGrid kind={OPENING} />
        <h2 className="pt-4 text-lg font-semibold tracking-tight">Godziny rejestracji (telefon)</h2>
        <p className="text-xs text-muted-foreground">
          Kiedy ktoś jest w rejestracji i odbiera telefon w placówce. Poza tymi godzinami połączenie do recepcji idzie do
          Turku (gdy Turek jest otwarty), a gdy nikogo nie ma, bot przyjmuje prośbę o oddzwonienie. Placówka bez godzin
          rejestracji odbiera telefon w godzinach otwarcia.
        </p>
        <HoursGrid kind={DESK} />
      </div>
    </div>
  );
}

function HoursGrid({ kind }: { kind: HoursKind }) {
  const [sites, setSites] = useState<SiteOpening[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    kind
      .load()
      .then((r) => setSites(r.sites))
      .catch((e: Error) => setError(e.message));
  }, [kind]);
  useEffect(load, [load]);

  return (
    <>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        {sites.map((s) => (
          <SiteCard key={s.id} kind={kind} site={s} onChanged={load} />
        ))}
      </div>
    </>
  );
}

type Row = { open: boolean; opens: string; closes: string };

function toRows(week: OpeningDay[]): Row[] {
  return WEEKDAY_NAMES.map((_, i) => {
    const d = week.find((w) => w.weekday === i + 1);
    return d ? { open: true, opens: d.opens, closes: d.closes } : { open: false, opens: "08:00", closes: "16:00" };
  });
}

function SiteCard({ kind, site, onChanged }: { kind: HoursKind; site: SiteOpening; onChanged: () => void }) {
  const [rows, setRows] = useState<Row[]>(() => toRows(site.week));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setRows(toRows(site.week));
    setDirty(false);
  }, [site.week]);

  const setRow = (i: number, patch: Partial<Row>) => {
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    setDirty(true);
    setMessage(null);
  };

  const copyMonday = () => {
    const monday = rows[0];
    setRows(rows.map((r, i) => (i > 0 && i < 5 ? { ...monday } : r)));
    setDirty(true);
  };

  const save = async () => {
    const week = rows
      .map((r, i) => ({ ...r, weekday: i + 1 }))
      .filter((r) => r.open)
      .map(({ weekday, opens, closes }) => ({ weekday, opens, closes }));
    setBusy(true);
    try {
      await kind.saveWeek(site.id, week);
      setMessage({ ok: true, text: "Zapisano." });
      onChanged();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-lg border border-border bg-surface">
      <h2 className="border-b border-border px-4 py-3 text-[15px] font-semibold">{site.name}</h2>
      <div className="space-y-1 p-3 sm:p-4">
        {rows.map((r, i) => (
          <div key={i} className="flex items-center gap-2 text-sm sm:gap-3">
            <label className="flex w-20 shrink-0 items-center gap-2 pointer-coarse:min-h-10 sm:w-36">
              <input
                type="checkbox"
                checked={r.open}
                onChange={(e) => setRow(i, { open: e.target.checked })}
                aria-label={`${WEEKDAY_NAMES[i]} ${kind.on}`}
              />
              {/* Phones: "pon", "wto"… so both times fit beside the day. */}
              <span className="capitalize sm:hidden">{WEEKDAY_NAMES[i].slice(0, 3)}</span>
              <span className="capitalize max-sm:hidden">{WEEKDAY_NAMES[i]}</span>
            </label>
            {r.open ? (
              <>
                <TimeInput
                  value={r.opens}
                  onChange={(e) => setRow(i, { opens: e.target.value })}
                  aria-label={`${WEEKDAY_NAMES[i]} od`}
                  required
                />
                <span className="text-muted-foreground">–</span>
                <TimeInput
                  value={r.closes}
                  onChange={(e) => setRow(i, { closes: e.target.value })}
                  aria-label={`${WEEKDAY_NAMES[i]} do`}
                  required
                />
              </>
            ) : (
              <span className="text-xs text-muted-foreground">{kind.off}</span>
            )}
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2 pt-3">
          <Button size="sm" onClick={save} disabled={busy || !dirty}>
            {busy ? "Zapisywanie…" : "Zapisz godziny"}
          </Button>
          <Button size="sm" variant="ghost" onClick={copyMonday}>
            Jak poniedziałek (pn–pt)
          </Button>
          {message && (
            <span role="status" className={`text-xs ${message.ok ? "text-muted-foreground" : "text-destructive"}`}>
              {message.text}
            </span>
          )}
        </div>
      </div>
      <Exceptions kind={kind} site={site} onChanged={onChanged} />
    </section>
  );
}

function Exceptions({ kind, site, onChanged }: { kind: HoursKind; site: SiteOpening; onChanged: () => void }) {
  const [date, setDate] = useState("");
  const [closed, setClosed] = useState(true);
  const [opens, setOpens] = useState("08:00");
  const [closes, setCloses] = useState("13:00");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const today = todayInClinic();

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!date) return;
    setError(null);
    try {
      await kind.saveException(site.id, date, {
        opens: closed ? null : opens,
        closes: closed ? null : closes,
        note: note.trim() || null,
      });
      setDate("");
      setNote("");
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const remove = async (day: string) => {
    try {
      await kind.deleteException(site.id, day);
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const upcoming = site.exceptions.filter((x) => x.date >= today);

  return (
    <div className="border-t border-border p-3 sm:p-4">
      <h3 className="mb-2 text-[13px] font-semibold text-muted-foreground">{kind.exceptionsTitle}</h3>
      {upcoming.length ? (
        <ul className="mb-3 divide-y divide-border text-sm">
          {upcoming.map((x) => (
            <li key={x.date} className="flex flex-wrap items-center gap-x-3 py-1.5 max-sm:pr-16 max-sm:relative">
              <span className="w-full sm:w-48">{formatDate(x.date)}</span>
              <span className={`whitespace-nowrap ${x.closed ? "text-destructive" : ""}`}>
                {x.closed ? kind.off : `${x.opens}–${x.closes}`}
              </span>
              {x.note && <span className="min-w-0 truncate text-xs text-muted-foreground">{x.note}</span>}
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto max-sm:absolute max-sm:top-1/2 max-sm:right-0 max-sm:-translate-y-1/2"
                onClick={() => remove(x.date)}
              >
                Usuń
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-3 text-xs text-muted-foreground">{kind.noExceptions}</p>
      )}
      <form onSubmit={add} className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor={`ex-date-${kind.off}-${site.id}`}>Dzień</Label>
          <DateInput
            id={`ex-date-${kind.off}-${site.id}`}
            min={today}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            required
          />
        </div>
        <label className="flex h-8 items-center gap-1.5 text-sm">
          <input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} />
          <span className="first-letter:uppercase">{kind.off}</span>
        </label>
        {!closed && (
          <>
            <TimeInput value={opens} onChange={(e) => setOpens(e.target.value)} aria-label="Od" />
            <TimeInput value={closes} onChange={(e) => setCloses(e.target.value)} aria-label="Do" />
          </>
        )}
        <div className="min-w-32 flex-1 space-y-1">
          <Label htmlFor={`ex-note-${kind.off}-${site.id}`}>Opis</Label>
          <Input
            id={`ex-note-${kind.off}-${site.id}`}
            className="h-8"
            placeholder={kind.placeholder}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
        <Button type="submit" size="sm" variant="outline" className="h-8">
          Dodaj
        </Button>
      </form>
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
