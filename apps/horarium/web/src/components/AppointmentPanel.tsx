import { CloseIcon } from "@opus-magnum/dentaplus-ui/components/close-icon";
import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input, Label } from "@opus-magnum/dentaplus-ui/components/field";
import { hourKeys, MinutesInput } from "./MinutesInput.tsx";
import { StatusBadge } from "@opus-magnum/dentaplus-ui/components/status";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useSwapsInPlace } from "../lib/presence.ts";
import {
  api,
  isOverlap,
  SMS_REMINDER_LABEL,
  STATUS_LABEL,
  type Appointment,
  type AppointmentStatus,
  type Patient,
  type PatientCardDetails,
  type Service,
  type Site,
  type Staff,
  type VisitHistoryData,
} from "../lib/api.ts";
import { AppointmentHistory, createdLine } from "./AppointmentHistory.tsx";
import { AttentionSymbol } from "./AttentionMark.tsx";
import { MedicalPanel } from "./MedicalPanel.tsx";
import { siteName } from "../lib/sites.ts";
import { BotConfirm } from "./BotConfirm.tsx";
import { CheckoutDialog } from "./CheckoutDialog.tsx";
import { PatientPicker } from "./BookingDialog.tsx";
import { MoveDialog, OVERLAP_MOVE, OVERLAP_REVIVE } from "./MoveDialog.tsx";
import { PatientNote } from "./PatientNote.tsx";
import { PatientHistory } from "./PatientHistory.tsx";
import { VisitHistory } from "./VisitHistory.tsx";
import { formatMinutes, fromClinicTime, parseHhmm, toClinicTime } from "../lib/time.ts";
import { isBlock, isNote, statusActionLabel, statusActions } from "../lib/visits.ts";
import { useResizableWidth } from "../lib/useResizableWidth.ts";
import { BlockPanel } from "./BlockPanel.tsx";
import { NotePanel } from "./NotePanel.tsx";
import { SmsLog } from "./SmsLog.tsx";

interface Props {
  appointment: Appointment;
  staff: Staff[];
  sites: Site[];
  /** Price list, for closing the visit. */
  services: Service[];
  canEdit: boolean;
  canSeeHistory?: boolean;
  /** Writes the visit's description (everyone, as the clinic asked). */
  canDescribe?: boolean;
  /** Closing the visit with services and payment (everyone, any visit). */
  canClose?: boolean;
  onClose: () => void;
  onChanged: (message: string) => void;
  /** "Karta pacjenta": open the patient's full card. */
  onOpenPatient?: (patientId: number) => void;
  /** A visit in "Inne wizyty pacjenta": show it in the calendar. */
  onOpenVisit?: (siteId: string, date: string, appointmentId: number) => void;
  /** "Zmień termin": the doctor's week opens and the next slot tapped there becomes the new term. */
  onReschedule?: (appointment: Appointment) => void;
  /** "Druga wizyta w tym czasie": book a double visit with the same person at the same time (for a note: an
   *  ordinary visit at the note's time, since a note holds no slot). */
  onBookAlongside?: (appointment: Appointment) => void;
  /** A cancelled or no-show visit: book someone else at the same time with the same person. */
  onBookInPlace?: (appointment: Appointment) => void;
}

/** 1 zmiana, 2–4 zmiany, 5 zmian, 22 zmiany. */
const changesWord = (n: number) =>
  n === 1 ? "zmiana" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "zmiany" : "zmian";

/** A visit's panel, or for a note in the calendar ("Notatka w grafiku") the note's own, simpler one. */
export function AppointmentPanel(props: Props) {
  const { appointment, staff, sites, canEdit, onClose, onChanged, onReschedule, onBookAlongside } = props;
  if (isBlock(appointment)) {
    return <BlockPanel block={appointment} staff={staff} sites={sites} canEdit={canEdit} onClose={onClose} onChanged={onChanged} />;
  }
  if (isNote(appointment)) {
    return (
      <NotePanel
        note={appointment}
        staff={staff}
        sites={sites}
        canEdit={canEdit}
        onClose={onClose}
        onChanged={onChanged}
        onReschedule={onReschedule}
        onBookHere={onBookAlongside}
        onOpenPatient={props.onOpenPatient}
      />
    );
  }
  return <VisitPanel {...props} />;
}

