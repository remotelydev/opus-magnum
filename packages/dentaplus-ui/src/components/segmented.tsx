import { cx } from "../lib/cx.ts";

/** The track of a switch between a few views ("Dzień" / "Tydzień", the clinics). Put `segment(on)` on each button inside. */
export const SEGMENTED = "inline-flex w-fit flex-wrap gap-0.5 rounded-md bg-muted p-0.5 ring-1 ring-inset ring-border";

/** One option: the chosen one is a raised tab, the rest stay quiet. Instant, since these are used all day. */
export const segment = (on: boolean) =>
  cx(
    "flex h-7 items-center gap-1.5 rounded-[0.4rem] px-3 text-[13px] whitespace-nowrap max-sm:px-2 pointer-coarse:h-9",
    on
      ? "bg-surface font-semibold text-foreground shadow-sm dark:bg-border"
      : "font-medium text-muted-foreground hover:text-foreground",
  );
