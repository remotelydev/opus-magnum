import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { statusClasses } from "@opus-magnum/dentaplus-ui/components/status";
import { calendar } from "@opus-magnum/dentaplus-ui/tokens";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from "react";
import { useOnChange } from "../lib/useOnChange.ts";
import { useRestoredScroll } from "../lib/view-memory.ts";
import { api, isOverlap, SMS_REMINDER_LABEL, SMS_REMINDER_MARK, type Appointment, type ScheduleBlock, type Service, type Site, type Staff } from "../lib/api.ts";
import { staffColor, workHours } from "../lib/columns.ts";
import { shortHours, shortName } from "../lib/compact.ts";
import { ALL_SITES, siteColor, siteName, type CalendarColumn } from "../lib/sites.ts";
import {
  DAY_END_MIN,
  DAY_START_MIN,
  SLOT_MIN,
  formatMinutes,
  slotAt,
  fromClinicTime,
  DOUBLE_GUTTER_PX,
  isLiveStatus,
  layoutVisits,
  liveVisitAt,
  toClinicTime,
} from "../lib/time.ts";
import { AppointmentPanel } from "./AppointmentPanel.tsx";
import { ArrivedMark } from "./ArrivedMark.tsx";
import { FirstVisitMark } from "./FirstVisitMark.tsx";
import { NowLabel, NowLine } from "./NowLine.tsx";
import { useVisitPeek, VisitPeekCard } from "./VisitPeek.tsx";
import { BookingDialog } from "./BookingDialog.tsx";
import { MoveDialog, OVERLAP_LENGTH, OVERLAP_MOVE } from "./MoveDialog.tsx";
import { appointmentLabel, isNote, NOTE_CLASSES } from "../lib/visits.ts";
import { TentativeMark } from "./TentativeMark.tsx";
import { siteAt } from "../lib/week.ts";
import { useVisitResize } from "../lib/useVisitResize.ts";

const PX_PER_MIN = calendar.pxPerMinute;
/** Every column gets an equal share; the rows are at least 9rem (8rem on desktops) per doctor wide,
 *  so two doctors fit a phone and about a dozen fit a 24-inch screen. Header and body use the same
 *  rule, so the names always sit above their columns. */
const COLUMN = "min-w-0 flex-1 basis-0";
const ROW = "flex min-w-[calc(3.5rem+var(--cols)*9rem)] lg:min-w-[calc(3.5rem+var(--cols)*8rem)]";
/** "Kompaktowy": every column fits the screen, however many there are (Versum's reception view). */
const COMPACT_ROW = "flex";
/** From this many columns on, a compact column is too narrow for text across: names and hours run up. */
const UPRIGHT_FROM = 7;
const HOURS = Array.from({ length: (DAY_END_MIN - DAY_START_MIN) / 60 }, (_, i) => DAY_START_MIN + i * 60);


interface Props {
  /** A site id, or ALL_SITES for both clinics on one calendar. */
  site: string;
  sites: Site[];
  date: string;
  /** Everyone at the site: the booking and visit dialogs can pick any of them. */
  staff: Staff[];
  /** The people ticked in the staff panel, one column each. */
  columns: CalendarColumn[];
  /** The day's data, loaded once for the calendar and the staff panel (see useDayData). */
  appointments: Appointment[];
  schedules: ScheduleBlock[];
  error: string | null;
  reload: () => void;
  services: Service[];
  canEdit: boolean;
  /** Admins see each patient's change log in the visit panel. */
  canSeeHistory?: boolean;
  /** Doctors and admins write the treatment description in the visit panel. */
  canDescribe?: boolean;
  /** Whose visits this login closes (services and payment): anyone's, one person's, or none. */
  closesVisitsOf?: "all" | number | null;
  /** "Pokaż odwołane" in the header: cancelled and no-show visits stay on the calendar. */
  showCancelled?: boolean;
  /** Visit to open on arrival, e.g. after "Pokaż w terminarzu" in the patient card. */
  initialSelected?: number | null;
  /** The open visit changed: the calendar's address follows, so refresh and "back" bring it again. */
  onSelectedChange?: (id: number | null) => void;
  /** "Karta pacjenta" in a visit's panel; the visit goes along so "Powróć" opens it again. */
  onOpenPatient?: (patientId: number, visitId?: number | null) => void;
  onOpenVisit?: (siteId: string, date: string, appointmentId: number) => void;
  /** "Zmień termin" in the visit panel: pick the new term in the doctor's week. */
  onReschedule?: (appointment: Appointment) => void;
  /** The empty day: give every doctor of the site a column, to book although nobody has hours entered. */
  onShowEveryone?: () => void;
  /** A tap on a doctor's name: only that doctor, as "tylko" in the staff panel. */
  onOnly?: (staffId: number) => void;
  /** One doctor shown alone: back to what was shown before. Absent when there is nowhere to go. */
  onShowAll?: () => void;
  /** One doctor shown alone: their week. */
  onOpenWeek?: (staffId: number) => void;
  /** "Kompaktowy": narrow columns that all fit the screen, for a phone. */
  compact?: boolean;
}

