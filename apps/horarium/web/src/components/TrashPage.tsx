// "Kosz": patient visits deleted in the calendar, newest deletion first. Anyone (reception, hygienists,
// doctors, admins) brings one back with "Przywróć": it returns as it was, at its own time. If someone else has
// been booked there in the meantime, the visit can come back as a double booking beside them.
import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { useCallback, useEffect, useState } from "react";
import { api, isOverlap, STATUS_LABEL, type Site, type Staff, type TrashedAppointment } from "../lib/api.ts";
import { siteName } from "../lib/sites.ts";
import { formatDay, formatMinutes, toClinicTime } from "../lib/time.ts";
import { appointmentLabel } from "../lib/visits.ts";

const when = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

interface Props {
  /** The calendar's clinic ("all" for both). */
  site: string;
  sites: Site[];
  staff: Staff[];
  /** "Pokaż w terminarzu" after bringing a visit back. */
  onOpenVisit: (siteId: string, date: string, appointmentId: number) => void;
}

export function TrashPage({ site, sites, staff, onOpenVisit }: Props) {
  const [rows, setRows] = useState<TrashedAppointment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  // The visit whose slot is taken now: offered back as a double booking.
  const [clash, setClash] = useState<number | null>(null);
  const [restored, setRestored] = useState<TrashedAppointment | null>(null);

  const load = useCallback(() => {
    api
      .trash(site)
      .then((r) => {
        setRows(r);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [site]);
  useEffect(() => load(), [load]);

  const restore = async (a: TrashedAppointment, allowOverlap = false) => {
    setBusy(a.id);
    setError(null);
    try {
      await api.restoreAppointment(a.id, allowOverlap);
      setClash(null);
      setRestored(a);
      load();
    } catch (err) {
      if (isOverlap(err)) setClash(a.id);
      else setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const staffName = (id: number) => staff.find((s) => s.id === id)?.name ?? "";

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight">Kosz</h1>
        <p className="text-sm text-muted-foreground">
          Wizyty usunięte z terminarza w ostatnich 90 dniach{site === "all" ? "" : ` (${siteName(sites, site)})`}. „Przywróć” wstawia wizytę z
          powrotem w jej termin, z tym samym statusem.
        </p>
      </header>

      {restored && (
        <p className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-primary-soft px-3 py-2 text-sm" role="status">
          Przywrócono wizytę: {appointmentLabel(restored)}.
          <Button
            size="sm"
            variant="link"
            className="px-0"
            onClick={() => onOpenVisit(restored.siteId, toClinicTime(restored.startsAt).date, restored.id)}
          >
            Pokaż w terminarzu →
          </Button>
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {rows === null ? (
        <p className="text-sm text-muted-foreground">Wczytywanie…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Kosz jest pusty.</p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border bg-surface" data-testid="trash-list">
          {rows.map((a) => {
            const start = toClinicTime(a.startsAt);
            const end = toClinicTime(a.endsAt);
            return (
              <li key={a.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-3 py-2.5 text-sm" data-appt={a.id}>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{appointmentLabel(a)}</p>
                  <p className="text-muted-foreground">
                    {formatDay(start.date)}, {formatMinutes(start.minutes)}–{formatMinutes(end.minutes)} · {staffName(a.staffId)} ·{" "}
                    {siteName(sites, a.siteId)}
                    {a.serviceName ? ` · ${a.serviceName}` : ""} · było: {STATUS_LABEL[a.deletedFromStatus]}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Usunięta {when.format(new Date(a.deletedAt))}
                    {a.deletedBy ? ` przez: ${a.deletedBy}` : ""}
                  </p>
                  {clash === a.id && (
                    <div className="mt-2 space-y-2 rounded-md border border-warning/50 bg-warning/10 p-2">
                      <p>W tym czasie jest już inna wizyta u tej osoby. Przywrócić jako podwójną wizytę, obok tamtej?</p>
                      <div className="flex gap-2">
                        <Button size="sm" disabled={busy !== null} onClick={() => restore(a, true)}>
                          Przywróć jako podwójną
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setClash(null)}>
                          Anuluj
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
                {clash !== a.id && (
                  <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => restore(a)}>
                    Przywróć
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
