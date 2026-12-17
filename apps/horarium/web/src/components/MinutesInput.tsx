import { Input } from "@opus-magnum/dentaplus-ui/components/field";
import type { KeyboardEvent } from "react";
import { stepHhmm, stepMinutes } from "../lib/resize.ts";

const STEP_BUTTON =
  "h-9 w-9 shrink-0 rounded-md border border-input bg-surface text-base leading-none text-foreground hover:bg-muted disabled:opacity-50";

interface Props {
  id?: string;
  value: number;
  onChange: (minutes: number) => void;
  min?: number;
  "aria-label"?: string;
}

/**
 * "Czas (min)": − and + change the length by a quarter hour (30 → 45 → 60), and so do the arrow keys, as
 * reception asked: the browser's own spinner went by 5 and took many clicks. Any number can still be typed.
 */
export function MinutesInput({ id, value, onChange, min = 5, "aria-label": ariaLabel }: Props) {
  const step = (direction: 1 | -1) => onChange(stepMinutes(value, direction, min));
  return (
    <div className="flex items-center gap-1" data-testid="minutes-input">
      <button type="button" className={STEP_BUTTON} onClick={() => step(-1)} disabled={value <= min} aria-label="15 minut krócej">
        −
      </button>
      <Input
        id={id}
        className="min-w-0 text-center"
        inputMode="numeric"
        value={Number.isFinite(value) && value > 0 ? String(value) : ""}
        onChange={(e) => onChange(Number(e.target.value.replace(/\D/g, "")))}
        onKeyDown={(e) => {
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
          e.preventDefault();
          step(e.key === "ArrowUp" ? 1 : -1);
        }}
        aria-label={ariaLabel}
      />
      <button type="button" className={STEP_BUTTON} onClick={() => step(1)} aria-label="15 minut dłużej">
        +
      </button>
    </div>
  );
}

/** Arrow keys in an hour field ("Godzina"): a quarter hour up or down. */
export const hourKeys = (value: string, onChange: (text: string) => void) => ({
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    onChange(stepHhmm(value, e.key === "ArrowUp" ? 1 : -1));
  },
});
