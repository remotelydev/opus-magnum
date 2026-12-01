import type { VisitHistoryData } from "../lib/api.ts";
import { author, describeChange, formatStamp, headline } from "../lib/visit-history.ts";

/**
 * A visit's story, oldest first, as reception tells it to a patient: booked when and by whom, then every
 * move (old and new term), change of doctor, clinic or status, with who and when. Versum's part is marked.
 */
export function AppointmentHistory({ history }: { history: VisitHistoryData }) {
  if (!history.events.length) return <p className="text-xs text-muted-foreground">Brak wpisów.</p>;
  return (
    <ol className="space-y-2 border-l border-border pl-3 text-xs">
      {history.events.map((e, i) => (
        <li key={i} className="relative">
          <span aria-hidden className="absolute top-1.5 -left-[15.5px] size-2 rounded-full bg-border" />
          <p>
            <span className="font-medium">{headline(e)}</span>
            {e.via === "versum" && (
              <span className="ml-1.5 rounded bg-muted px-1 py-px text-[10px] text-muted-foreground">Versum</span>
            )}
          </p>
          <p className="text-muted-foreground">
            {formatStamp(e.at)} · {author(e)}
          </p>
          {e.changes.length > 0 && (
            <ul className="mt-0.5">
              {e.changes.map((c, j) => (
                <li key={j}>{describeChange(c)}</li>
              ))}
            </ul>
          )}
          {e.note && e.kind === "changed" && <p className="text-muted-foreground">{e.note}</p>}
        </li>
      ))}
    </ol>
  );
}

/** "Umówiona 28.02.2025, 10:15 · Ewa Nowak": the first line of the visit's details. */
export function createdLine(history: VisitHistoryData): string | null {
  if (!history.createdAt) return null;
  const who = history.createdBy ?? (history.createdVia === "bot" ? "bot" : null);
  const where = history.createdVia === "versum" ? " w Versum" : "";
  return `Umówiona${where} ${formatStamp(history.createdAt)}${who ? ` · ${who}` : ""}`;
}
