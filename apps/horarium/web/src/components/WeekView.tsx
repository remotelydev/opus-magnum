import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { statusClasses } from "@opus-magnum/dentaplus-ui/components/status";
import { calendar } from "@opus-magnum/dentaplus-ui/tokens";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from "react";
import { useOnChange } from "../lib/useOnChange.ts";
import { useRestoredScroll } from "../lib/view-memory.ts";
import { api, isOverlap, type Appointment, type ScheduleBlock, type Service, type Site, type Staff } from "../lib/api.ts";
import { clickedSite, siteColor, siteName } from "../lib/sites.ts";
import { staffColor } from "../lib/columns.ts";
import {
  DAY_END_MIN,
  DAY_START_MIN,
  SLOT_MIN,
  formatMinutes,
  fromClinicTime,
  DOUBLE_GUTTER_PX,
  isLiveStatus,
  layoutVisits,
  liveVisitAt,
  lockedAt,
  minutesOnDay,
  slotAt,
  toClinicTime,
  todayInClinic,
} from "../lib/time.ts";
import { dayLabel, dayPlan, siteAt, weekDays } from "../lib/week.ts";
import { useVisitResize } from "../lib/useVisitResize.ts";
import { AppointmentPanel } from "./AppointmentPanel.tsx";
import { NowLabel, NowLine } from "./NowLine.tsx";
import { GridLines } from "./GridLines.tsx";
import { VisitTileText } from "./VisitTileText.tsx";
import { useVisitPeek, VisitPeekCard } from "./VisitPeek.tsx";
import { BookingDialog } from "./BookingDialog.tsx";
import { MoveDialog, OVERLAP_LENGTH, OVERLAP_MOVE } from "./MoveDialog.tsx";
import { appointmentLabel, isBlock, isNote, tileClasses } from "../lib/visits.ts";

const PX_PER_MIN = calendar.pxPerMinute;
/** Six days fit an iPad held upright (6rem a day); phones scroll sideways, about three days a screen. */
const COLUMN = "min-w-0 flex-1 basis-0";
const ROW = "flex min-w-[calc(3rem+var(--cols)*6rem)] sm:min-w-[calc(3.5rem+var(--cols)*6rem)]";
const HOURS = Array.from({ length: (DAY_END_MIN - DAY_START_MIN) / 60 }, (_, i) => DAY_START_MIN + i * 60);

interface Props {
  /** Whose week this is; one person, as in Versum's week view. */
  person: Staff;
  monday: string;
  /** The site on screen (or "all"): where a visit booked here goes; with "all" the booking form suggests one. */
  site: string;
  sites: Site[];
  /** Everyone, for names in the dialogs and the booking form's doctor list. */
  staff: Staff[];
  services: Service[];
  appointments: Appointment[];
  schedules: ScheduleBlock[];
  error: string | null;
  reload: () => void;
  /** False while a kept day waits for the server's answer: a visit's panel, drag and resize wait too (they start from
   *  the visit's data, which may be out of date). */
  confirmed: boolean;
  canEdit: boolean;
  canSeeHistory?: boolean;
  canDescribe?: boolean;
  closesVisitsOf?: "all" | number | null;
  showCancelled?: boolean;
  /** A visit whose new term is being chosen: the next free slot tapped proposes it. */
  moving: Appointment | null;
  onCancelMove: () => void;
  /** The visit being moved got its new term. */
  onMoved: () => void;
  onReschedule: (appointment: Appointment) => void;
  /** A day's header: open that day in the day view. */
  onOpenDay: (date: string) => void;
  /** "Karta pacjenta" in a visit's panel; the visit goes along so "Powróć" opens it again. */
  onOpenPatient?: (patientId: number, visitId?: number | null) => void;
  onOpenVisit?: (siteId: string, date: string, appointmentId: number) => void;
  /** Back from the patient card: the visit whose panel was open. */
  initialSelected?: number | null;
  /** The open visit changed: the calendar's address follows, so refresh and "back" bring it again. */
  onSelectedChange?: (id: number | null) => void;
}

/** `endMin`: only the end changes (the bottom edge dragged); the visit keeps its day, start and clinic. */
type Move = { appt: Appointment; date: string; startMin: number; siteId: string; endMin?: number };
/** `double`: the mouse is beside a visit, so a click books a second visit at that time. */
type Hover = { date: string; startMin: number; double: boolean };

