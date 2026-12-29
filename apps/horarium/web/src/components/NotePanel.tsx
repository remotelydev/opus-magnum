import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input, Label } from "@opus-magnum/dentaplus-ui/components/field";
import { hourKeys, MinutesInput } from "./MinutesInput.tsx";
import { useEffect, useState } from "react";
import { useSwapsInPlace } from "../lib/presence.ts";
import { api, type Appointment, type Site, type Staff, type VisitHistoryData } from "../lib/api.ts";
import { siteName } from "../lib/sites.ts";
import { formatMinutes, fromClinicTime, parseHhmm, toClinicTime } from "../lib/time.ts";
import { formatStamp } from "../lib/visit-history.ts";
import { AppointmentHistory } from "./AppointmentHistory.tsx";
import { PatientPicker } from "./BookingDialog.tsx";
import { MoveDialog } from "./MoveDialog.tsx";

interface Props {
  note: Appointment;
  staff: Staff[];
  sites: Site[];
  canEdit: boolean;
  onClose: () => void;
  onChanged: (message: string) => void;
  /** "Zmień termin": pick the note's new day and time in the doctor's week, as for a visit. */
  onReschedule?: (appointment: Appointment) => void;
  /** "Umów wizytę w tym czasie": the note covers the slot on screen, so the booking starts from here. */
  onBookHere?: (appointment: Appointment) => void;
  /** The card of the patient the note is about. */
  onOpenPatient?: (patientId: number) => void;
}

/**
 * "Notatka w grafiku": the panel for a note in a doctor's column. No patient, so no status buttons, no SMS
 * and no closing; reception edits the text, moves it, or deletes it.
 */
