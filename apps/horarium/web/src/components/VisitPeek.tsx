import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type PointerEvent, type Ref } from "react";
import { createPortal } from "react-dom";
import { PAYMENT_METHOD_LABEL, SMS_REMINDER_LABEL, STATUS_LABEL, type Appointment, type Payment, type PaymentMethod } from "../lib/api.ts";
import { formatMoney } from "../lib/money.ts";
import { formatMinutes, isLiveStatus, toClinicTime } from "../lib/time.ts";
import { appointmentLabel, blockRange, isBlock, isNote } from "../lib/visits.ts";

/** How long the mouse rests on a visit before its description shows: quick, but not on every pass. */
const PEEK_DELAY_MS = 250;
const CARD_WIDTH = 288;
const GAP = 8;

type Peek = { a: Appointment; rect: DOMRect };
type PeekHandle = { show: (peek: Peek | null) => void };

/**
 * "Dymek" over a calendar visit, as doctors asked: resting the mouse on a visit shows its whole
 * description (short visits have no room for it on the tile); moving off hides it. Mouse only: a tap
 * on a touch screen opens the visit as before. Hidden while dragging, scrolling or after a click.
 *
 * Give `card` to VisitPeekCard as its ref. The card holds what it shows, so the calendar under it is not drawn again.
 */
export function useVisitPeek() {
  const card = useRef<PeekHandle>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    card.current?.show(null);
  }, []);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const bind = (a: Appointment) => ({
    onPointerEnter: (e: PointerEvent<HTMLElement>) => {
      if (e.pointerType !== "mouse" || e.buttons) return;
      const el = e.currentTarget;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => card.current?.show({ a, rect: el.getBoundingClientRect() }), PEEK_DELAY_MS);
    },
    onPointerLeave: hide,
    onPointerDown: hide,
  });

  return { card, bind, hide };
}

interface CardProps {
  ref: Ref<PeekHandle>;
  /** Shown when the calendar holds more than one person (the day view). */
  staffName?: (staffId: number) => string;
  /** Shown when the calendar holds more than one clinic. */
  siteName?: (siteId: string) => string;
}

export function VisitPeekCard({ ref, staffName, siteName }: CardProps) {
  const [peek, setPeek] = useState<Peek | null>(null);
  useImperativeHandle(ref, () => ({ show: setPeek }), []);
  const card = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    if (!peek) return;
    // The card is placed against the tile once; a scroll would leave it behind, so it goes.
    const hide = () => setPeek(null);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, [peek]);

  // Right of the tile when there is room, otherwise left of it; never past the window's edges.
  useLayoutEffect(() => {
    if (!peek || !card.current) return setPos(null);
    const { rect } = peek;
    const h = card.current.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = rect.right + GAP;
    if (left + CARD_WIDTH > vw - GAP) left = rect.left - GAP - CARD_WIDTH;
    left = Math.max(GAP, Math.min(left, vw - CARD_WIDTH - GAP));
    const top = Math.max(GAP, Math.min(rect.top, vh - h - GAP));
    setPos({ left, top });
  }, [peek]);

  if (!peek) return null;
  const { a } = peek;
  const start = toClinicTime(a.startsAt);
  const end = toClinicTime(a.endsAt);
  const block = isBlock(a);
  // A block over several days says both days in full: "do 2.01" matters more than the hour.
  const time =
    block && end.date !== start.date
      ? blockRange(a)
      : `${formatMinutes(start.minutes)}–${end.date === start.date ? formatMinutes(end.minutes) : "…"}`;
  const note = isNote(a) || block;
  const service = note ? null : (a.serviceName ?? (a.patientName ? a.title : null));
  const who = [staffName?.(a.staffId), siteName?.(a.siteId)].filter(Boolean).join(" · ");

  return createPortal(
    <div
      ref={card}
      role="tooltip"
      className="pointer-events-none fixed z-50 rounded-lg border border-border bg-surface p-3.5 text-xs leading-snug text-foreground shadow-lg"
      style={{ width: CARD_WIDTH, left: pos?.left ?? -9999, top: pos?.top ?? 0, visibility: pos ? "visible" : "hidden" }}
      data-testid="visit-peek"
    >
      <p className="text-muted-foreground">
        <span className="font-medium text-foreground">{time}</span> · {block ? "Blokada terminarza" : note ? "Notatka w grafiku" : STATUS_LABEL[a.status]}
        {!note && !isLiveStatus(a.status) && " (termin wolny)"}
      </p>
      {!note && <p className="mt-1 text-sm font-semibold">{appointmentLabel(a)}</p>}
      {!note && a.patientPhone && (
        <p className="text-sm tabular-nums" data-testid="peek-phone">
          <span className="text-muted-foreground">tel. </span>
          {a.patientPhone}
        </p>
      )}
      {service && <p>{service}</p>}
      {who && <p className="text-muted-foreground">{who}</p>}
      {block ? (
        a.notes?.trim() && <p className="mt-1 whitespace-pre-line break-words">{a.notes.trim()}</p>
      ) : note ? (
        <>
          {a.notePatientName && <p className="mt-1 text-sm font-semibold">{a.notePatientName}</p>}
          <p className="mt-1 whitespace-pre-line break-words">{appointmentLabel(a)}</p>
        </>
      ) : (
        <>
          {a.notes?.trim() && <Field label="Notatka">{a.notes}</Field>}
          {a.treatmentNotes?.trim() && <Field label="Opis leczenia">{a.treatmentNotes}</Field>}
          {a.patientNote?.trim() && (
            <Field label="O pacjencie" className="text-warning">
              {a.patientNote}
            </Field>
          )}
        </>
      )}
      {!note && a.payments && a.payments.length > 0 && (
        <p className="mt-1.5 border-t border-border pt-1.5" data-testid="peek-payment">
          <span className="font-medium text-muted-foreground">Zapłacono: </span>
          <span className="font-semibold tabular-nums">{formatMoney(a.payments.reduce((sum, p) => sum + p.amount, 0))}</span>
          {" · "}
          {paidHow(a.payments)}
        </p>
      )}
      {!note && (a.firstVisit || a.smsReminder || a.patientNoReminders || a.noSms || a.source === "bot") && (
        <ul className="mt-2 space-y-0.5 border-t border-border pt-1.5 text-muted-foreground">
          {a.firstVisit && a.status !== "cancelled" && a.status !== "no_show" && <li>Pacjent pierwszorazowy</li>}
          {a.smsReminder && <li>{SMS_REMINDER_LABEL[a.smsReminder]}</li>}
          {a.patientNoReminders && <li>Bez przypomnień SMS</li>}
          {a.noSms && !a.patientNoReminders && <li>Bez SMS dla tej wizyty</li>}
          {a.source === "bot" && <li>Umówiona przez bota</li>}
        </ul>
      )}
    </div>,
    document.body,
  );
}

/** "gotówka", or for a split payment "gotówka 100,00 zł + karta 150,00 zł". */
function paidHow(payments: Payment[]): string {
  const label = (p: Payment) => (PAYMENT_METHOD_LABEL[p.method as PaymentMethod] ?? p.methodLabel ?? p.method).toLowerCase();
  if (payments.length === 1) return label(payments[0]!);
  return payments.map((p) => `${label(p)} ${formatMoney(p.amount)}`).join(" + ");
}

function Field({ label, className = "", children }: { label: string; className?: string; children: string }) {
  return (
    <p className={`mt-1.5 whitespace-pre-line break-words ${className}`}>
      <span className="font-medium text-muted-foreground">{label}: </span>
      {children}
    </p>
  );
}
