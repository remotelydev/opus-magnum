import { ChevronRightIcon } from "@heroicons/react/20/solid";
import { useMemo } from "react";
import type { Appointment, ScheduleBlock, Site, Staff } from "../lib/api.ts";
import { staffColor } from "../lib/columns.ts";
import { compactAxis, compactDayLabel, compactWeek, type CompactRow, type Span } from "../lib/compact.ts";
import { siteColor, siteName } from "../lib/sites.ts";
import { todayInClinic } from "../lib/time.ts";

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(" ");
const visitWord = (n: number) => (n === 1 ? "wizyta" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "wizyty" : "wizyt");

/**
 * "Kompaktowy": the ticked people's week, one line each per day: their hours, where they work, and a
 * thin bar of the day with the work hours lightly tinted and booked visits filled in. Made for a
 * phone, where the day's columns do not fit. A day's heading opens that day; a person, their week.
 */
export function CompactView({
  monday,
  people,
  sites,
  allSites,
  schedules,
  appointments,
  loaded,
  error,
  onOpenDay,
  onOpenWeek,
  onPickPeople,
}: {
  monday: string;
  /** The ticked people, in column order. */
  people: Staff[];
  sites: Site[];
  /** "Wszystkie" is on: each line says which clinic. */
  allSites: boolean;
  schedules: ScheduleBlock[];
  appointments: Appointment[];
  loaded: boolean;
  error: string | null;
  onOpenDay: (date: string) => void;
  onOpenWeek: (staffId: number) => void;
  onPickPeople: () => void;
}) {
  const today = todayInClinic();
  const days = useMemo(
    () => compactWeek(monday, people.map((p) => p.id), schedules, appointments),
    [monday, people, schedules, appointments],
  );
  const axis = compactAxis(days);
  const byId = new Map(people.map((p) => [p.id, p]));
  const hours: number[] = [];
  for (let h = Math.ceil(axis.from / 60); h <= axis.to / 60; h += 2) hours.push(h);
  const pos = (m: number) => `${((m - axis.from) / (axis.to - axis.from)) * 100}%`;
  const width = (s: Span) => `${((Math.min(s.to, axis.to) - Math.max(s.from, axis.from)) / (axis.to - axis.from)) * 100}%`;

  if (!people.length) {
    return (
      <div className="flex-1 p-6 text-sm text-muted-foreground">
        Nikt nie jest zaznaczony.{" "}
        <button type="button" className="text-primary underline" onClick={onPickPeople}>
          Wybierz pracowników
        </button>
      </div>
    );
  }

  const row = (r: CompactRow) => {
    const s = byId.get(r.staffId)!;
    const color = staffColor(s);
    const sitesOfDay = [...new Set(r.work.map((w) => w.siteId))];
    return (
      <li key={r.staffId}>
        <button
          type="button"
          onClick={() => onOpenWeek(r.staffId)}
          className="block w-full px-3 py-1.5 text-left hover:bg-muted pointer-coarse:py-2 sm:px-4"
          title={`Tydzień: ${s.name}`}
        >
          <span className="flex items-baseline gap-2 text-sm">
            <span className="size-2.5 shrink-0 self-center rounded-full" style={{ background: color }} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{s.name}</span>
            {allSites &&
              sitesOfDay.map((id) => (
                <span key={id} className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                  <span className="size-1.5 rounded-full" style={{ background: siteColor(id) }} aria-hidden="true" />
                  {siteName(sites, id)}
                </span>
              ))}
            <span className="shrink-0 tabular-nums text-xs">
              {r.hours || <span className="text-muted-foreground">poza grafikiem</span>}
            </span>
          </span>
          <span className="mt-1 flex items-center gap-2">
            <span className="relative block h-2.5 flex-1 overflow-hidden rounded-sm bg-muted" aria-hidden="true">
              {r.absent && (
                <span className="absolute inset-0 bg-[repeating-linear-gradient(45deg,transparent,transparent_3px,var(--dp-muted-foreground)_3px,var(--dp-muted-foreground)_5px)] opacity-40" />
              )}
              {r.work.map((w, i) => (
                <span
                  key={`w${i}`}
                  className="absolute inset-y-0"
                  style={{ left: pos(Math.max(w.from, axis.from)), width: width(w), background: color, opacity: 0.28 }}
                />
              ))}
              {r.visits.map((v, i) => (
                <span
                  key={`v${i}`}
                  className="absolute inset-y-0 border-r border-surface"
                  style={{ left: pos(Math.max(v.from, axis.from)), width: width(v), background: color }}
                />
              ))}
            </span>
            <span className="w-16 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">
              {r.absent && !r.work.length ? (
                "nieobecność"
              ) : (
                <>
                  {r.visits.length} {visitWord(r.visits.length)}
                </>
              )}
            </span>
          </span>
          <span className="sr-only">
            {r.absent ? "Nieobecność. " : ""}
            {r.booked !== null ? `Zajęte ${Math.round(r.booked * 100)}% godzin.` : ""}
          </span>
        </button>
      </li>
    );
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-20 md:pb-4" data-testid="compact-view">
      <div className="mx-auto max-w-3xl">
        {/* The hours of the bars, once at the top; the same scale on every line. */}
        <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-surface/95 px-3 py-1 backdrop-blur sm:px-4">
          <div className="relative h-4 flex-1 text-[10px] text-muted-foreground tabular-nums" aria-hidden="true">
            {hours.map((h) => (
              <span key={h} className="absolute -translate-x-1/2 first:translate-x-0" style={{ left: pos(h * 60) }}>
                {h}
              </span>
            ))}
          </div>
          <span className="w-16 shrink-0 text-right text-[10px] text-muted-foreground">
            <span className="mr-1 inline-block size-2 rounded-sm bg-foreground/30 align-middle" /> grafik
            <br />
            <span className="mr-1 inline-block size-2 rounded-sm bg-foreground align-middle" /> wizyty
          </span>
        </div>
        {error && <p className="px-4 py-2 text-sm text-destructive">{error}</p>}
        {!loaded && !error && <p className="px-4 py-3 text-sm text-muted-foreground">Ładowanie…</p>}
        {loaded &&
          days.map((d) => {
            const visits = d.rows.reduce((n, r) => n + r.visits.length, 0);
            return (
              <section
                key={d.date}
                className={cx("border-b border-border", d.date === today && "bg-primary-soft/30")}
                aria-label={compactDayLabel(d.date)}
              >
                <button
                  type="button"
                  onClick={() => onOpenDay(d.date)}
                  className="flex w-full items-center gap-2 px-3 pt-2.5 pb-1 text-left hover:text-primary sm:px-4"
                  title="Otwórz ten dzień"
                >
                  <span className={cx("text-sm font-semibold", d.date === today && "text-primary")}>
                    {compactDayLabel(d.date)}
                    {d.date === today && <span className="ml-1.5 text-xs font-normal">dziś</span>}
                  </span>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {d.rows.length ? `${visits} ${visitWord(visits)}` : ""}
                  </span>
                  <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                </button>
                {d.rows.length > 0 ? (
                  <ul>{d.rows.map(row)}</ul>
                ) : (
                  <p className="px-3 pb-2 text-xs text-muted-foreground sm:px-4">Nikt z zaznaczonych nie pracuje.</p>
                )}
                {d.off.length > 0 && d.rows.length > 0 && (
                  <p className="px-3 pb-2 text-[11px] text-muted-foreground sm:px-4">
                    Wolne: {d.off.map((id) => byId.get(id)?.name).join(", ")}
                  </p>
                )}
              </section>
            );
          })}
      </div>
    </div>
  );
}
