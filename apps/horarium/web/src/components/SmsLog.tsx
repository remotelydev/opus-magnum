import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { SMS_TEXT_INFO, SMS_TEXT_MAX, smsLength } from "../../../src/sms-texts.ts";
import { api, type Site, type SmsLogEntry } from "../lib/api.ts";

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
export function SmsLog({
  patientId,
  onOpenPatient,
  canSend = false,
  sites = [],
  siteId,
}: {
  patientId?: number;
  onOpenPatient?: (id: number) => void;
  /** Show the box for a text of one's own wording (patient card, reception and admins). */
  canSend?: boolean;
  /** The clinics a text can go out of ("Wyślij z"), each from its own SIM card. */
  sites?: Site[];
  /** The clinic picked at first: the visit's, or the one chosen in the calendar. */
  siteId?: string;
}) {
  const [entries, setEntries] = useState<SmsLogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api
      .smsLog(patientId)
      .then(setEntries)
      .catch((e: Error) => setError(e.message));
  }, [patientId]);
  useEffect(load, [load]);
  // A text still on its way shows its result without reopening the list.
  const sending = entries?.some((m) => m.sending && Date.now() - Date.parse(m.at) < 600_000) ?? false;
  useEffect(() => {
    if (!sending) return;
    const timer = setInterval(load, 5_000);
    return () => clearInterval(timer);
  }, [sending, load]);

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!entries) return <p className="text-sm text-muted-foreground">Ładowanie…</p>;

  return (
    <div className="space-y-3">
      {canSend && patientId && <SendSms patientId={patientId} onSent={load} sites={sites} siteId={siteId} />}
      {entries.length ? <Entries entries={entries} patientId={patientId} onOpenPatient={onOpenPatient} /> : <p className="text-sm text-muted-foreground">Brak SMS-ów.</p>}
    </div>
  );
}

const smsWord = (n: number) => (n === 1 ? "SMS" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "SMS-y" : "SMS-ów");

/** A text of reception's own wording, e.g. "Lekarz jest chory, prosimy o kontakt w sprawie nowego terminu". */
function SendSms({ patientId, onSent, sites, siteId }: { patientId: number; onSent: () => void; sites: Site[]; siteId?: string }) {
  const [text, setText] = useState("");
  // "" = the clinic of the patient's next (else last) visit, chosen by the server.
  const [from, setFrom] = useState(siteId && sites.some((s) => s.id === siteId) ? siteId : "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const len = smsLength(text.trim());
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    try {
      const r = await api.sendPatientSms(patientId, text, from || undefined);
      setText("");
      setMessage({ ok: true, text: r.sending ? `SMS na ${r.phone} jest wysyłany.` : `Wysłano na ${r.phone}.` });
      onSent();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
      onSent();
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={send} className="space-y-1.5">
      <label htmlFor={`sms-${patientId}`} className="text-sm font-medium">
        Wyślij SMS do pacjenta
      </label>
      <textarea
        id={`sms-${patientId}`}
        rows={3}
        maxLength={SMS_TEXT_MAX}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setMessage(null);
        }}
        placeholder="np. DentaPlus+: z powodu choroby lekarza prosimy o kontakt w sprawie nowego terminu wizyty."
        className="w-full rounded-md border border-input bg-surface px-3 py-2 text-sm shadow-xs"
      />
      <div className="flex flex-wrap items-center gap-3">
        {sites.length > 1 && (
          <label className="flex items-center gap-1.5 text-sm">
            <span className="text-muted-foreground">Wyślij z numeru:</span>
            <select value={from} onChange={(e) => setFrom(e.target.value)} className="rounded-md border border-input bg-surface px-2 py-1 text-sm">
              <option value="">placówki najbliższej wizyty</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <Button type="submit" size="sm" disabled={busy || !text.trim()}>
          {busy ? "Wysyłanie…" : "Wyślij SMS"}
        </Button>
        <span className="text-xs text-muted-foreground">
          {len.chars} znaków · {len.parts} {smsWord(len.parts)}
          {len.unicode && len.chars > 0 ? " (polskie znaki: 70 na SMS)" : ""}
        </span>
        {message && <span className={`text-sm ${message.ok ? "text-muted-foreground" : "text-destructive"}`}>{message.text}</span>}
      </div>
    </form>
  );
}

function Entries({ entries, patientId, onOpenPatient }: { entries: SmsLogEntry[]; patientId?: number; onOpenPatient?: (id: number) => void }) {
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
              {out && m.kind && <span>· {m.kind === "custom" ? "własna treść" : (SMS_TEXT_INFO[m.kind]?.label ?? m.kind)}</span>}
              {out && m.userName && <span>· wysłane przez: {m.userName}</span>}
              {!out && m.outcome && <span>· {OUTCOME[m.outcome]}</span>}
              {m.startsAt && <span>· wizyta {visitFmt.format(new Date(m.startsAt))}</span>}
            </div>
            <div className={`whitespace-pre-line break-words ${out && m.sent === false && !m.sending ? "text-muted-foreground line-through" : ""}`}>{m.body}</div>
            {m.sending && <div className="text-xs text-muted-foreground">Wysyłanie…</div>}
            {out && m.sent === false && !m.sending && <div className="text-xs text-destructive">Nie wysłano: {m.reason ?? "błąd bramki"}</div>}
          </li>
        );
      })}
    </ul>
  );
}
