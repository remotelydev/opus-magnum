import { CalendarDaysIcon, ChevronLeftIcon, ChevronRightIcon } from "@heroicons/react/20/solid";
import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { useEffect, useRef, useState } from "react";
import {
  currentPeriod,
  describePeriod,
  formatDate,
  parseDate,
  periodRange,
  stepPeriod,
  switchUnit,
  UNIT_LABEL,
  type Period,
  type Unit,
} from "../lib/reports.ts";

/**
 * The statistics period: a day, week, month, year or any range; dates typed by hand (or picked from
 * the calendar), and ‹ › to step to the previous or next period of the same length.
 */
export function PeriodPicker({ period, today, onChange }: { period: Period; today: string; onChange: (p: Period) => void }) {
  const { from, to } = periodRange(period, today);
  const next = stepPeriod(period, 1);
  // Nothing to count after today: no stepping to a period that only starts later.
  const canNext = periodRange(next, today).from <= today;
  const step = (by: -1 | 1) => (by === 1 && !canNext ? undefined : onChange(stepPeriod(period, by)));
  const unitName = period.unit === "range" ? "okres" : UNIT_LABEL[period.unit].toLowerCase();
  const prevLabel = `Poprzedni ${unitName}`;
  const isCurrent = from <= today && today <= to;

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">
      <div className="flex overflow-hidden rounded-md border border-input" role="group" aria-label="Długość okresu">
        {(Object.keys(UNIT_LABEL) as Unit[]).map((u) => (
          <button
            key={u}
            aria-pressed={period.unit === u}
            onClick={() => period.unit !== u && onChange(switchUnit(period, u, today))}
            className={`px-2.5 py-1 pointer-coarse:py-2 ${period.unit === u ? "bg-primary text-primary-foreground" : "bg-surface hover:bg-muted"}`}
          >
            {UNIT_LABEL[u]}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-1">
        <Button variant="outline" size="icon" aria-label={prevLabel} title={`${prevLabel} (strzałka w dół w polu daty)`} onClick={() => step(-1)}>
          <ChevronLeftIcon />
        </Button>
        {period.unit === "range" ? (
          <>
            <DateField label="Od" value={period.from} today={today} onStep={step} onCommit={(d) => onChange({ unit: "range", from: d, to: d > period.to ? d : period.to })} />
            –
            <DateField label="Do" value={period.to} today={today} onStep={step} onCommit={(d) => onChange({ unit: "range", from: d < period.from ? d : period.from, to: d })} />
          </>
        ) : (
          <DateField
            label={period.unit === "day" ? "Dzień" : `Data w ${period.unit === "week" ? "tygodniu" : period.unit === "month" ? "miesiącu" : "roku"}`}
            value={period.anchor}
            today={today}
            onStep={step}
            onCommit={(d) => onChange({ unit: period.unit, anchor: d })}
          />
        )}
        <Button
          variant="outline"
          size="icon"
          aria-label={`Następny ${unitName}`}
          title={canNext ? `Następny ${unitName} (strzałka w górę w polu daty)` : "Dalej jest już przyszłość"}
          disabled={!canNext}
          onClick={() => step(1)}
        >
          <ChevronRightIcon />
        </Button>
        {!isCurrent && (
          <Button variant="outline" size="sm" onClick={() => onChange(currentPeriod(period, today))}>
            Dziś
          </Button>
        )}
      </div>
      <span className="text-muted-foreground" aria-live="polite">
        {describePeriod(period, today)}
        {period.unit !== "day" && period.unit !== "week" && ` (${from === to ? formatDate(from) : `${formatDate(from)} – ${formatDate(to)}`})`}
      </span>
    </div>
  );
}

/**
 * A date written by hand (5.12, 05.12.2026, 2026-12-05…), taken on Enter or when leaving the field;
 * Escape brings back the date in force. Arrow up and down step the whole period. The calendar button
 * opens the browser's date picker for those who prefer clicking.
 */
function DateField({
  label,
  value,
  today,
  onCommit,
  onStep,
}: {
  label: string;
  value: string;
  today: string;
  onCommit: (date: string) => void;
  onStep: (by: -1 | 1) => void;
}) {
  const [text, setText] = useState(formatDate(value));
  const [bad, setBad] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setText(formatDate(value));
    setBad(false);
  }, [value]);
  const commit = () => {
    const date = parseDate(text, today);
    if (!date) return setBad(text.trim() !== "" && text !== formatDate(value));
    setBad(false);
    setText(formatDate(date));
    if (date !== value) onCommit(date);
  };
  return (
    <span className="relative flex items-center">
      <input
        aria-label={label}
        title={bad ? "Nie rozumiem tej daty. Wpisz np. 5.12.2026 albo 5.12" : `${label}: wpisz np. 5.12.2026 albo 5.12`}
        aria-invalid={bad || undefined}
        inputMode="numeric"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") {
            setText(formatDate(value));
            setBad(false);
          } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            onStep(e.key === "ArrowUp" ? 1 : -1);
          }
        }}
        className={`h-7 w-[7.5rem] rounded-md border bg-surface pr-7 pl-2 tabular-nums pointer-coarse:h-9 ${bad ? "border-destructive outline-destructive" : "border-input"}`}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={`${label}: kalendarz`}
        onClick={() => picker.current?.showPicker?.()}
        className="absolute right-1 text-muted-foreground hover:text-foreground"
      >
        <CalendarDaysIcon className="size-4" />
      </button>
      <input
        ref={picker}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        value={value}
        onChange={(e) => e.target.value && e.target.value !== value && onCommit(e.target.value)}
        className="pointer-events-none absolute right-0 bottom-0 h-0 w-0 opacity-0"
      />
    </span>
  );
}