const lengthOf = (a: Appointment) => (new Date(a.endsAt).getTime() - new Date(a.startsAt).getTime()) / 60_000;

export function WeekView({
  person,
  monday,
  site,
  sites,
  staff,
  services,
  appointments,
  schedules,
  error,
  reload,
  confirmed,
  canEdit,
  canSeeHistory = false,
  canDescribe = false,
  closesVisitsOf = null,
  showCancelled = true,
  moving,
  onCancelMove,
  onMoved,
  onReschedule,
  onOpenDay,
  onOpenPatient,
  onOpenVisit,
  initialSelected = null,
  onSelectedChange,
}: Props) {
  const [selected, setSelected] = useState<number | null>(initialSelected);
  useOnChange(selected, onSelectedChange);
  const [notice, setNotice] = useState<string | null>(null);
  const [booking, setBooking] = useState<{ date: string; startMin: number; siteId: string | null; double?: boolean } | null>(null);
  const [move, setMove] = useState<Move | null>(null);
  const [moveBusy, setMoveBusy] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [moveConflict, setMoveConflict] = useState(false);
  const [hover, setHover] = useState<Hover | null>(null);
  const dragOffsetMin = useRef(0);
  // The bottom edge of a visit dragged: the same question as after a move, with the new end.
  const resize = useVisitResize(PX_PER_MIN, (appt, endMin) => {
    const start = toClinicTime(appt.startsAt);
    setMoveError(null);
    setMoveConflict(false);
    setMove({ appt, date: start.date, startMin: start.minutes, siteId: appt.siteId, endMin });
  });
  const { card: peekCard, bind: peekAt, hide: hidePeek } = useVisitPeek();
  const scroller = useRef<HTMLDivElement>(null);
  // Back from the patient card ("Powróć"): the calendar scrolled where it was.
  const restored = useRestoredScroll(scroller, "calendar-week");
  const today = todayInClinic();

  const days = useMemo(() => weekDays(monday, schedules, appointments), [monday, schedules, appointments]);
  const plans = useMemo(() => new Map(days.map((d) => [d, dayPlan(d, schedules)])), [days, schedules]);

  // Escape leaves the choice of a new term, unless a dialog is open (it closes first).
  useEffect(() => {
    if (!moving || move) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancelMove();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [moving, move, onCancelMove]);

  // Choosing a new term: bring the visit being moved into view.
  const scrolled = useRef(false);
  useEffect(() => {
    if (scrolled.current || !scroller.current || restored) return;
    const target = moving ? scroller.current.querySelector(`[data-appt="${moving.id}"]`) : null;
    if (target) {
      scrolled.current = true;
      target.scrollIntoView({ block: "center", inline: "center" });
    }
  });

  const visitsOn = (date: string) =>
    appointments.filter(
      (a) =>
        (toClinicTime(a.startsAt).date === date || (isBlock(a) && minutesOnDay(a.startsAt, a.endsAt, date) !== null)) &&
        (showCancelled || (a.status !== "cancelled" && a.status !== "no_show")),
    );
  const blocksOn = (date: string) =>
    schedules.filter((b) => toClinicTime(b.startsAt).date <= date && toClinicTime(b.endsAt).date >= date);

  const weekHasHours = schedules.some((b) => b.kind === "work");

  const minutesFromEvent = (e: { clientY: number; currentTarget: HTMLElement }) =>
    slotAt(e.clientY - e.currentTarget.getBoundingClientRect().top, PX_PER_MIN);

  const propose = (appt: Appointment, date: string, startMin: number) => {
    const siteId = siteAt(date, startMin, schedules, appt.siteId);
    const same =
      date === toClinicTime(appt.startsAt).date &&
      startMin === toClinicTime(appt.startsAt).minutes &&
      appt.staffId === person.id &&
      siteId === appt.siteId;
    if (same) return;
    setMoveError(null);
    setMoveConflict(false);
    setMove({ appt, date, startMin, siteId });
  };

  const onDrop = (e: DragEvent<HTMLDivElement>, date: string) => {
    e.preventDefault();
    const id = Number(e.dataTransfer.getData("text/appointment"));
    const appt = appointments.find((a) => a.id === id);
    if (!appt) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const raw = DAY_START_MIN + (e.clientY - rect.top) / PX_PER_MIN - dragOffsetMin.current;
    propose(appt, date, Math.max(DAY_START_MIN, Math.round(raw / SLOT_MIN) * SLOT_MIN));
  };

  const confirmMove = async (notifyPatient: boolean, allowOverlap = false) => {
    if (!move) return;
    setMoveBusy(true);
    setMoveError(null);
    setMoveConflict(false);
    if (move.endMin !== undefined) return confirmLength(move.endMin, allowOverlap);
    try {
      const res = await api.updateAppointment(move.appt.id, {
        startsAt: fromClinicTime(move.date, move.startMin).toISOString(),
        ...(move.appt.staffId !== person.id ? { staffId: person.id } : {}),
        ...(move.siteId !== move.appt.siteId ? { siteId: move.siteId } : {}),
        ...(notifyPatient ? { notifyPatient: true } : {}),
        ...(allowOverlap ? { allowOverlap: true } : {}),
      });
      const parts = [`Nowy termin: ${dayLabel(move.date)}, ${formatMinutes(move.startMin)}, ${siteName(sites, res.siteId)}.`];
      if (res.sms) parts.push(res.sms);
      if (res.warnings.length) parts.push(`Uwaga: ${res.warnings.join(" ")}`);
      // The moved visit stays open beside the week, with the change in its history.
      setNotice(parts.join(" "));
      setMove(null);
      setSelected(move.appt.id);
      if (moving?.id === move.appt.id) onMoved();
      reload();
    } catch (err) {
      setMoveConflict(isOverlap(err));
      setMoveError(isOverlap(err) ? OVERLAP_MOVE : (err as Error).message);
    } finally {
      setMoveBusy(false);
    }
  };

  // Only the end is sent: the visit keeps its day, start and clinic. A taken time is checked as for a move.
  const confirmLength = async (endMin: number, allowOverlap: boolean) => {
    if (!move) return;
    try {
      const res = await api.updateAppointment(move.appt.id, {
        endsAt: fromClinicTime(move.date, endMin).toISOString(),
        ...(allowOverlap ? { allowOverlap: true } : {}),
      });
      const parts = [`Zmieniono długość: ${dayLabel(move.date)}, ${formatMinutes(move.startMin)}–${formatMinutes(endMin)}.`];
      if (res.warnings.length) parts.push(`Uwaga: ${res.warnings.join(" ")}`);
      setNotice(parts.join(" "));
      setMove(null);
      reload();
    } catch (err) {
      setMoveConflict(isOverlap(err));
      setMoveError(isOverlap(err) ? OVERLAP_LENGTH : (err as Error).message);
    } finally {
      setMoveBusy(false);
    }
  };

  const staffName = (id: number) => staff.find((s) => s.id === id)?.name ?? (id === person.id ? person.name : "?");
  const selectedAppt = (confirmed && appointments.find((a) => a.id === selected)) || null;
  // The visit being moved can sit in another week or with another doctor: its length still drives the preview.
  const ghostLength = moving ? lengthOf(moving) : SLOT_MIN;

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        {moving && (
          <div
            className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-primary/40 bg-primary/10 px-3 py-2 text-sm sm:px-4"
            role="status"
            data-testid="moving-banner"
          >
            <span>
              <span className="font-medium">Zmiana terminu:</span> {appointmentLabel(moving)} · było{" "}
              {dayLabel(toClinicTime(moving.startsAt).date)} {formatMinutes(toClinicTime(moving.startsAt).minutes)} ·{" "}
              {lengthOf(moving)} min. Kliknij wolne miejsce w tygodniu.
            </span>
            <Button size="sm" variant="outline" className="ml-auto" onClick={onCancelMove}>
              Anuluj
            </Button>
          </div>
        )}
        {(error || notice) && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-3 py-1 text-xs text-muted-foreground sm:px-4">
            {error && <span className="text-destructive">Brak połączenia: {error}</span>}
            {notice && (
              <button className="ml-auto text-foreground underline-offset-2 hover:underline" onClick={() => setNotice(null)}>
                {notice} ✕
              </button>
            )}
          </div>
        )}
        <div
          ref={scroller}
          data-scroll-key="calendar-week"
          className="min-h-0 flex-1 overflow-auto overscroll-contain max-sm:snap-x max-sm:snap-mandatory max-sm:scroll-pl-12"
          style={{ "--cols": days.length } as CSSProperties}
          data-testid="week-view"
        >
          <div className="sticky top-0 z-20 border-b border-border bg-surface">
            <div className={ROW}>
              <div className="sticky left-0 z-10 w-12 shrink-0 bg-surface sm:w-14" />
              {days.map((d) => {
                const plan = plans.get(d)!;
                return (
                  <button
                    key={d}
                    type="button"
                    onClick={() => onOpenDay(d)}
                    title="Pokaż ten dzień"
                    className={`${COLUMN} border-t-4 border-l border-l-border px-2 py-1 text-left text-xs hover:bg-muted pointer-coarse:py-2 ${d === today ? "bg-primary/5" : ""}`}
                    style={{ borderTopColor: plan.siteId ? siteColor(plan.siteId) : "transparent" }}
                    data-testid={`day-${d}`}
                  >
                    <span className={`block text-[13px] font-semibold ${d === today ? "text-primary" : ""}`}>{dayLabel(d)}</span>
                    <span className="block truncate text-muted-foreground">
                      {plan.siteId ? `${siteName(sites, plan.siteId)} ${plan.hours}` : plan.absent ? "nieobecność" : "wolne"}
                      {plan.siteId && plan.absent ? " · nieobecność" : ""}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className={`${ROW} relative`} style={{ height: (DAY_END_MIN - DAY_START_MIN) * PX_PER_MIN + 8 }}>
            <div className="sticky left-0 z-[15] w-12 shrink-0 bg-surface text-[11px] text-muted-foreground sm:w-14">
              {HOURS.map((h) => (
                <div key={h} className="absolute right-1.5 sm:right-2" style={{ top: (h - DAY_START_MIN) * PX_PER_MIN + 2 }}>
                  {formatMinutes(h)}
                </div>
              ))}
              {days.includes(today) && <NowLabel date={today} pxPerMinute={PX_PER_MIN} />}
            </div>
            {days.map((d) => {
              const items = visitsOn(d).flatMap((a) => {
                // A block over several days shows on each of them, from the top or to the bottom of the day.
                const span = isBlock(a) ? minutesOnDay(a.startsAt, a.endsAt, d) : null;
                if (isBlock(a) && !span) return [];
                return [{
                  a,
                  startMin: span?.startMin ?? toClinicTime(a.startsAt).minutes,
                  endMin:
                    resize.preview?.id === a.id
                      ? resize.preview.endMin
                      : (span?.endMin ??
                        (toClinicTime(a.endsAt).date === d
                          ? toClinicTime(a.endsAt).minutes
                          : DAY_END_MIN)),
                  live: isLiveStatus(a.status),
                  // A note never blocks the slot: a click beside it books an ordinary visit.
                  blocks: isLiveStatus(a.status) && !isNote(a),
                  // A block ("Blokada") closes the time: a click there opens it instead of booking.
                  locks: isBlock(a),
                }];
              });
              const placed = layoutVisits(items);
              // With editing, an empty strip on the right: a click there beside a visit books a double visit.
              const gutter = canEdit ? DOUBLE_GUTTER_PX : 0;
              return (
                <div
                  key={d}
                  // Hours entered this week: the rest of each day (days off too) is dark and hatched. None
                  // at all: plain columns, since nothing is known to be outside the hours.
                  className={`${COLUMN} relative mt-2 snap-start border-l border-border ${weekHasHours ? "calendar-off-hours" : "bg-calendar-on"}`}
                  style={{ "--staff-color": staffColor(person) } as CSSProperties}
                  onClick={(e) => {
                    if (!canEdit || e.target !== e.currentTarget) return;
                    const startMin = minutesFromEvent(e);
                    if (moving) return propose(moving, d, startMin);
                    const lock = items.find((i) => i.locks && i.live && i.startMin <= startMin && i.endMin > startMin);
                    if (lock) return setSelected(lock.a.id);
                    // The clinic in the switcher, never one read from the schedule: the form suggests that
                    // one only with "Wszystkie", and reception can always change it there.
                    setBooking({ date: d, startMin, siteId: clickedSite(site), double: liveVisitAt(items, startMin) });
                  }}
                  onPointerMove={(e) => {
                    if (!canEdit || e.pointerType !== "mouse" || e.target !== e.currentTarget || e.buttons) {
                      if (hover) setHover(null);
                      return;
                    }
                    const startMin = minutesFromEvent(e);
                    const double = !moving && liveVisitAt(items, startMin);
                    if (!moving && lockedAt(items, startMin)) {
                      if (hover) setHover(null);
                      return;
                    }
                    if (hover?.date !== d || hover.startMin !== startMin || hover.double !== double) setHover({ date: d, startMin, double });
                  }}
                  onPointerLeave={() => setHover(null)}
                  onDragOver={(e) => canEdit && e.preventDefault()}
                  onDrop={(e) => onDrop(e, d)}
                  data-testid={`week-column-${d}`}
                >
                  {blocksOn(d).map((b) => {
                    const start = toClinicTime(b.startsAt);
                    const end = toClinicTime(b.endsAt);
                    const top = Math.max(start.date === d ? start.minutes : 0, DAY_START_MIN) - DAY_START_MIN;
                    const bottom = Math.min(end.date === d ? end.minutes : DAY_END_MIN, DAY_END_MIN) - DAY_START_MIN;
                    if (bottom <= top) return null;
                    const tint = `color-mix(in srgb, ${siteColor(b.siteId)} 12%, transparent)`;
                    return (
                      <div
                        key={b.id}
                        style={{
                          top: top * PX_PER_MIN,
                          height: (bottom - top) * PX_PER_MIN,
                          // The clinic of the day's hours, lightly tinted (Turek blue, Poddębice orange),
                          // with the clinic's colour down the left edge.
                          ...(b.kind === "work"
                            ? { backgroundImage: `linear-gradient(${tint}, ${tint})`, boxShadow: `inset 3px 0 0 ${siteColor(b.siteId)}` }
                            : {}),
                        }}
                        className={`pointer-events-none absolute inset-x-0 ${b.kind === "work" ? "bg-calendar-on" : "calendar-absence"}`}
                        data-block={b.kind}
                        data-site={b.siteId}
                      >
                        {b.kind === "absence" && (
                          <span className="m-1 inline-block rounded-sm bg-surface/90 px-1 text-[10px] font-medium text-muted-foreground">Nieobecność</span>
                        )}
                      </div>
                    );
                  })}
                  <GridLines pxPerMinute={PX_PER_MIN} />
                  {/* "Now" across the whole week while it holds today: solid on today, faint on the other days. */}
                  {days.includes(today) && <NowLine date={today} pxPerMinute={PX_PER_MIN} faint={d !== today} />}
                  {hover?.date === d && (
                    <div
                      className={`pointer-events-none absolute inset-x-0 z-[5] rounded-sm px-1 text-[11px] font-medium leading-4 text-foreground ring-1 ring-inset ${
                        moving ? "bg-primary/20 ring-primary" : "bg-primary/10 ring-primary/40"
                      }`}
                      style={{
                        top: (hover.startMin - DAY_START_MIN) * PX_PER_MIN,
                        height: Math.min(ghostLength, DAY_END_MIN - hover.startMin) * PX_PER_MIN,
                      }}
                      data-testid="hover-slot"
                    >
                      {hover.double ? (
                        // Beside a visit only the gutter shows: "+" there means a second visit at that time.
                        <span className="absolute inset-y-0 right-0 flex items-start justify-center text-primary" style={{ width: gutter }} title={`${formatMinutes(hover.startMin)}: druga wizyta w tym czasie`}>
                          +
                        </span>
                      ) : (
                        <>
                          {formatMinutes(hover.startMin)}
                          {moving ? `–${formatMinutes(hover.startMin + ghostLength)}` : ""}
                        </>
                      )}
                    </div>
                  )}
                  {placed.map(({ item: { a, startMin, endMin, live }, top, height, left, width }) => (
                    <button
                      key={a.id}
                      // A block over several days is changed in its panel, not dragged.
                      draggable={canEdit && live && confirmed && toClinicTime(a.startsAt).date === toClinicTime(a.endsAt).date}
                      {...peekAt(a)}
                      onDragStart={(e) => {
                        // A press on the bottom edge changes the length; it never starts a move.
                        if (resize.active()) return e.preventDefault();
                        hidePeek();
                        const rect = e.currentTarget.getBoundingClientRect();
                        dragOffsetMin.current = (e.clientY - rect.top) / PX_PER_MIN;
                        e.dataTransfer.setData("text/appointment", String(a.id));
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onClick={() => {
                        hidePeek();
                        setSelected(a.id);
                      }}
                      className={`absolute z-10 flex flex-col overflow-hidden rounded-sm border-l-[3px] px-1.5 py-[3px] text-left text-[11px] leading-tight shadow-xs hover:shadow-md ${
                        tileClasses(a, statusClasses)
                      } ${a.status === "tentative" ? "py-px!" : ""} ${selected === a.id ? "ring-2 ring-ring" : ""} ${live ? "" : "whitespace-nowrap"} ${moving?.id === a.id ? "outline-2 outline-dashed outline-primary" : ""}`}
                      style={{
                        top: top * PX_PER_MIN,
                        height: height * PX_PER_MIN - 1,
                        left: `calc((100% - ${gutter}px) * ${left} + 2px)`,
                        width: `calc((100% - ${gutter}px) * ${width} - 4px)`,
                        ...(live ? {} : { zIndex: 5 }),
                        ...(isNote(a) || isBlock(a) ? {} : { borderLeftColor: siteColor(a.siteId) }),
                      }}
                      data-site={a.siteId}
                      data-appt={a.id}
                      data-kind={a.kind ?? "visit"}
                    >
                      <VisitTileText a={a} startMin={startMin} endMin={endMin} height={height} />
                      {canEdit && live && confirmed && !moving && toClinicTime(a.endsAt).date === d && toClinicTime(a.startsAt).date === d && (
                        <span
                          aria-hidden="true"
                          className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize touch-none hover:bg-foreground/20"
                          title="Przeciągnij, aby wydłużyć lub skrócić wizytę"
                          data-testid="visit-resize"
                          onPointerDownCapture={hidePeek}
                          {...resize.handle(a, startMin, toClinicTime(a.endsAt).minutes)}
                        />
                      )}
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <VisitPeekCard ref={peekCard} siteName={(id) => siteName(sites, id)} />
      {selectedAppt && (
        <AppointmentPanel
          // A new term refreshes the panel's time and length fields too.
          key={`${selectedAppt.id}-${selectedAppt.startsAt}-${selectedAppt.endsAt}`}
          appointment={selectedAppt}
          staff={staff.some((s) => s.id === person.id) ? staff : [...staff, person]}
          sites={sites}
          services={services}
          onOpenPatient={onOpenPatient && ((id) => onOpenPatient(id, selected))}
          onOpenVisit={onOpenVisit}
          onReschedule={(a) => {
            setSelected(null);
            onReschedule(a);
          }}
          onBookAlongside={
            canEdit
              ? (v) => setBooking({ date: toClinicTime(v.startsAt).date, startMin: toClinicTime(v.startsAt).minutes, siteId: v.siteId, double: !isNote(v) })
              : undefined
          }
          onBookInPlace={
            canEdit
              ? (v) => setBooking({ date: toClinicTime(v.startsAt).date, startMin: toClinicTime(v.startsAt).minutes, siteId: v.siteId })
              : undefined
          }
          canEdit={canEdit}
          canSeeHistory={canSeeHistory}
          canDescribe={canDescribe}
          canClose={closesVisitsOf === "all" || (closesVisitsOf !== null && closesVisitsOf === selectedAppt.staffId)}
          onClose={() => setSelected(null)}
          onChanged={(message) => {
            setNotice(message);
            reload();
          }}
        />
      )}
      {booking && (
        <BookingDialog
          siteId={booking.siteId}
          sites={sites}
          date={booking.date}
          staff={staff.some((s) => s.id === person.id) ? staff : [...staff, person]}
          services={services}
          initial={{ staffId: person.id, startMin: booking.startMin }}
          double={booking.double}
          onClose={() => setBooking(null)}
          onBooked={(message) => {
            setBooking(null);
            setNotice(message);
            reload();
          }}
        />
      )}
      {move && (
        <MoveDialog
          appointment={move.appt}
          from={{
            date: toClinicTime(move.appt.startsAt).date,
            startMin: toClinicTime(move.appt.startsAt).minutes,
            staffName: staffName(move.appt.staffId),
            siteName: siteName(sites, move.appt.siteId),
          }}
          to={{ date: move.date, startMin: move.startMin, staffName: person.name, siteName: siteName(sites, move.siteId) }}
          length={move.endMin !== undefined ? move.endMin - move.startMin : undefined}
          busy={moveBusy}
          error={moveError}
          conflict={moveConflict}
          onConfirm={confirmMove}
          onCancel={() => setMove(null)}
        />
      )}
    </div>
  );
}
