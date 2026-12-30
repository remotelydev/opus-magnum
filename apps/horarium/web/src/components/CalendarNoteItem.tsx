import { PencilIcon } from "@heroicons/react/16/solid";
import type { Appointment, Site, Staff } from "../lib/api.ts";
import { siteName } from "../lib/sites.ts";
import { formatMinutes, toClinicTime } from "../lib/time.ts";

const dateFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const formatDate = (iso: string) => dateFmt.format(new Date(`${iso.slice(0, 10)}T12:00:00Z`));

/**
 * A calendar note about the patient (e.g. a remote check-up the doctor does by phone) among the visits on the card.
 * Yellow with a dashed edge, like the note in the calendar, so it never reads as a visit: it has no status, no
 * service and no money, and it counts in no statistics.
 */
export function CalendarNoteItem({
  note,
  staff,
  sites,
  onOpen,
}: {
  note: Appointment;
  staff: Staff[];
  sites: Site[];
  /** Shows the note in the calendar. */
  onOpen?: (siteId: string, date: string, appointmentId: number) => void;
}) {
  const t = toClinicTime(note.startsAt);
  const end = toClinicTime(note.endsAt);
  const when = `${formatDate(t.date)}, ${formatMinutes(t.minutes)}–${end.date === t.date ? formatMinutes(end.minutes) : "…"}`;
  const doctor = staff.find((s) => s.id === note.staffId)?.name;
  return (
    <div
      className="overflow-hidden rounded-lg border border-dashed border-warning bg-[color-mix(in_srgb,var(--dp-warning)_12%,var(--dp-surface))] text-sm"
      data-testid="calendar-note"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-dashed border-warning px-3 py-1.5">
        {onOpen ? (
          <button
            className="tabular-nums font-semibold underline-offset-2 hover:underline"
            onClick={() => onOpen(note.siteId, t.date, note.id)}
            title="Pokaż tę notatkę w terminarzu"
          >
            {when}
          </button>
        ) : (
          <span className="tabular-nums font-semibold">{when}</span>
        )}
        <span className="flex basis-full items-center gap-1.5 font-medium">
          <PencilIcon className="size-4 text-muted-foreground" aria-hidden />
          Notatka w grafiku
          <span className="font-normal text-muted-foreground">· nie jest wizytą</span>
        </span>
      </div>
      <div className="space-y-1 px-3 py-2">
        <p className="text-muted-foreground">{[doctor, siteName(sites, note.siteId)].filter(Boolean).join(" · ")}</p>
        <p className="whitespace-pre-line">{note.notes}</p>
      </div>
    </div>
  );
}
