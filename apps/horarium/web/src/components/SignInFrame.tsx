import type { FormEvent, ReactNode } from "react";
import { useState } from "react";
import { DAY_END_MIN, DAY_START_MIN, formatMinutes, toClinicTime } from "../lib/time.ts";
import { ThemeToggle } from "./ThemeToggle.tsx";

/**
 * Every screen before the app itself: signing in, the code, a new account. The form on one side; on a wide
 * screen the dial of hours the app is named after on the other.
 */
export function SignInFrame({ children, onSubmit, wide }: { children: ReactNode; onSubmit?: (e: FormEvent<HTMLFormElement>) => void; wide?: boolean }) {
  return (
    <main className="relative flex h-full bg-surface">
      <div className="relative hidden flex-1 items-center justify-center overflow-hidden bg-brand p-12 text-brand-foreground lg:flex print:hidden">
        <HoursDial />
      </div>
      <div className="relative flex min-w-0 flex-1 overflow-auto p-6 lg:max-w-[36rem]">
        <ThemeToggle className="absolute top-4 right-4 text-muted-foreground print:hidden" />
        <form
          onSubmit={onSubmit ?? ((e) => e.preventDefault())}
          /* On phones and tablets it stays at the top: centred, it moved every time the keyboard opened or closed,
             and on iPhone a tap on "Zaloguj" then missed the button. */
          className={`m-auto w-full pointer-coarse:mt-10 ${wide ? "max-w-sm" : "max-w-xs"} space-y-5`}
        >
          <div>
            <h1 className="text-[1.75rem] leading-tight font-semibold tracking-tight">Horarium</h1>
            <p className="text-sm text-muted-foreground">DentaPlus+</p>
          </div>
          {children}
        </form>
      </div>
    </main>
  );
}

const DAY = 24 * 60;
/** A point on the dial: midnight at the bottom, noon at the top, as the sun goes. */
const at = (minutes: number, r: number) => {
  const angle = (minutes / DAY) * 2 * Math.PI + Math.PI;
  return [Math.sin(angle) * r, -Math.cos(angle) * r] as const;
};

/** The day as a ring of quarter hours: the calendar's hours stand out, the current time is the lit hand. */
function HoursDial() {
  const [now] = useState(() => toClinicTime(new Date()).minutes);
  const [handX, handY] = at(now, 176);
  const [dotX, dotY] = at(now, 128);
  return (
    <svg viewBox="-220 -220 440 440" className="signin-dial w-full max-w-[30rem]" aria-hidden="true">
      {Array.from({ length: 96 }, (_, i) => {
        const m = i * 15;
        const hour = m % 60 === 0;
        const open = m >= DAY_START_MIN && m <= DAY_END_MIN;
        const [x1, y1] = at(m, 176);
        const [x2, y2] = at(m, hour ? 156 : 166);
        return (
          <line
            key={m}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke="currentColor"
            strokeWidth={hour ? 2.5 : 1.5}
            strokeLinecap="round"
            opacity={open ? (hour ? 0.95 : 0.5) : 0.2}
          />
        );
      })}
      {[0, 6, 12, 18].map((h) => {
        const [x, y] = at(h * 60, 200);
        return (
          <text key={h} x={x} y={y} fill="currentColor" opacity="0.6" fontSize="15" fontWeight="500" textAnchor="middle" dominantBaseline="central">
            {h}
          </text>
        );
      })}
      <line x1={dotX} y1={dotY} x2={handX} y2={handY} stroke="var(--dp-brand-accent)" strokeWidth="4" strokeLinecap="round" />
      <text fill="currentColor" fontSize="76" fontWeight="500" letterSpacing="-2.5" textAnchor="middle" dominantBaseline="central" style={{ fontVariantNumeric: "tabular-nums" }}>
        {formatMinutes(now)}
      </text>
    </svg>
  );
}
