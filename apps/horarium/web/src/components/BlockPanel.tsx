import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input, Label } from "@opus-magnum/dentaplus-ui/components/field";
import { hourKeys } from "./MinutesInput.tsx";
import { useEffect, useState } from "react";
import { useSwapsInPlace } from "../lib/presence.ts";
import { api, type Appointment, type Site, type Staff, type VisitHistoryData } from "../lib/api.ts";
import { siteName } from "../lib/sites.ts";
import { formatMinutes, fromClinicTime, parseHhmm, toClinicTime } from "../lib/time.ts";
import { formatStamp } from "../lib/visit-history.ts";
import { blockRange } from "../lib/visits.ts";
import { AppointmentHistory } from "./AppointmentHistory.tsx";

interface Props {
  block: Appointment;
  staff: Staff[];
  sites: Site[];
  canEdit: boolean;
  onClose: () => void;
  onChanged: (message: string) => void;
}

/**
 * "Blokada": the panel for a doctor's time closed for a period. Reception changes the period or the note, or
 * removes the block; nothing can be booked in it while it stands.
 */
export function BlockPanel({ block: a, staff, sites, canEdit, onClose, onChanged }: Props) {
  const start = toClinicTime(a.startsAt);
  const end = toClinicTime(a.endsAt);
  const [fromDate, setFromDate] = useState(start.date);
  const [fromTime, setFromTime] = useState(formatMinutes(start.minutes));
  const [toDate, setToDate] = useState(end.date);
  const [toTime, setToTime] = useState(formatMinutes(end.minutes));
  const [text, setText] = useState(a.notes ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<VisitHistoryData | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) =>
      e.key === "Escape" && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let live = true;
    api
      .appointmentHistory(a.id)
      .then((h) => live && setHistory(h))
      .catch(() => live && setHistory(null));
    return () => {
      live = false;
    };
  }, [a.id, a.startsAt, a.endsAt, a.notes]);

  const doctor = staff.find((s) => s.id === a.staffId)?.name ?? "";

  const act = async (work: () => Promise<string>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      onChanged(await work());
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    const fromMin = parseHhmm(fromTime);
    const toMin = parseHhmm(toTime);
    if (fromMin === null || toMin === null) return setError("Godzina w formacie GG:MM, np. 9:15.");
    if (!fromDate || !toDate) return setError("Wybierz dzień początku i końca.");
    const startsAt = fromClinicTime(fromDate, fromMin);
    const endsAt = fromClinicTime(toDate, toMin);
    if (endsAt <= startsAt) return setError("Koniec blokady musi być po jej początku.");
    const body: Parameters<typeof api.updateAppointment>[1] = {};
    if (startsAt.getTime() !== new Date(a.startsAt).getTime()) body.startsAt = startsAt.toISOString();
    if (endsAt.getTime() !== new Date(a.endsAt).getTime() || body.startsAt) body.endsAt = endsAt.toISOString();
    if (text.trim() !== (a.notes ?? "").trim()) body.notes = text.trim() || null;
    if (!Object.keys(body).length) return;
    void act(async () => {
      const res = await api.updateAppointment(a.id, body);
      return res.warnings.length ? `Zapisano blokadę. Uwaga: ${res.warnings.join(" ")}` : "Zapisano blokadę.";
    });
  };

  const remove = () =>
    act(async () => {
      await api.deleteNote(a.id);
      onClose();
      return "Usunięto blokadę. Ten czas jest znowu wolny.";
    });

  const swapsInPlace = useSwapsInPlace();
  const created = history?.createdAt ? `Dodana ${formatStamp(history.createdAt)}${history.createdBy ? ` · ${history.createdBy}` : ""}` : null;

  return (
    <aside
      data-instant={swapsInPlace || undefined}
      className="panel-right fixed inset-0 z-40 flex flex-col gap-4 overflow-auto bg-surface p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-sm shadow-xl sm:left-auto sm:w-96 sm:border-l sm:border-border xl:static xl:z-auto xl:w-80 xl:shrink-0 xl:shadow-none"
      aria-label="Blokada terminarza"
      data-testid="block-panel"
    >
      <div className="flex items-start justify-between">
        <div>
          <h2 className="text-base font-medium">
            <span aria-hidden="true">🔒 </span>Blokada terminarza
          </h2>
          <p className="text-muted-foreground">{blockRange(a)}</p>
          <p className="text-muted-foreground">
            {doctor} · {siteName(sites, a.siteId)}
          </p>
          <p className="text-xs text-muted-foreground">W tym czasie nie da się umówić wizyty, a bot nie proponuje tych godzin.</p>
          {created && <p className="text-xs text-muted-foreground">{created}</p>}
        </div>
        <button
          onClick={onClose}
          aria-label="Zamknij"
          className="-mt-1 -mr-2 flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          ✕
        </button>
      </div>

      {canEdit ? (
        <>
          <section className="space-y-2">
            <div className="grid grid-cols-[1fr_6rem] gap-2">
              <div className="space-y-1">
                <Label htmlFor="bl-from-date">Od dnia</Label>
                <Input id="bl-from-date" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="bl-from-time">godz.</Label>
                <Input id="bl-from-time" value={fromTime} onChange={(e) => setFromTime(e.target.value)} {...hourKeys(fromTime, setFromTime)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="bl-to-date">Do dnia</Label>
                <Input id="bl-to-date" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="bl-to-time">godz.</Label>
                <Input id="bl-to-time" value={toTime} onChange={(e) => setToTime(e.target.value)} {...hourKeys(toTime, setToTime)} />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="bl-text">Notatka (nieobowiązkowa)</Label>
              <textarea
                id="bl-text"
                rows={3}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="np. Szkolenie, serwis unitu"
                className="w-full rounded-md border border-input bg-surface px-3 py-2 text-sm shadow-xs"
              />
            </div>
            <Button size="sm" variant="outline" disabled={busy} onClick={save} data-testid="block-save">
              Zapisz zmiany
            </Button>
          </section>

          <section className="space-y-2">
            {confirmDelete ? (
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Potwierdź usunięcie">
                <span>Usunąć blokadę?</span>
                <Button size="sm" variant="destructive" disabled={busy} onClick={() => void remove()} data-testid="block-delete-confirm">
                  Tak, usuń
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDelete(false)}>
                  Nie
                </Button>
              </div>
            ) : (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmDelete(true)} data-testid="block-delete">
                Usuń blokadę
              </Button>
            )}
          </section>
        </>
      ) : (
        a.notes?.trim() && <p className="whitespace-pre-line">{a.notes}</p>
      )}

      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}

      {history && history.events.length > 1 && (
        <details className="border-t border-border pt-3">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Historia blokady</summary>
          <div className="mt-2">
            <AppointmentHistory history={history} />
          </div>
        </details>
      )}
    </aside>
  );
}
