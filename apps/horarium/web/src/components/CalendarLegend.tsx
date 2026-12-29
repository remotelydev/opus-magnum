import { StatusBadge } from "@opus-magnum/dentaplus-ui/components/status";
import { BLOCK_CLASSES, NOTE_CLASSES } from "../lib/visits.ts";
import { FirstVisitMark } from "./FirstVisitMark.tsx";

/** What the tiles' colours and marks mean: one click away in the calendar bar, so nobody has to guess. */
export function CalendarLegend() {
  return (
    <details className="relative" data-testid="calendar-legend">
      <summary className="cursor-pointer list-none rounded-md px-2 py-1 hover:bg-muted hover:text-foreground pointer-coarse:py-1.5">
        Legenda
      </summary>
      <div className="absolute left-0 z-50 mt-1.5 w-64 space-y-2 rounded-lg border border-border bg-surface p-4 text-xs text-foreground shadow-lg">
        {(["booked", "confirmed", "tentative", "arrived", "done", "no_show", "cancelled"] as const).map((s) => (
          <div key={s}>
            <StatusBadge status={s} />
          </div>
        ))}
        <div>
          <span className={`inline-flex rounded-sm border-2 px-1.5 py-0.5 ${NOTE_CLASSES}`}>Notatka w grafiku</span>
        </div>
        <div>
          <span className={`inline-flex rounded-sm border-2 px-1.5 py-0.5 font-medium ${BLOCK_CLASSES}`}>Blokada (nie da się umówić)</span>
        </div>
        <div className="flex items-center gap-1">
          <FirstVisitMark /> pacjent pierwszorazowy
        </div>
        <div className="flex items-center gap-1.5">
          <span className="calendar-off-hours inline-block h-3 w-6 rounded-sm border border-border" />
          poza godzinami pracy
        </div>
        <div className="flex items-center gap-1.5">
          <span className="calendar-absence inline-block h-3 w-6 rounded-sm border border-border" />
          nieobecność
        </div>
      </div>
    </details>
  );
}
