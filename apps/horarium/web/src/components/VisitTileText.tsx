import { ChatBubbleLeftIcon, LockClosedIcon, PencilIcon, UserIcon } from "@heroicons/react/16/solid";
import { SMS_REMINDER_LABEL, SMS_REMINDER_MARK, type Appointment } from "../lib/api.ts";
import { siteColor } from "../lib/sites.ts";
import { formatMinutes } from "../lib/time.ts";
import { appointmentLabel, isBlock, isNote } from "../lib/visits.ts";
import { ArrivedMark } from "./ArrivedMark.tsx";
import { FirstVisitMark } from "./FirstVisitMark.tsx";
import { TentativeMark } from "./TentativeMark.tsx";

/**
 * What a full-width calendar tile says (DayView, WeekView): the time with the visit's marks beside it, the
 * patient, the service. A long name takes the service's line in a half-hour tile: the surname matters more.
 * A shorter tile puts the time and the patient on one line.
 */
export function VisitTileText({
  a,
  startMin,
  endMin,
  height,
  siteLabel,
}: {
  a: Appointment;
  startMin: number;
  endMin: number;
  /** The tile's length in minutes, as drawn. */
  height: number;
  /** Both clinics on screen: the clinic's name, shown as a dot in its colour. */
  siteLabel?: string;
}) {
  const label = appointmentLabel(a);
  const short = height < 30;
  // The end time wraps onto a second line, which is cut off, when the marks leave no room for it: it goes as a whole.
  const time = (
    <span className={`flex h-[1.25em] flex-wrap overflow-hidden whitespace-nowrap tabular-nums opacity-75 ${short ? "shrink-0" : "min-w-0"}`}>
      <span>{formatMinutes(startMin)}</span>
      {!short && <span>–{formatMinutes(endMin)}</span>}
    </span>
  );

  if (isBlock(a)) {
    return (
      <span className="block">
        <span className="flex items-center gap-1">
          <LockClosedIcon className="size-3 shrink-0 opacity-70" aria-hidden="true" />
          {time}
        </span>
        <span className="block font-semibold">Blokada</span>
        {a.notes?.trim() && <span className="block whitespace-pre-line">{a.notes.trim()}</span>}
      </span>
    );
  }

  if (isNote(a)) {
    return (
      <span className="block">
        <span className="flex items-center gap-1">
          <PencilIcon className="size-3 shrink-0 opacity-70" aria-hidden="true" />
          {time}
          <span className="sr-only">Notatka</span>
        </span>
        {a.notePatientName && (
          <span className="flex items-center gap-1 font-semibold" data-testid="note-tile-patient">
            <UserIcon className="size-3 shrink-0 opacity-70" aria-hidden="true" />
            <span className="min-w-0 truncate">{a.notePatientName}</span>
          </span>
        )}
        <span className="block whitespace-pre-line font-medium">{label}</span>
      </span>
    );
  }

  // Right after the name, as before the new look: the reception missed it among the marks by the time.
  const firstVisit = a.firstVisit && a.status !== "cancelled" && a.status !== "no_show";
  const service = a.serviceName ?? (a.patientName ? a.title ?? "Usługa spoza cennika" : "");
  return (
    <span className="block">
      <span className="flex items-center gap-1">
        {time}
        {short && <span className="min-w-0 truncate font-semibold">{label}</span>}
        {short && firstVisit && <span className="shrink-0"><FirstVisitMark /></span>}
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          {a.status === "tentative" && <TentativeMark />}
          {a.status === "arrived" && <ArrivedMark />}
          {a.patientNote && (
            <span role="img" aria-label={`Notatka o pacjencie: ${a.patientNote}`} data-note>
              <PencilIcon className="size-3 opacity-70" aria-hidden="true" />
            </span>
          )}
          {a.smsReminder && (
            <span className="font-semibold" aria-label={SMS_REMINDER_LABEL[a.smsReminder]} data-sms={a.smsReminder}>
              {SMS_REMINDER_MARK[a.smsReminder]}
            </span>
          )}
          {a.noSms && !a.smsReminder && (
            <span role="img" className="relative" aria-label="Bez SMS dla tej wizyty" title="Bez SMS dla tej wizyty" data-no-sms>
              <ChatBubbleLeftIcon className="size-3 opacity-60" aria-hidden="true" />
              <span className="absolute inset-x-0 top-1/2 h-[1.5px] -rotate-45 bg-current" aria-hidden="true" />
            </span>
          )}
          {siteLabel && (
            <span
              className="size-2 rounded-full ring-1 ring-surface"
              style={{ background: siteColor(a.siteId) }}
              role="img"
              aria-label={siteLabel}
              data-site-dot
            />
          )}
        </span>
      </span>
      {!short && <span className="line-clamp-2 text-xs leading-[1.2] font-semibold">{label}{firstVisit && <FirstVisitMark />}</span>}
      {!short && service && (
        <span className="block truncate opacity-75">
          {service}
          {a.source === "bot" ? " · bot" : ""}
        </span>
      )}
    </span>
  );
}
