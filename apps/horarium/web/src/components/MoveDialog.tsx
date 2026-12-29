import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { appointmentLabel, isBlock, isNote } from "../lib/visits.ts";
import { Modal } from "@opus-magnum/dentaplus-ui/components/modal";
import { useState } from "react";
import type { Appointment } from "../lib/api.ts";
import { formatMinutes, toClinicTime } from "../lib/time.ts";
import { dayLabel } from "../lib/week.ts";

/** Shown when the new place is taken, above "Przenieś jako podwójną wizytę". */
export const OVERLAP_MOVE = "Ten lekarz ma już wizytę w tym czasie. Możesz ją tam przenieść jako podwójną wizytę (obok tamtej).";
/** Shown when a longer visit would run into the next one, above "Zmień jako podwójną wizytę". */
/** Shown when a cancelled or no-show visit cannot come back to its taken slot, above "Przywróć jako podwójną wizytę". */
export const OVERLAP_REVIVE = "W tym czasie jest już inna wizyta u tego lekarza. Możesz przywrócić tę wizytę jako podwójną (obok tamtej).";
export const OVERLAP_LENGTH = "Ten lekarz ma już wizytę w tym czasie. Możesz ją mimo to wydłużyć jako podwójną wizytę (obok tamtej).";

export interface MovePlace {
  /** The day, when the move can go to another one (the week view); the visit's own day otherwise. */
  date?: string;
  startMin: number;
  staffName: string;
  siteName: string;
}

interface Props {
  appointment: Appointment;
  from: MovePlace;
  to: MovePlace;
  /** New length in minutes, when the change sets one; otherwise the visit keeps its length. */
  length?: number;
  busy: boolean;
  error: string | null;
  /** The new place is taken by another visit of the same person: offer to move it there as a double visit. */
  conflict?: boolean;
  onConfirm: (notifyPatient: boolean, allowOverlap?: boolean) => void;
  onCancel: () => void;
}

/** Asked after a visit is dropped somewhere new, so a slip of the mouse does not move a patient. */
export function MoveDialog({ appointment: a, from, to, length: newLength, busy, error, conflict = false, onConfirm, onCancel }: Props) {
  // Off by default: reception ticks it when the patient should hear about the change.
  const [notify, setNotify] = useState(false);
  const length = (new Date(a.endsAt).getTime() - new Date(a.startsAt).getTime()) / 60_000;
  const day = toClinicTime(a.startsAt).date;
  // Another day: both lines name their day, so "Było" and "Będzie" read on their own.
  const otherDay = (from.date ?? day) !== (to.date ?? day);
  // Only the end moves (the bottom edge dragged in the calendar, or "Czas (min)" in the panel): the patient
  // keeps the hour they were given, so there is nothing to text them.
  const lengthOnly =
    !otherDay &&
    newLength !== undefined &&
    newLength !== length &&
    from.startMin === to.startMin &&
    from.staffName === to.staffName &&
    from.siteName === to.siteName;
  const place = (p: MovePlace, minutes = length) =>
    `${otherDay ? `${dayLabel(p.date ?? day)} · ` : ""}${formatMinutes(p.startMin)}–${formatMinutes(p.startMin + minutes)} · ${p.staffName} · ${p.siteName}`;

  return (
    <Modal
      title={
        lengthOnly
          ? isNote(a)
            ? "Zmienić długość notatki?"
            : isBlock(a)
              ? "Zmienić długość blokady?"
              : "Zmienić długość wizyty?"
          : isNote(a)
            ? "Przenieść notatkę?"
            : isBlock(a)
              ? "Przenieść blokadę?"
            : otherDay
              ? "Zmienić termin wizyty?"
              : "Przenieść wizytę?"
      }
      onClose={onCancel}
    >
      <div className="space-y-4 text-sm">
        <p className="font-medium">
          {appointmentLabel(a)}
          {!otherDay && <span className="font-normal text-muted-foreground"> · {dayLabel(day)}</span>}
        </p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <dt className="text-muted-foreground">Było</dt>
          <dd>{place(from)}</dd>
          <dt className="text-muted-foreground">Będzie</dt>
          <dd className="font-medium">
            {place(to, newLength ?? length)}
            {lengthOnly && <span className="font-normal text-muted-foreground"> · {newLength} min</span>}
          </dd>
        </dl>
        {a.patientId && !lengthOnly && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
            Powiadom pacjenta SMS-em o nowym terminie
          </label>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {conflict ? (
            <Button disabled={busy} onClick={() => onConfirm(notify, true)} autoFocus>
              {otherDay || lengthOnly ? "Zmień jako podwójną wizytę" : "Przenieś jako podwójną wizytę"}
            </Button>
          ) : (
            <Button disabled={busy} onClick={() => onConfirm(notify)} autoFocus>
              {otherDay ? "Zmień termin" : lengthOnly ? "Zmień" : "Przenieś"}
            </Button>
          )}
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            Anuluj
          </Button>
        </div>
      </div>
    </Modal>
  );
}
