import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { useCallback, useEffect, useState } from "react";
import { api, type SiteOpening } from "../lib/api.ts";
import { todayInClinic } from "../lib/time.ts";

const NO_DESK_NOTE = "nie ma rejestracji";

/** Today's weekday, 1 = Monday ... 7 = Sunday, in the clinic. */
function todayWeekday(today: string): number {
  const day = new Date(`${today}T12:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

/**
 * "Rejestracja dziś" for each site with desk hours (Poddębice): today's hours, and one click for "dziś nie ma
 * rejestracji" when nobody comes in. The phone then sends that site's calls to Turek or takes a callback request,
 * at once and only for today; "Przywróć grafik" undoes it. Hours themselves are in Ustawienia → Godziny otwarcia.
 */
export function DeskToday() {
  const [sites, setSites] = useState<SiteOpening[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const today = todayInClinic();

  const load = useCallback(() => {
    api
      .deskHours()
      .then((r) => (setSites(r.sites.filter((s) => s.week.length > 0)), setError(null)))
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const change = async (site: string, absent: boolean) => {
    setBusy(site);
    setError(null);
    try {
      if (absent) await api.saveDeskException(site, today, { opens: null, closes: null, note: NO_DESK_NOTE });
      else await api.deleteDeskException(site, today);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (!sites.length && !error) return null;
  const weekday = todayWeekday(today);

  return (
    <section className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm" aria-label="Rejestracja dziś">
      {sites.map((s) => {
        const exception = s.exceptions.find((x) => x.date === today);
        const usual = s.week.find((d) => d.weekday === weekday);
        const hours = exception ? (exception.closed ? null : `${exception.opens}–${exception.closes}`) : usual ? `${usual.opens}–${usual.closes}` : null;
        return (
          <div key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1" data-desk={s.id}>
            <span>
              Rejestracja w placówce {s.name} dziś:{" "}
              {hours ? <strong className="tabular-nums">{hours}</strong> : <strong className="text-destructive">nie ma</strong>}
              {exception && <span className="text-muted-foreground"> (zmienione na dziś)</span>}
            </span>
            {exception ? (
              <Button size="sm" variant="outline" className="ml-auto" disabled={busy === s.id} onClick={() => change(s.id, false)}>
                Przywróć grafik
              </Button>
            ) : (
              usual && (
                <Button size="sm" variant="outline" className="ml-auto" disabled={busy === s.id} onClick={() => change(s.id, true)}>
                  Dziś nie ma rejestracji
                </Button>
              )
            )}
          </div>
        );
      })}
      <p className="text-xs text-muted-foreground">Bez rejestracji telefony z tej placówki dzwonią w Turku, a gdy Turek jest zamknięty, bot przyjmuje prośbę o oddzwonienie.</p>
      {error && <p className="text-destructive">{error}</p>}
    </section>
  );
}
