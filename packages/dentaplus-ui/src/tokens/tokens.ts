// DentaPlus+ design tokens: the single source of truth.
// `pnpm --filter @opus-magnum/dentaplus-ui tokens` writes tokens.css from this file;
// a test fails if the committed CSS is out of date.

export type Theme = "light" | "dark";
type Pair = Record<Theme, string>;

/** Raw palette. Components never use these directly, only the semantic tokens below. */
export const palette = {
  teal50: "oklch(0.968 0.018 184)",
  teal100: "oklch(0.935 0.038 184)",
  teal500: "oklch(0.735 0.112 182)",
  teal600: "oklch(0.488 0.088 188)",
  teal700: "oklch(0.41 0.074 190)",
  teal900: "oklch(0.315 0.045 192)",
  mist50: "oklch(0.962 0.007 190)",
  mist100: "oklch(0.968 0.006 190)",
  mist200: "oklch(0.914 0.009 195)",
  mist300: "oklch(0.855 0.013 195)",
  mist400: "oklch(0.72 0.018 198)",
  mist500: "oklch(0.505 0.022 202)",
  mist700: "oklch(0.36 0.022 204)",
  mist800: "oklch(0.285 0.019 205)",
  mist900: "oklch(0.225 0.018 206)",
  mist950: "oklch(0.175 0.016 207)",
  pine: "oklch(0.285 0.047 194)",
  pineDeep: "oklch(0.225 0.034 200)",
  red500: "oklch(0.665 0.19 24)",
  red600: "oklch(0.555 0.2 25)",
  amber100: "oklch(0.955 0.052 84)",
  amber600: "oklch(0.655 0.15 58)",
  amber900: "oklch(0.38 0.085 55)",
  sky100: "oklch(0.945 0.03 238)",
  sky600: "oklch(0.565 0.125 243)",
  sky950: "oklch(0.3 0.06 245)",
  green100: "oklch(0.948 0.045 158)",
  green600: "oklch(0.575 0.12 160)",
  green950: "oklch(0.29 0.052 168)",
  violet100: "oklch(0.94 0.032 298)",
  violet600: "oklch(0.53 0.2 294)",
  violet950: "oklch(0.31 0.1 292)",
} as const;

const p = palette;

/** Semantic colours, by theme. Name -> CSS variable `--dp-<name>` and Tailwind colour `<name>`. */
export const color: Record<string, Pair> = {
  background: { light: p.mist50, dark: p.mist950 },
  surface: { light: "oklch(1 0 0)", dark: p.mist900 },
  foreground: { light: "oklch(0.215 0.022 204)", dark: p.mist100 },
  muted: { light: p.mist100, dark: p.mist800 },
  "muted-foreground": { light: p.mist500, dark: p.mist400 },
  border: { light: p.mist200, dark: p.mist700 },
  input: { light: p.mist300, dark: p.mist700 },
  ring: { light: "oklch(0.58 0.1 186)", dark: p.teal500 },
  primary: { light: p.teal600, dark: p.teal500 },
  "primary-foreground": { light: "oklch(1 0 0)", dark: p.mist950 },
  "primary-soft": { light: p.teal50, dark: p.teal900 },
  // The brand surface behind the sign-in screen: the same deep pine in both themes.
  brand: { light: p.pine, dark: p.pineDeep },
  "brand-foreground": { light: "oklch(0.965 0.014 184)", dark: "oklch(0.94 0.014 184)" },
  "brand-accent": { light: "oklch(0.84 0.13 178)", dark: "oklch(0.84 0.13 178)" },
  destructive: { light: p.red600, dark: p.red500 },
  "destructive-foreground": { light: "oklch(1 0 0)", dark: "oklch(1 0 0)" },
  warning: { light: p.amber600, dark: p.amber600 },
  // Calendar: off-hours background and working-hours background.
  "calendar-off": { light: p.mist100, dark: p.mist950 },
  "calendar-on": { light: "oklch(1 0 0)", dark: p.mist900 },
  // Appointment statuses: background, accent (left border), text.
  // "Do potwierdzenia": put in by the reception bot, waiting for reception. Almost white with a dashed sky edge.
  "status-tentative": { light: "oklch(1 0 0)", dark: p.mist900 },
  "status-tentative-accent": { light: p.sky600, dark: p.sky600 },
  "status-tentative-foreground": { light: p.sky950, dark: p.sky100 },
  "status-booked": { light: p.sky100, dark: p.sky950 },
  "status-booked-accent": { light: p.sky600, dark: p.sky600 },
  "status-booked-foreground": { light: p.sky950, dark: p.sky100 },
  "status-confirmed": { light: p.green100, dark: p.green950 },
  "status-confirmed-accent": { light: p.green600, dark: p.green600 },
  "status-confirmed-foreground": { light: p.green950, dark: p.green100 },
  // "Obecny": the patient is in the clinic. Violet, so it stands out from booked, confirmed and done.
  "status-arrived": { light: p.violet100, dark: p.violet950 },
  "status-arrived-accent": { light: p.violet600, dark: p.violet600 },
  "status-arrived-foreground": { light: p.violet950, dark: p.violet100 },
  "status-done": { light: p.mist100, dark: p.mist800 },
  "status-done-accent": { light: p.mist500, dark: p.mist500 },
  "status-done-foreground": { light: p.mist700, dark: p.mist300 },
  "status-no-show": { light: p.amber100, dark: p.amber900 },
  "status-no-show-accent": { light: p.amber600, dark: p.amber600 },
  "status-no-show-foreground": { light: p.amber900, dark: p.amber100 },
  "status-cancelled": { light: "transparent", dark: "transparent" },
  "status-cancelled-accent": { light: p.mist400, dark: p.mist500 },
  "status-cancelled-foreground": { light: p.mist500, dark: p.mist400 },
};

export const radius = { sm: "0.375rem", md: "0.5rem", lg: "0.75rem", xl: "1rem" } as const;

export const font = {
  sans: '"Figtree Variable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  mono: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
} as const;

/** Calendar geometry shared by the day and week views. */
export const calendar = {
  pxPerMinute: 1.6,
  slotMinutes: 15,
  dayStartMinutes: 7 * 60,
  dayEndMinutes: 21 * 60,
  columnMinWidth: "10rem",
} as const;

export type AppointmentStatusToken = "tentative" | "booked" | "confirmed" | "arrived" | "done" | "no_show" | "cancelled";

/** Token name prefix for an appointment status (`no_show` -> `status-no-show`). */
export const statusToken = (status: AppointmentStatusToken) => `status-${status.replace("_", "-")}`;