export function NotePanel({ note: a, staff, sites, canEdit, onClose, onChanged, onReschedule, onBookHere, onOpenPatient }: Props) {
  const start = toClinicTime(a.startsAt);
  const end = toClinicTime(a.endsAt);
  const [text, setText] = useState(a.notes ?? "");
  const [time, setTime] = useState(formatMinutes(start.minutes));
  const [length, setLength] = useState(end.minutes - start.minutes);
  const [pendingTime, setPendingTime] = useState<{ startsAt: Date; endsAt: Date; minutes: number } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<VisitHistoryData | null>(null);
  const [pickingPatient, setPickingPatient] = useState(false);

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
  }, [a.id, a.startsAt, a.endsAt, a.staffId, a.siteId, a.notes]);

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

  const saveText = () => {
    if (!text.trim()) return setError("Notatka nie może być pusta. Usuń ją, jeśli jest zbędna.");
    void act(async () => {
      await api.updateAppointment(a.id, { notes: text.trim() });
      return "Zapisano notatkę.";
    });
  };

  const saveTime = () => {
    const minutes = parseHhmm(time);
    if (minutes === null || length < 5) return setError("Godzina w formacie GG:MM i czas co najmniej 5 min.");
    const startsAt = fromClinicTime(start.date, minutes);
    setError(null);
    setPendingTime({ startsAt, endsAt: new Date(startsAt.getTime() + length * 60_000), minutes });
  };

  const confirmTime = async () => {
    if (!pendingTime) return;
    const ok = await act(async () => {
      await api.updateAppointment(a.id, { startsAt: pendingTime.startsAt.toISOString(), endsAt: pendingTime.endsAt.toISOString() });
      return "Przeniesiono notatkę.";
    });
    if (ok) setPendingTime(null);
  };

  // The patient the note is about (a remote check-up): it shows on their card; still no visit and no SMS.
  const setNotePatient = (patientId: number | null) =>
    void act(async () => {
      await api.updateAppointment(a.id, { notePatientId: patientId });
      setPickingPatient(false);
      return patientId ? "Notatka jest teraz na karcie pacjenta." : "Notatka nie dotyczy już pacjenta.";
    });

  const remove = () =>
    act(async () => {
      await api.deleteNote(a.id);
      onClose();
      return "Usunięto notatkę.";
    });

  const swapsInPlace = useSwapsInPlace();
  const created = history?.createdAt ? `Dodana ${formatStamp(history.createdAt)}${history.createdBy ? ` · ${history.createdBy}` : ""}` : null;

  return (
    <aside
      data-instant={swapsInPlace || undefined}
      className="panel-right fixed inset-0 z-40 flex flex-col gap-4 overflow-auto bg-surface p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-sm shadow-xl sm:left-auto sm:w-96 sm:border-l sm:border-border xl:static xl:z-auto xl:w-80 xl:shrink-0 xl:shadow-none"
      aria-label="Notatka w grafiku"
    >
      <div className="flex items-start justify-between">
        <div>
          <h2 className="text-base font-medium">
            <span aria-hidden="true">✎ </span>Notatka w grafiku
          </h2>
          <p className="text-muted-foreground">
            {formatMinutes(start.minutes)}–{formatMinutes(end.minutes)} · {doctor} · {siteName(sites, a.siteId)}
          </p>
          <p className="text-xs text-muted-foreground">To nie wizyta: nie wysyła się SMS i nie liczy się w statystykach.</p>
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

      <section className="space-y-1" data-testid="note-panel-patient">
        <p className="text-xs font-medium text-muted-foreground">Dotyczy pacjenta</p>
        {pickingPatient ? (
          <>
            <PatientPicker patient={null} onPick={(p) => p && setNotePatient(p.id)} label="Wybierz pacjenta" />
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPickingPatient(false)}>
              Anuluj
            </Button>
          </>
        ) : a.notePatientId ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {onOpenPatient ? (
              <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => onOpenPatient(a.notePatientId!)}>
                {a.notePatientName ?? "Karta pacjenta"}
              </button>
            ) : (
              <span className="font-medium">{a.notePatientName}</span>
            )}
            {canEdit && (
              <>
                <button type="button" className="text-xs text-primary underline-offset-2 hover:underline" disabled={busy} onClick={() => setPickingPatient(true)}>
                  Zmień
                </button>
                <button type="button" className="text-xs text-destructive underline-offset-2 hover:underline" disabled={busy} onClick={() => setNotePatient(null)}>
                  Odepnij
                </button>
              </>
            )}
          </div>
        ) : canEdit ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setPickingPatient(true)} data-testid="note-pick-patient">
            + Wybierz pacjenta
          </Button>
        ) : (
          <p className="text-muted-foreground">Nie wybrano</p>
        )}
      </section>

      {canEdit ? (
        <>
          <section className="space-y-1">
            <Label htmlFor="n-text">Treść</Label>
            <textarea
              id="n-text"
              rows={4}
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="w-full rounded-md border border-input bg-surface px-3 py-2 text-sm shadow-xs"
            />
            <Button size="sm" variant="outline" disabled={busy || text.trim() === (a.notes ?? "")} onClick={saveText}>
              Zapisz notatkę
            </Button>
          </section>

          {onBookHere && (
            <section>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => onBookHere(a)} data-testid="note-book-here">
                + Umów wizytę w tym czasie
              </Button>
            </section>
          )}

          {onReschedule && (
            <section>
              <Button size="sm" disabled={busy} onClick={() => onReschedule(a)}>
                Zmień termin
              </Button>
              <p className="mt-1 text-xs text-muted-foreground">
                Otwiera tydzień {doctor ? `(${doctor})` : "lekarza"}: wybierz nowy dzień i godzinę.
              </p>
            </section>
          )}

          <section className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="n-time">Godzina</Label>
                <Input id="n-time" value={time} onChange={(e) => setTime(e.target.value)} {...hourKeys(time, setTime)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="n-len">Czas (min)</Label>
                <MinutesInput id="n-len" value={length} onChange={setLength} />
              </div>
            </div>
            <Button size="sm" variant="outline" disabled={busy} onClick={saveTime}>
              Zapisz godzinę
            </Button>
          </section>

          <section className="space-y-2">
            {confirmDelete ? (
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Potwierdź usunięcie">
                <span>Usunąć tę notatkę?</span>
                <Button size="sm" variant="destructive" disabled={busy} onClick={() => void remove()} data-testid="note-delete-confirm">
                  Tak, usuń
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDelete(false)}>
                  Nie
                </Button>
              </div>
            ) : (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmDelete(true)} data-testid="note-delete">
                Usuń notatkę
              </Button>
            )}
          </section>
        </>
      ) : (
        <p className="whitespace-pre-line">{a.notes}</p>
      )}

      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}

      {history && history.events.length > 1 && (
        <details className="border-t border-border pt-3">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Historia notatki</summary>
          <div className="mt-2">
            <AppointmentHistory history={history} />
          </div>
        </details>
      )}

      {pendingTime && (
        <MoveDialog
          appointment={a}
          from={{ startMin: start.minutes, staffName: doctor, siteName: siteName(sites, a.siteId) }}
          to={{ startMin: pendingTime.minutes, staffName: doctor, siteName: siteName(sites, a.siteId) }}
          length={length}
          busy={busy}
          error={error}
          onConfirm={() => void confirmTime()}
          onCancel={() => setPendingTime(null)}
        />
      )}
    </aside>
  );
}