type Booking = { staffId: number; startMin: number; siteId: string | null; double?: boolean };
/** `double`: the mouse is beside a visit, so a click books a second visit at that time. */
type Hover = { key: string; startMin: number; double: boolean };
/** `endMin`: only the end changes (the bottom edge dragged); the visit keeps its start, doctor and clinic. */
type Move = { appt: Appointment; staffId: number; siteId: string; startMin: number; endMin?: number };

export function DayView({
  site,
  sites,
  date,
  staff,
  columns,
  appointments,
  schedules,
  error,
  reload: load,
  services,
  canEdit,
  canSeeHistory = false,
  canDescribe = false,
  closesVisitsOf = null,
  showCancelled = true,
  initialSelected = null,
  onSelectedChange,
  onOpenPatient,
  onOpenVisit,
  onReschedule,
  onShowEveryone,
  onOnly,
  onShowAll,
  onOpenWeek,
  compact = false,
}: Props) {
  const all = site === ALL_SITES;
  const [notice, setNotice] = useState<string | null>(null);
  const [booking, setBooking] = useState<Booking | null>(null);
  const [selected, setSelected] = useState<number | null>(initialSelected);
  useOnChange(selected, onSelectedChange);
  const [move, setMove] = useState<Move | null>(null);
  const [moveBusy, setMoveBusy] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [moveConflict, setMoveConflict] = useState(false);
  /** The free slot under the mouse, as in Versum: its start time shows in the slot's top-left corner.
   *  Mouse only: touch screens have no hover and keep the plain tap-to-book. */
  const [hover, setHover] = useState<Hover | null>(null);
  const dragOffsetMin = useRef(0);
  // The bottom edge of a visit dragged: the same question as after a move, with the new end.
  const resize = useVisitResize(PX_PER_MIN, (appt, endMin) => {
    setMoveError(null);
    setMoveConflict(false);
    setMove({ appt, staffId: appt.staffId, siteId: appt.siteId, startMin: toClinicTime(appt.startsAt).minutes, endMin });
  });
  const { peek, bind: peekAt, hide: hidePeek } = useVisitPeek();
  const scroller = useRef<HTMLDivElement>(null);
  // Back from the patient card ("Powróć"): the calendar scrolled where it was.
  const restored = useRestoredScroll(scroller, "calendar-day", columns.length > 0);

  // A visit opened from the patient card: bring it into view once its column is drawn.
  const scrolledTo = useRef(false);
  useEffect(() => {
    if (!initialSelected || scrolledTo.current || restored) return;
    const el = scroller.current?.querySelector(`[data-appt="${initialSelected}"]`);
    if (!el) return;
    scrolledTo.current = true;
    el.scrollIntoView({ block: "center", inline: "center" });
  });

  // Opened on a day (not on one visit, not back from the card): start where the work is. Today, an hour before
  // now; other days, at the first working hour, so the empty early morning does not take the screen.
  const scrolledDay = useRef<string | null>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el || initialSelected || restored || scrolledDay.current === date || columns.length === 0) return;
    const shown = new Set(columns.map((c) => c.staff.id));
    const starts = schedules
      .filter((b) => b.kind === "work" && shown.has(b.staffId) && toClinicTime(b.startsAt).date === date)
      .map((b) => toClinicTime(b.startsAt).minutes);
    const now = toClinicTime(new Date());
    const target =
      now.date === date && now.minutes > DAY_START_MIN ? now.minutes - 60 : starts.length ? Math.min(...starts) - 15 : null;
    if (target === null) return;
    scrolledDay.current = date;
    el.scrollTop = Math.max(0, (target - DAY_START_MIN) * PX_PER_MIN);
  }, [date, columns, schedules, initialSelected, restored]);

  // Each column's visits and hours.
  // "Kompaktowy": each column's hours under the name, e.g. "8–14".
  const dayHours = useMemo(() => (compact ? workHours(date, schedules) : new Map<number, string>()), [compact, date, schedules]);
  const row = compact ? COMPACT_ROW : ROW;
  const upright = compact && columns.length >= UPRIGHT_FROM;
  const hourGutter = compact ? "w-9" : "w-12 sm:w-14";
  const byColumn = useMemo(() => {
    const map = new Map<string, { appts: Appointment[]; blocks: ScheduleBlock[] }>();
    for (const c of columns) {
      map.set(c.key, {
        appts: appointments.filter(
          (a) =>
            a.staffId === c.staff.id &&
            (c.siteId === null || a.siteId === c.siteId) &&
            (showCancelled || (a.status !== "cancelled" && a.status !== "no_show")),
        ),
        blocks: schedules.filter((b) => b.staffId === c.staff.id && (c.siteId === null || b.siteId === c.siteId)),
      });
    }
    return map;
  }, [columns, appointments, schedules, showCancelled]);


  // The click and the hover label use the same maths, so the time shown is the slot that opens.
  const minutesFromEvent = (e: { clientY: number; currentTarget: HTMLElement }) =>
    slotAt(e.clientY - e.currentTarget.getBoundingClientRect().top, PX_PER_MIN);

  // A drop only proposes the move; the dialog asks before anything changes.
  const onDrop = (e: DragEvent<HTMLDivElement>, column: CalendarColumn) => {
    e.preventDefault();
    const id = Number(e.dataTransfer.getData("text/appointment"));
    const appt = appointments.find((a) => a.id === id);
    if (!appt) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const raw = DAY_START_MIN + (e.clientY - rect.top) / PX_PER_MIN - dragOffsetMin.current;
    const startMin = Math.max(DAY_START_MIN, Math.round(raw / SLOT_MIN) * SLOT_MIN);
    const current = toClinicTime(appt.startsAt).minutes;
    // Dropped where the doctor works in the other clinic: the visit goes there (the server decides the same).
    const siteId = column.siteId ?? siteAt(date, startMin, schedules.filter((b) => b.staffId === column.staff.id), appt.siteId);
    if (startMin === current && column.staff.id === appt.staffId && siteId === appt.siteId) return;
    setMoveError(null);
    setMoveConflict(false);
    setMove({ appt, staffId: column.staff.id, siteId, startMin });
  };

  const confirmMove = async (notifyPatient: boolean, allowOverlap = false) => {
    if (!move) return;
    setMoveBusy(true);
    setMoveError(null);
    setMoveConflict(false);
    if (move.endMin !== undefined) return confirmLength(move.endMin, allowOverlap);
    try {
      const res = await api.updateAppointment(move.appt.id, {
        staffId: move.staffId,
        ...(move.siteId !== move.appt.siteId ? { siteId: move.siteId } : {}),
        startsAt: fromClinicTime(date, move.startMin).toISOString(),
        ...(notifyPatient ? { notifyPatient: true } : {}),
        ...(allowOverlap ? { allowOverlap: true } : {}),
      });
      const parts = ["Przeniesiono wizytę."];
      if (res.siteId !== move.appt.siteId) parts.push(`Placówka: ${siteName(sites, res.siteId)}.`);
      if (res.sms) parts.push(res.sms);
      if (res.warnings.length) parts.push(`Uwaga: ${res.warnings.join(" ")}`);
      setNotice(parts.join(" "));
      setMove(null);
      load();
    } catch (err) {
      setMoveConflict(isOverlap(err));
      setMoveError(isOverlap(err) ? OVERLAP_MOVE : (err as Error).message);
    } finally {
      setMoveBusy(false);
    }
  };

  // Only the end is sent: the visit keeps its start, doctor and clinic. A taken time is checked as for a move.
  const confirmLength = async (endMin: number, allowOverlap: boolean) => {
    if (!move) return;
    try {
      const res = await api.updateAppointment(move.appt.id, {
        endsAt: fromClinicTime(date, endMin).toISOString(),
        ...(allowOverlap ? { allowOverlap: true } : {}),
      });
      const parts = [`Zmieniono długość: ${formatMinutes(move.startMin)}–${formatMinutes(endMin)}.`];
      if (res.warnings.length) parts.push(`Uwaga: ${res.warnings.join(" ")}`);
      setNotice(parts.join(" "));
      setMove(null);
      load();
    } catch (err) {
      setMoveConflict(isOverlap(err));
      setMoveError(isOverlap(err) ? OVERLAP_LENGTH : (err as Error).message);
    } finally {
      setMoveBusy(false);
    }
  };
  const staffName = (id: number) => staff.find((s) => s.id === id)?.name ?? "?";

  const selectedAppt = appointments.find((a) => a.id === selected) ?? null;

  if (!staff.length) {
    return (
      <p className="p-6 text-sm text-muted-foreground">
        {all ? "Brak aktywnych lekarzy." : "Brak lekarzy przypisanych do tej placówki."}
      </p>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        {/* The visit count and "Pokaż odwołane" live in the header; this bar only shows up for a
            lost connection or the result of the last action. */}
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
        {!columns.length && (
          <div className="space-y-3 p-6 text-sm text-muted-foreground" data-testid="no-columns">
            <p>
              Nikt nie jest zaznaczony: tego dnia nikt nie ma grafiku albo odznaczono wszystkich. Zaznacz osoby
              w panelu „Pracownicy”, żeby zobaczyć ich kolumny.
            </p>
            {onShowEveryone && (
              <Button size="sm" variant="outline" onClick={onShowEveryone} data-testid="show-everyone">
                Pokaż wszystkich lekarzy i umów mimo to
              </Button>
            )}
            <p className="text-xs">
              Jeśli grafik się skończył (np. od nowego roku), administrator przedłuża go w menu „Grafik pracy” → „Przedłuż grafik wszystkim”.
            </p>
          </div>
        )}
        {/* Scrolls both ways: doctors' names stay on top and the hours stay on the left. On phones a
            column snaps into place after a swipe, about two doctors per screen. */}
        <div
          ref={scroller}
          data-scroll-key="calendar-day"
          className={`min-h-0 flex-1 overflow-auto overscroll-contain ${compact ? "" : "max-sm:snap-x max-sm:snap-mandatory max-sm:scroll-pl-12"} ${columns.length ? "" : "hidden"}`}
          style={{ "--cols": columns.length } as CSSProperties}
        >
          <div className={`sticky top-0 z-20 border-b border-border bg-surface`}>
            <div className={row}>
              <div className={`sticky left-0 z-10 ${hourGutter} shrink-0 bg-surface`} />
              {columns.map((c) => {
                // A tap on the name shows only that doctor (as Versum does); with one doctor left,
                // the same tap, or "Wszyscy", brings the others back.
                const alone = columns.length === 1;
                const action = alone ? onShowAll : onOnly && (() => onOnly(c.staff.id));
                const label = alone ? "Pokaż wszystkich" : `Pokaż tylko: ${c.staff.name}`;
                const color = staffColor(c.staff);
                // No hours entered for the day: said under the name, so a plain column is not taken for free time.
                const noHours = !byColumn.get(c.key)!.blocks.some((b) => b.kind === "work");
                const [first, last] = shortName(c.staff.name);
                const hoursText = shortHours(dayHours.get(c.staff.id) ?? "");
                const name = compact ? (
                  // Versum-like: first name over surname and the hours, or all of it running up when narrow.
                  upright ? (
                    // Narrow: the name and, beside it, the hours, both running up the column.
                    <span className="mx-auto flex h-28 rotate-180 flex-col overflow-hidden text-[10px] leading-tight whitespace-nowrap [writing-mode:vertical-rl]">
                      <span className="truncate">
                        {first} {last}
                      </span>
                      <span className="truncate font-normal text-muted-foreground">{hoursText || (noHours ? "bez grafiku" : "")}</span>
                    </span>
                  ) : (
                    <span className="block overflow-hidden text-[10px] leading-tight">
                      <span className="block truncate">{first}</span>
                      {last && <span className="block truncate">{last}</span>}
                      <span className="block truncate font-normal text-muted-foreground">{hoursText || (noHours ? "bez grafiku" : "")}</span>
                    </span>
                  )
                ) : (
                  <>
                    <span className="line-clamp-2">{c.staff.name}</span>
                    {noHours && <span className="block text-[10px] font-normal text-muted-foreground">bez grafiku</span>}
                  </>
                );
                return (
                  <div
                    key={c.key}
                    className={`${COLUMN} flex items-stretch border-t-4 border-l border-l-border text-xs font-medium`}
                    // The doctor's colour over the column, the same as the stripe on each of their visits.
                    style={{ borderTopColor: color, backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)` }}
                  >
                    {action ? (
                      <button
                        type="button"
                        onClick={action}
                        title={label}
                        aria-label={`${c.staff.name}. ${label}`}
                        className={`min-w-0 flex-1 text-left hover:bg-muted ${compact ? "px-0.5 py-1" : "px-2 py-1 pointer-coarse:min-h-11 pointer-coarse:py-2"}`}
                        data-testid={`column-head-${c.key}`}
                      >
                        {name}
                      </button>
                    ) : (
                      <span className={`min-w-0 flex-1 ${compact ? "px-0.5 py-1" : "px-2 py-1"}`}>{name}</span>
                    )}
                    {alone && (onOpenWeek || onShowAll) && (
                      <div className="flex shrink-0 items-center gap-1 pr-1.5">
                        {onOpenWeek && (
                          <button
                            type="button"
                            onClick={() => onOpenWeek(c.staff.id)}
                            title={`Tydzień: ${c.staff.name}`}
                            className="rounded-full border border-input px-2.5 py-0.5 font-normal text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:py-1.5"
                          >
                            Tydzień
                          </button>
                        )}
                        {onShowAll && (
                          <button
                            type="button"
                            onClick={onShowAll}
                            className="flex items-center gap-1 rounded-full border border-primary bg-primary-soft px-2.5 py-0.5 text-primary hover:bg-primary/15 pointer-coarse:py-1.5"
                          >
                            <span aria-hidden="true">✕</span> Wszyscy
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          <div className={`${row} relative`} style={{ height: (DAY_END_MIN - DAY_START_MIN) * PX_PER_MIN + 8 }}>
            <div className={`sticky left-0 z-[15] ${hourGutter} shrink-0 bg-surface text-muted-foreground ${compact ? "text-[10px]" : "text-[11px]"}`}>
              {HOURS.map((h) => (
                <div key={h} className={`absolute ${compact ? "right-1" : "right-1.5 sm:right-2"}`} style={{ top: (h - DAY_START_MIN) * PX_PER_MIN + 2 }}>
                  {formatMinutes(h)}
                </div>
              ))}
              <NowLabel date={date} pxPerMinute={PX_PER_MIN} />
            </div>
            {columns.map((c, i) => {
              const s = c.staff;
              const col = byColumn.get(c.key)!;
              const items = col.appts.map((a) => ({
                a,
                startMin: toClinicTime(a.startsAt).minutes,
                endMin:
                  resize.preview?.id === a.id
                    ? resize.preview.endMin
                    : toClinicTime(a.endsAt).date === date
                      ? toClinicTime(a.endsAt).minutes
                      : DAY_END_MIN,
                live: isLiveStatus(a.status),
                // A note never blocks the slot: a click beside it books an ordinary visit.
                blocks: isLiveStatus(a.status) && !isNote(a),
              }));
              const placed = layoutVisits(items);
              // With editing, an empty strip on the right: a click there beside a visit books a double visit.
              // Too narrow for it in "Kompaktowy": a second visit is booked from the visit's panel there.
              const gutter = canEdit && !compact ? DOUBLE_GUTTER_PX : 0;
              const color = staffColor(s);
              // With hours entered, the rest of the day is dark and hatched; without any, the column stays
              // plain (the header says "bez grafiku"), since nothing is known to be outside the hours.
              const hasHours = col.blocks.some((b) => b.kind === "work");
              return (
                <div
                  key={c.key}
                  className={`${COLUMN} relative mt-2 border-l border-border ${compact ? "" : "snap-start"} ${hasHours ? "calendar-off-hours" : "bg-calendar-on"}`}
                  // The hatching outside the hours in the doctor's colour, as the clinic asked (not grey).
                  style={{ "--staff-color": color } as CSSProperties}
                  onClick={(e) => {
                    if (!canEdit || e.target !== e.currentTarget) return;
                    const startMin = minutesFromEvent(e);
                    setBooking({ staffId: s.id, startMin, siteId: c.siteId ?? (all ? null : site), double: liveVisitAt(items, startMin) });
                  }}
                  onPointerMove={(e) => {
                    if (!canEdit || e.pointerType !== "mouse" || e.target !== e.currentTarget || e.buttons) {
                      if (hover) setHover(null);
                      return;
                    }
                    const startMin = minutesFromEvent(e);
                    const double = liveVisitAt(items, startMin);
                    if (hover?.key !== c.key || hover.startMin !== startMin || hover.double !== double) setHover({ key: c.key, startMin, double });
                  }}
                  onPointerLeave={() => setHover(null)}
                  onDragOver={(e) => canEdit && e.preventDefault()}
                  onDrop={(e) => onDrop(e, c)}
                  data-testid={`column-${c.key}`}
                >
                  {col.blocks.map((b) => {
                    const start = toClinicTime(b.startsAt);
                    const end = toClinicTime(b.endsAt);
                    const top = Math.max(start.date === date ? start.minutes : 0, DAY_START_MIN) - DAY_START_MIN;
                    const bottom = Math.min(end.date === date ? end.minutes : DAY_END_MIN, DAY_END_MIN) - DAY_START_MIN;
                    if (bottom <= top) return null;
                    // Working hours: plain, lightly tinted (the doctor's colour, or the clinic's when both
                    // clinics are on screen), with the doctor's colour down the left edge.
                    const tint = `color-mix(in srgb, ${all ? siteColor(b.siteId) : color} ${all ? 12 : 7}%, transparent)`;
                    return (
                      <div
                        key={b.id}
                        style={{
                          top: top * PX_PER_MIN,
                          height: (bottom - top) * PX_PER_MIN,
                          ...(b.kind === "work"
                            ? { backgroundImage: `linear-gradient(${tint}, ${tint})`, boxShadow: `inset 3px 0 0 ${color}` }
                            : {}),
                        }}
                        className={`pointer-events-none absolute inset-x-0 ${b.kind === "work" ? "bg-calendar-on" : "calendar-absence"}`}
                        data-block={b.kind}
                      >
                        {b.kind === "absence" && (
                          <span className="m-1 inline-block rounded-sm bg-surface/90 px-1 text-[10px] font-medium text-muted-foreground">Nieobecność</span>
                        )}
                      </div>
                    );
                  })}
                  {HOURS.map((h) => (
                    <div
                      key={h}
                      className="pointer-events-none absolute inset-x-0 border-t border-border/60"
                      style={{ top: (h - DAY_START_MIN) * PX_PER_MIN }}
                    />
                  ))}
                  <NowLine date={date} pxPerMinute={PX_PER_MIN} />
                  {hover?.key === c.key && (
                    <div
                      className="pointer-events-none absolute inset-x-0 rounded-sm bg-primary/10 px-1 text-[11px] font-medium leading-4 text-foreground ring-1 ring-inset ring-primary/40"
                      style={{ top: (hover.startMin - DAY_START_MIN) * PX_PER_MIN, height: SLOT_MIN * PX_PER_MIN }}
                      data-testid="hover-slot"
                    >
                      {hover.double ? (
                        // Beside a visit only the gutter shows: "+" there means a second visit at that time.
                        <span className="absolute inset-y-0 right-0 flex items-center justify-center text-primary" style={{ width: gutter }} title={`${formatMinutes(hover.startMin)}: druga wizyta w tym czasie`}>
                          +
                        </span>
                      ) : (
                        formatMinutes(hover.startMin)
                      )}
                    </div>
                  )}
                  {placed.map(({ item: { a, startMin, endMin, live }, top, height, left, width }) => (
                    <button
                      key={a.id}
                      draggable={canEdit && live}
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
                      className={`absolute z-10 overflow-hidden rounded-sm text-left leading-tight shadow-sm ${compact ? "border-l-2 px-0.5 text-[10px]" : "border-l-4 px-1.5 py-0.5 text-[11px]"} ${
                        isNote(a) ? NOTE_CLASSES : statusClasses(a.status)
                      } ${selected === a.id ? "ring-2 ring-ring" : ""} ${live ? "" : "whitespace-nowrap"}`}
                      style={{
                        top: top * PX_PER_MIN,
                        height: height * PX_PER_MIN - 1,
                        left: `calc((100% - ${gutter}px) * ${left} + ${compact ? 1 : 2}px)`,
                        width: `calc((100% - ${gutter}px) * ${width} - ${compact ? 2 : 4}px)`,
                        ...(live ? {} : { zIndex: 5 }),
                        // The stripe on the left edge in the doctor's colour, so in the combined calendar each
                        // visit says whose it is (the status shows in the tile's fill).
                        ...(isNote(a) ? {} : { borderLeftColor: color }),
                      }}
                      data-site={a.siteId}
                      data-appt={a.id}
                      data-kind={a.kind ?? "visit"}
                    >
                      {compact ? (
                        // Narrow columns: by the tile's own width (a container query), not by how many columns there are.
                        // Wide enough (a big screen): the time and the whole name. Narrow (a phone): the surname alone on one
                        // line, cut at the edge, never broken letter by letter. A tile with nothing on it read as lost data.
                        <span className="@container block">
                          <span className="hidden break-words @[5rem]:block">
                            <span className="font-medium">{formatMinutes(startMin)} </span>
                            {appointmentLabel(a)}
                          </span>
                          <span className="block truncate @[5rem]:hidden">{isNote(a) ? "✎" : appointmentLabel(a).split(" ").pop()}</span>
                        </span>
                      ) : isNote(a) ? (
                        // A note: its time, then the whole text, as many lines as the tile has room for.
                        <>
                          <span className="font-medium">
                            <span aria-hidden="true">✎ </span>
                            {formatMinutes(startMin)}–{formatMinutes(endMin)}
                            <span className="sr-only"> Notatka</span>
                          </span>{" "}
                          <span className="whitespace-pre-line">{appointmentLabel(a)}</span>
                        </>
                      ) : (
                      <span className="font-medium">
                        {formatMinutes(startMin)}–{formatMinutes(endMin)}{" "}
                        {a.status === "tentative" && <TentativeMark />}
                        {appointmentLabel(a)}
                        {!compact && a.firstVisit && a.status !== "cancelled" && a.status !== "no_show" && <FirstVisitMark />}
                      </span>
                      )}
                      {!compact && all && !isNote(a) && (
                        // Both clinics: a dot in the clinic's colour (the stripe is the doctor's now).
                        <span
                          className="absolute top-1 right-1 size-2 rounded-full ring-1 ring-surface"
                          style={{ background: siteColor(a.siteId) }}
                          aria-label={siteName(sites, a.siteId)}
                          data-site-dot
                        />
                      )}
                      {!compact && a.status === "arrived" && <ArrivedMark />}
                      {!compact && a.patientNote && (
                        <span
                          className="ml-1 font-semibold"
                          aria-label={`Notatka o pacjencie: ${a.patientNote}`}
                          data-note
                        >
                          ✎
                        </span>
                      )}
                      {!compact && a.smsReminder && (
                        <span className="ml-1 font-semibold" aria-label={SMS_REMINDER_LABEL[a.smsReminder]} data-sms={a.smsReminder}>
                          {SMS_REMINDER_MARK[a.smsReminder]}
                        </span>
                      )}
                      {!compact && a.noSms && !a.smsReminder && (
                        <span className="ml-1 font-semibold line-through" aria-label="Bez SMS dla tej wizyty" title="Bez SMS dla tej wizyty" data-no-sms>
                          ✉
                        </span>
                      )}
                      {!compact && height >= 30 && !isNote(a) && (
                        <span className="block truncate opacity-80">
                          {a.serviceName ?? (a.patientName ? a.title ?? "Usługa spoza cennika" : "")}
                          {a.source === "bot" ? " · bot" : ""}
                        </span>
                      )}
                      {canEdit && live && toClinicTime(a.endsAt).date === date && (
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
      <VisitPeekCard
        peek={peek}
        staffName={columns.length > 1 ? staffName : undefined}
        siteName={all ? (id) => siteName(sites, id) : undefined}
      />
      {selectedAppt && (
        <AppointmentPanel
          // A new length or term refreshes the panel's time and length fields too.
          key={`${selectedAppt.id}-${selectedAppt.startsAt}-${selectedAppt.endsAt}`}
          appointment={selectedAppt}
          staff={staff}
          sites={sites}
          services={services}
          onOpenPatient={onOpenPatient && ((id) => onOpenPatient(id, selected))}
          onOpenVisit={onOpenVisit}
          onReschedule={onReschedule}
          onBookAlongside={
            canEdit
              ? (v) => setBooking({ staffId: v.staffId, startMin: toClinicTime(v.startsAt).minutes, siteId: v.siteId, double: !isNote(v) })
              : undefined
          }
          onBookInPlace={
            canEdit ? (v) => setBooking({ staffId: v.staffId, startMin: toClinicTime(v.startsAt).minutes, siteId: v.siteId }) : undefined
          }
          canEdit={canEdit}
          canSeeHistory={canSeeHistory}
          canDescribe={canDescribe}
          canClose={closesVisitsOf === "all" || (closesVisitsOf !== null && closesVisitsOf === selectedAppt.staffId)}
          onClose={() => setSelected(null)}
          onChanged={(message) => {
            setNotice(message);
            load();
          }}
        />
      )}
      {booking && (
        <BookingDialog
          siteId={booking.siteId}
          sites={sites}
          date={date}
          staff={staff}
          services={services}
          initial={booking}
          double={booking.double}
          onClose={() => setBooking(null)}
          onBooked={(message) => {
            setBooking(null);
            setNotice(message);
            load();
          }}
        />
      )}
      {move && (
        <MoveDialog
          appointment={move.appt}
          from={{
            startMin: toClinicTime(move.appt.startsAt).minutes,
            staffName: staffName(move.appt.staffId),
            siteName: siteName(sites, move.appt.siteId),
          }}
          to={{ startMin: move.startMin, staffName: staffName(move.staffId), siteName: siteName(sites, move.siteId) }}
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
