import { useEffect, useState } from "react";
import { SMS_TEXT_INFO } from "../../../src/sms-texts.ts";
import { api, type SmsLogEntry } from "../lib/api.ts";

const whenFmt = new Intl.DateTimeFormat("pl-PL", {
  timeZone: "Europe/Warsaw",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const visitFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const OUTCOME: Record<NonNullable<SmsLogEntry["outcome"]>, string> = {
  confirmed: "potwierdził wizytę",
  cancelled: "odwołał wizytę",
  unclear: "niejasna odpowiedź",
  unmatched: "bez wizyty",
};

/**
 * "Łączność": texts sent to patients and their answers, newest first. With `patientId`, one patient's;
 * otherwise everyone's from the last 30 days, with the patient's name.
 */
export function SmsLog({ patientId, onOpenPatient }: { patientId?: number; onOpenPatient?: (id: number) => void }) {
  const [entries, setEntries] = useState<SmsLogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .smsLog(patientId)
      .then(setEntries)
      .catch((e: Error) => setError(e.message));
  }, [patientId]);

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!entries) return <p className="text-sm text-muted-foreground">Ładowanie…</p>;
  if (!entries.length) return <p className="text-sm text-muted-foreground">Brak SMS-ów.</p>;

  return (
    <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
      {entries.map((m) => {
        const out = m.direction === "out";
        return (
          <li key={`${m.direction}-${m.id}`} className="space-y-0.5 px-3 py-2 text-sm sm:px-4">
            <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
              <span className={out ? "font-medium text-foreground" : "font-medium text-sky-700 dark:text-sky-400"}>
                {out ? "→ do pacjenta" : "← od pacjenta"}
              </span>
              <span className="tabular-nums">{whenFmt.format(new Date(m.at))}</span>
              <span>{m.phone}</span>
              {!patientId && m.patientName && (
                <>
                  ·{" "}
                  {onOpenPatient && m.patientId ? (
                    <button type="button" className="hover:underline" onClick={() => onOpenPatient(m.patientId!)}>
                      {m.patientName}
                    </button>
                  ) : (
                    <span>{m.patientName}</span>
                  )}
                </>
              )}
              {out && m.kind && <span>· {SMS_TEXT_INFO[m.kind]?.label ?? m.kind}</span>}
              {out && m.userName && <span>· wysłane przez: {m.userName}</span>}
              {!out && m.outcome && <span>· {OUTCOME[m.outcome]}</span>}
              {m.startsAt && <span>· wizyta {visitFmt.format(new Date(m.startsAt))}</span>}
            </div>
            <div className={`whitespace-pre-line break-words ${out && m.sent === false ? "text-muted-foreground line-through" : ""}`}>{m.body}</div>
            {out && m.sent === false && <div className="text-xs text-destructive">Nie wysłano: {m.reason ?? "błąd bramki"}</div>}
          </li>
        );
      })}
    </ul>
  );
}