function VisitPanel({
  appointment: a,
  staff,
  sites,
  services,
  canEdit,
  canSeeHistory = false,
  canDescribe = false,
  canClose = false,
  onClose,
  onChanged,
  onOpenPatient,
  onOpenVisit,
  onReschedule,
  onBookAlongside,
  onBookInPlace,
}: Props) {
  const start = toClinicTime(a.startsAt);
  const end = toClinicTime(a.endsAt);
  const [patient, setPatient] = useState<(Patient & PatientCardDetails & { appointments: Appointment[] }) | null>(null);
  const panel = useResizableWidth("horarium.visitPanelWidth");
  const [time, setTime] = useState(formatMinutes(start.minutes));
  const [length, setLength] = useState(end.minutes - start.minutes);
  const [notes, setNotes] = useState(a.notes ?? "");
  const [error, setError] = useState<string | null>(null);
  // The last change failed because the doctor has another visit then (offer it as a double visit).
  const [conflict, setConflict] = useState(false);
  // "Przywróć wizytę" on a cancelled or no-show visit was refused because its slot is taken now (often the other
  // half of a double visit): the status it was going back to, for "Przywróć jako podwójną wizytę".
  const [reviveClash, setReviveClash] = useState<{ id: number; status: AppointmentStatus } | null>(null);
  const [busy, setBusy] = useState(false);
  // Set by `run` when the server refused the change as a clash, read right after it (state would lag a render).
  const lastOverlap = useRef(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [checkout, setCheckout] = useState(false);
  const [treatment, setTreatment] = useState(a.treatmentNotes ?? "");
  // "Usuń wizytę" asks once before the visit goes to "Kosz".
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [smsOpen, setSmsOpen] = useState(false);
  const smsBox = useRef<HTMLDetailsElement>(null);
  // "Zamień pacjenta": searching for the other patient, then the one picked, waiting for confirmation.
  const [swapping, setSwapping] = useState(false);
  const [swapTo, setSwapTo] = useState<Patient | null>(null);
  // A new time waits for confirmation, as a drag does.
  const [pendingTime, setPendingTime] = useState<{ startsAt: Date; endsAt: Date; minutes: number } | null>(null);

  useEffect(() => {
    // Over the calendar on phones and tablets, so Escape closes it like a dialog.
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !(e.target instanceof HTMLInputElement) && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (a.patientId) api.patient(a.patientId).then(setPatient).catch(() => setPatient(null));
  }, [a.patientId]);

  // The visit's own story; read again after every change made here.
  const [visitHistory, setVisitHistory] = useState<VisitHistoryData | null>(null);
  useEffect(() => {
    let live = true;
    api
      .appointmentHistory(a.id)
      .then((h) => live && setVisitHistory(h))
      .catch(() => live && setVisitHistory(null));
    return () => {
      live = false;
    };
  }, [a.id, a.startsAt, a.endsAt, a.staffId, a.siteId, a.status, a.notes, a.serviceId, a.patientId, a.noSms]);
  const changeCount = visitHistory?.events.filter((e) => e.kind === "changed" || e.kind === "closed").length ?? 0;

  const run = async (body: Parameters<typeof api.updateAppointment>[1], done: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setConflict(false);
    lastOverlap.current = false;
    try {
      const res = await api.updateAppointment(a.id, body);
      const parts = [done];
      if (res.siteId !== a.siteId) parts.push(`Placówka: ${siteName(sites, res.siteId)}.`);
      if (res.sms) parts.push(res.sms);
      if (res.warnings.length) parts.push(`Uwaga: ${res.warnings.join(" ")}`);
      onChanged(parts.join(" "));
      return true;
    } catch (err) {
      lastOverlap.current = isOverlap(err);
      setConflict(isOverlap(err));
      setError(isOverlap(err) ? OVERLAP_MOVE : (err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  // A status button. Bringing back a cancelled or no-show visit checks its slot again: when another visit took it
  // (the other half of a double visit, or one booked in its place), it can come back beside it as a double visit.
  const setStatus = async (s: AppointmentStatus, allowOverlap = false) => {
    const reviving = (a.status === "cancelled" || a.status === "no_show") && s !== "cancelled" && s !== "no_show";
    setReviveClash(null);
    const done = allowOverlap ? "Wizyta przywrócona jako podwójna (obok innej wizyty w tym czasie)."
      : s === "arrived" ? "Pacjent przyszedł: status Obecny." : `Status: ${STATUS_LABEL[s]}.`;
    const ok = await run({ status: s, ...(allowOverlap ? { allowOverlap: true } : {}) }, done);
    if (!ok && reviving && !allowOverlap && lastOverlap.current) {
      setReviveClash({ id: a.id, status: s });
      setError(OVERLAP_REVIVE);
    }
  };

  // Saved when the field is left, as the note: no separate "Zapisz" buttons to forget.
  const saveTreatment = async () => {
    if (treatment.trim() === (a.treatmentNotes ?? "").trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.saveTreatment(a.id, treatment.trim() || null);
      onChanged("Zapisano opis leczenia.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const deleteVisit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.deleteAppointment(a.id);
      onChanged("Wizyta usunięta. Można ją przywrócić z kosza (Kosz w menu).");
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const saveTime = () => {
    const minutes = parseHhmm(time);
    if (minutes === null || length < 5) return setError("Godzina w formacie GG:MM i czas co najmniej 5 min.");
    const startsAt = fromClinicTime(start.date, minutes);
    setError(null);
    setConflict(false);
    setPendingTime({ startsAt, endsAt: new Date(startsAt.getTime() + length * 60_000), minutes });
  };

  const confirmTime = async (notifyPatient: boolean, allowOverlap = false) => {
    if (!pendingTime) return;
    const ok = await run(
      {
        startsAt: pendingTime.startsAt.toISOString(),
        endsAt: pendingTime.endsAt.toISOString(),
        ...(notifyPatient ? { notifyPatient: true } : {}),
        ...(allowOverlap ? { allowOverlap: true } : {}),
      },
      "Zmieniono godzinę.",
    );
    if (ok) setPendingTime(null);
  };

  const doctor = staff.find((s) => s.id === a.staffId)?.name ?? "";

  const swapPatient = async () => {
    if (!swapTo) return;
    const ok = await run({ patientId: swapTo.id }, `Zamieniono pacjenta: teraz ${swapTo.firstName} ${swapTo.lastName}.`);
    if (ok) {
      setSwapping(false);
      setSwapTo(null);
    }
  };

  const actions = statusActions(a.status, !!a.patientId, start.date <= toClinicTime(new Date()).date);
  // "Zakończ wizytę": a visit that is booked, confirmed or under way. A cancelled or no-show one is brought back
  // ("Przywróć") first, so it is not closed by mistake.
  const canFinish =
    !!a.patientId && canClose && a.status !== "done" && a.status !== "cancelled" && a.status !== "no_show" && a.status !== "tentative" &&
    (!canEdit || actions.includes("done"));
  // A closed visit: its services and payment can be looked at and corrected.
  const canCorrect = !!a.patientId && canClose && a.status === "done";
  const showTreatment = !!a.patientId && (canDescribe || !!a.treatmentNotes);

  // The treatment description and, right under it, "Zakończ wizytę": the doctor writes what was done and closes
  // the visit in one place, away from "Nie przyszedł" and "Odwołana" so a wrong status is not picked by mistake.
  const finishSection = (showTreatment || canFinish || canCorrect || error) && (
    <>
      {(showTreatment || canFinish || canCorrect) && (
        <section
          className={`space-y-2 ${canFinish ? "rounded-lg border border-border p-3" : ""}`}
          data-testid="finish-visit"
        >
          {showTreatment && (
            <div className="space-y-1">
              <Label htmlFor="p-treatment">Opis leczenia</Label>
              {canDescribe ? (
                <>
                  <textarea
                    id="p-treatment"
                    rows={4}
                    value={treatment}
                    onChange={(e) => setTreatment(e.target.value)}
                    onBlur={() => void saveTreatment()}
                    className="w-full rounded-md border border-input bg-surface px-3 py-2 text-sm shadow-xs"
                    placeholder="Co zostało zrobione, zalecenia, plan na następną wizytę"
                    data-testid="treatment-notes"
                  />
                  <p className="text-xs text-muted-foreground">
                    {treatment.trim() === (a.treatmentNotes ?? "").trim() ? (a.treatmentNotes ? "Zapisany." : "Zapisuje się sam po wyjściu z pola.") : "Niezapisane zmiany: zapiszą się po wyjściu z pola."}
                  </p>
                </>
              ) : (
                <p id="p-treatment" className="whitespace-pre-line">
                  {a.treatmentNotes}
                </p>
              )}
            </div>
          )}
          {canFinish && (
            // The panel's one main action: the same colour as every other main action, and the only one this big.
            <Button
              className="h-11 w-full text-base font-semibold pointer-coarse:h-12"
              disabled={busy}
              onClick={() => setCheckout(true)}
              data-testid="finish-visit-button"
            >
              Zakończ wizytę
            </Button>
          )}
          {canCorrect && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setCheckout(true)}>
              Usługi i płatność
            </Button>
          )}
        </section>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </>
  );

  const swapsInPlace = useSwapsInPlace();

  return (
    // Wide screens: a panel beside the calendar. Phones and tablets: slides over it, full width on a phone.
    // From a tablet up its left edge can be dragged to widen it for reading the history (remembered per computer).
    <aside
      data-instant={swapsInPlace || undefined}
      className="panel-right fixed inset-0 z-40 flex bg-surface text-sm shadow-xl sm:left-auto sm:w-[var(--panel-w,24rem)] sm:border-l sm:border-border xl:relative xl:z-auto xl:w-[var(--panel-w,20rem)] xl:shrink-0 xl:shadow-none"
      style={panel.width ? ({ "--panel-w": `${panel.width}px` } as CSSProperties) : undefined}
      aria-label="Szczegóły wizyty"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Zmień szerokość panelu"
        title="Przeciągnij, aby zmienić szerokość · dwuklik: domyślna"
        onPointerDown={panel.onPointerDown}
        onDoubleClick={panel.reset}
        className="absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize touch-none sm:block hover:bg-primary/30 active:bg-primary/40"
        data-testid="panel-resize"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-5 overflow-auto p-5 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-lg leading-tight font-semibold">
              {a.patientName ?? a.title ?? "Blokada"}
              <AttentionSymbol codes={a.patientAttention} note={a.patientAttentionNote} className="ml-1" />
            </h2>
            <p className="mt-1 text-muted-foreground">
              <span className="font-semibold text-foreground tabular-nums">
                {formatMinutes(start.minutes)}–{formatMinutes(end.minutes)}
              </span>{" "}
              · {doctor} · {siteName(sites, a.siteId)}
            </p>
            <p className="text-muted-foreground">
              {/* Without a card the title is already the heading (a block, or the caller from the bot): not twice. */}
              {a.serviceName || a.patientName ? <>{a.serviceName ?? a.title ?? "Usługa spoza cennika"} · </> : null}
              <StatusBadge status={a.status} className="align-middle" />
              {a.source === "bot" ? " · umówione przez bota" : ""}
              {a.smsReminder ? ` · ${SMS_REMINDER_LABEL[a.smsReminder]}` : ""}
            </p>
            {a.firstVisit && (
              <p className="mt-1">
                <span className="inline-block rounded-[0.25rem] bg-warning px-1.5 text-[11px] font-semibold leading-4 text-white first-letter:uppercase">nowy</span>{" "}
                <span className="font-medium">Pacjent pierwszorazowy</span>
                <span className="text-muted-foreground"> · pierwsza wizyta w klinice</span>
              </p>
            )}
            {a.overlapAllowed && <p className="text-muted-foreground">Podwójna wizyta: obok innej wizyty w tym samym czasie.</p>}
            {visitHistory && createdLine(visitHistory) && (
              <p className="text-xs text-muted-foreground">{createdLine(visitHistory)}</p>
            )}
          </div>
          <button
            onClick={onClose}
            aria-label="Zamknij"
            className="-mt-1 -mr-2 flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <CloseIcon />
          </button>
        </div>

        {patient && (
          <section className="space-y-1">
            <p>
              Tel.: {patient.phone ? <a href={`tel:${patient.phone}`}>{patient.phone}</a> : "brak"}
              {!patient.smsConsent && <span className="ml-2 text-xs text-muted-foreground">(bez zgody SMS)</span>}
              {patient.phone && (
                <Button
                  size="sm"
                  variant="link"
                  className="ml-2 h-auto px-0"
                  onClick={() => {
                    setSmsOpen(true);
                    // The box sits further down the panel: bring it into view.
                    requestAnimationFrame(() => smsBox.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
                  }}
                  data-testid="open-sms"
                >
                  Wyślij SMS
                </Button>
              )}
            </p>
            <PatientNote note={patient.description} noReminders={patient.noReminders} />
            {canEdit && !patient.noReminders && a.status !== "done" && (
              <label className="flex items-start gap-2 py-1">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={!!a.noSms}
                  disabled={busy}
                  onChange={(e) =>
                    void run(
                      { noSms: e.target.checked },
                      e.target.checked ? "SMS dla tej wizyty wyłączony." : "SMS dla tej wizyty włączony z powrotem.",
                    )
                  }
                  data-testid="visit-no-sms"
                />
                <span>
                  Nie wysyłaj SMS o tej wizycie
                  <span className="block text-xs text-muted-foreground">
                    {a.smsReminder
                      ? "Przypomnienie już wyszło. Wizyta nie zostanie odwołana z powodu braku odpowiedzi."
                      : "Np. pacjent potwierdził telefonicznie: przypomnienie SMS nie zostanie wysłane."}
                  </span>
                </span>
              </label>
            )}
            {!canEdit && a.noSms && <p className="text-muted-foreground">Bez SMS dla tej wizyty.</p>}
            {patient.notes && <p className="whitespace-pre-line text-muted-foreground">{patient.notes}</p>}
            {onOpenPatient && (
              <Button size="sm" variant="link" className="px-0" onClick={() => onOpenPatient(patient.id)}>
                Karta pacjenta i historia wizyt →
              </Button>
            )}
          </section>
        )}

        {patient?.medical && (
          <MedicalPanel
            patientId={patient.id}
            medical={patient.medical}
            flags={patient.medicalFlags}
            canEdit
            compact
            onSaved={(medical) => setPatient({ ...patient, medical })}
          />
        )}

        {canEdit && a.status === "tentative" && <BotConfirm key={a.id} appointment={a} busy={busy} run={run} />}

        {canEdit && (
          <>
            <section className="flex flex-wrap gap-1.5">
              {actions
                // A patient's visit is finished with "Zakończ wizytę" under the treatment description, apart from these.
                .filter((s) => !(s === "done" && a.patientId))
                .map((s) => (
                <Button
                  key={s}
                  size="sm"
                  // Outlined verbs; only "Pacjent przyszedł" is filled, and red is kept for deleting.
                  variant={s === "arrived" ? "primary" : "outline"}
                  disabled={busy}
                  onClick={() => setStatus(s)}
                  data-status-action={s}
                >
                  {statusActionLabel(s, a.status)}
                </Button>
              ))}
              {reviveClash?.id === a.id && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setStatus(reviveClash.status, true)} data-testid="revive-double">
                  Przywróć jako podwójną wizytę
                </Button>
              )}
              {a.status === "arrived" && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => run({ status: "confirmed" }, "Cofnięto status Obecny.")}>
                  Cofnij „Obecny”
                </Button>
              )}
            </section>
          </>
        )}

        {finishSection}

        {canEdit && (
          <>

            {onBookInPlace && (a.status === "cancelled" || a.status === "no_show") && (
              <section>
                <Button size="sm" disabled={busy} onClick={() => onBookInPlace(a)} data-testid="book-in-place">
                  + Umów nową wizytę w tym terminie
                </Button>
                <p className="mt-1 text-xs text-muted-foreground">
                  Ten termin jest wolny: wizyta {a.status === "cancelled" ? "odwołana" : "nieodbyta"} go nie blokuje.
                </p>
              </section>
            )}

            {onReschedule && a.status !== "done" && a.status !== "cancelled" && (
              <section>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => onReschedule(a)}>
                  Zmień termin
                </Button>
                <p className="mt-1 text-xs text-muted-foreground">
                  Otwiera tydzień {doctor ? `(${doctor})` : "lekarza"}: wybierz nowy dzień i godzinę.
                </p>
              </section>
            )}

            <section className="space-y-1">
              <Label htmlFor="p-notes">Notatka</Label>
              <Input
                id="p-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                onBlur={() => {
                  if (notes.trim() !== (a.notes ?? "").trim()) void run({ notes: notes.trim() || null }, "Zapisano notatkę.");
                }}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                placeholder="Zapisuje się sama po wyjściu z pola"
              />
            </section>

            {/* Rarely used: kept out of the way so the panel fits on one screen. */}
            <details className="border-t border-border pt-3" data-testid="visit-more">
              <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Więcej: godzina, zamiana pacjenta, druga wizyta, usunięcie</summary>
              <div className="mt-3 space-y-4">
                <section className="space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label htmlFor="p-time">Godzina</Label>
                      <Input id="p-time" value={time} onChange={(e) => setTime(e.target.value)} {...hourKeys(time, setTime)} />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="p-len">Czas (min)</Label>
                      <MinutesInput id="p-len" value={length} onChange={setLength} />
                    </div>
                  </div>
                  <Button size="sm" variant="outline" disabled={busy} onClick={saveTime}>
                    Zmień godzinę…
                  </Button>
                </section>

                {a.patientId && a.status !== "done" && a.status !== "tentative" && (
                  <section data-testid="swap-patient">
                    {!swapping ? (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => setSwapping(true)}>
                        Zamień pacjenta…
                      </Button>
                    ) : (
                      <div className="space-y-2 rounded-md border border-border p-2">
                        <PatientPicker
                          label="Zamień na pacjenta"
                          patient={swapTo}
                          onPick={(p) => setSwapTo(p && p.id === a.patientId ? null : p)}
                        />
                        {swapTo && (
                          <p>
                            Ten sam termin, lekarz i usługa, ale dla: <strong>{swapTo.firstName} {swapTo.lastName}</strong> zamiast{" "}
                            {a.patientName}.
                          </p>
                        )}
                        <div className="flex gap-2">
                          <Button size="sm" disabled={busy || !swapTo} onClick={swapPatient}>
                            Zamień
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => {
                              setSwapping(false);
                              setSwapTo(null);
                            }}
                          >
                            Anuluj
                          </Button>
                        </div>
                      </div>
                    )}
                  </section>
                )}

                {onBookAlongside && a.status !== "cancelled" && a.status !== "no_show" && (
                  <section>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => onBookAlongside(a)} data-testid="book-alongside">
                      + Druga wizyta w tym czasie
                    </Button>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Podwójna wizyta u {doctor || "tego lekarza"}, obok tej (np. drugi fotel, asystentka).
                    </p>
                  </section>
                )}

                <section className="border-t border-border pt-3" data-testid="delete-visit">
                  {confirmDelete ? (
                    <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-2">
                      <p>Usunąć tę wizytę? Zniknie z terminarza, ale zostanie w koszu i można ją stamtąd przywrócić.</p>
                      <div className="flex gap-2">
                        <Button size="sm" variant="destructive" disabled={busy} onClick={deleteVisit}>
                          Usuń wizytę
                        </Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmDelete(false)}>
                          Nie usuwaj
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmDelete(true)} className="text-destructive">
                      Usuń wizytę…
                    </Button>
                  )}
                </section>
              </div>
            </details>
          </>
        )}

        {patient && (
          <details ref={smsBox} open={smsOpen} className="border-t border-border pt-3" onToggle={(e) => setSmsOpen(e.currentTarget.open)}>
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground">SMS do pacjenta</summary>
            <div className="mt-2">{smsOpen && <SmsLog patientId={patient.id} canSend sites={sites} siteId={a.siteId} />}</div>
          </details>
        )}

        {patient && (
          <section>
            <h3 className="mb-1 text-xs font-medium text-muted-foreground">Poprzednie wizyty pacjenta</h3>
            <VisitHistory
              visits={patient.appointments.filter((x) => x.id !== a.id && x.startsAt < a.startsAt)}
              staff={staff}
              sites={sites}
              compact
              onOpenVisit={onOpenVisit}
            />
            {onOpenPatient && (
              <Button size="sm" variant="link" className="px-0" onClick={() => onOpenPatient(patient.id)}>
                Wszystkie wizyty w karcie pacjenta →
              </Button>
            )}
          </section>
        )}

        {visitHistory && (
          <details className="border-t border-border pt-3" open={changeCount > 0 && changeCount <= 3}>
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
              Historia wizyty
              {changeCount ? ` · ${changeCount} ${changesWord(changeCount)}` : " · bez zmian"}
            </summary>
            <div className="mt-2">
              <AppointmentHistory history={visitHistory} />
            </div>
          </details>
        )}

        {canSeeHistory && a.patientId && (
          <details className="border-t border-border pt-3" onToggle={(e) => setHistoryOpen(e.currentTarget.open)}>
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Historia zmian pacjenta</summary>
            <div className="mt-2">{historyOpen && <PatientHistory patientId={a.patientId} />}</div>
          </details>
        )}
        {checkout && (
          <CheckoutDialog
            appointment={a}
            services={services}
            onCancel={() => setCheckout(false)}
            treatment={canDescribe && a.patientId ? { text: treatment, onSaved: setTreatment } : undefined}
            onDone={(message) => {
              setCheckout(false);
              onChanged(message);
            }}
          />
        )}
        {pendingTime && (
          <MoveDialog
            appointment={a}
            from={{ startMin: start.minutes, staffName: doctor, siteName: siteName(sites, a.siteId) }}
            to={{ startMin: pendingTime.minutes, staffName: doctor, siteName: siteName(sites, a.siteId) }}
            length={length}
            busy={busy}
            error={error}
            conflict={conflict}
            onConfirm={confirmTime}
            onCancel={() => setPendingTime(null)}
          />
        )}
      </div>
    </aside>
  );
}
