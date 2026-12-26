import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input, Label, Select } from "@opus-magnum/dentaplus-ui/components/field";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { poll } from "../lib/poll.ts";
import { useRemembered, useRestoredScroll } from "../lib/view-memory.ts";
import { renderSmsText, smsLength, type SmsTextKey } from "../../../src/sms-texts.ts";
import { api, SMS_REMINDER_LABEL, type Site, type SmsReminderSettings, type SmsRemindersOverview, type SmsTextEntry } from "../lib/api.ts";
import { toClinicTime } from "../lib/time.ts";
import { useRequestsChanged } from "../lib/visit-changes.ts";
import { TimeInput } from "./SizedInput.tsx";
import { SmsLog } from "./SmsLog.tsx";

const whenFmt = new Intl.DateTimeFormat("pl-PL", {
  timeZone: "Europe/Warsaw",
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const when = (iso: string) => whenFmt.format(new Date(iso));

const OUTCOME_LABEL: Record<SmsRemindersOverview["inbox"][number]["outcome"], string> = {
  confirmed: "potwierdzenie",
  cancelled: "odwołanie",
  unclear: "niejasna",
  unmatched: "bez wizyty",
};

const TEXT_LABEL: Partial<Record<SmsRemindersOverview["failedTexts"][number]["kind"], string>> = {
  moved: "SMS o przeniesieniu wizyty",
  cancelled: "SMS o odwołaniu wizyty",
  planReminder: "SMS o kontynuacji leczenia",
  custom: "SMS o własnej treści",
};

/**
 * Reminders: reception's list of visits to call about (no answer, unclear answer, text not sent), the
 * texts patients sent, and for admins the reminder settings.
 */
export function SmsRemindersPage({
  canChangeSettings,
  sites,
  onOpenVisit,
  onOpenPatient,
  onCountChanged,
}: {
  canChangeSettings: boolean;
  /** Something was marked done: the number on "Przypomnienia SMS" in the menu goes down at once. */
  onCountChanged?: () => void;
  sites: Site[];
  onOpenVisit: (siteId: string, day: string, appointmentId: number) => void;
  onOpenPatient: (patientId: number) => void;
}) {
  const [logOpen, setLogOpen] = useRemembered("sms.logOpen", false);
  const [data, setData] = useState<SmsRemindersOverview | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  useRestoredScroll(scroller, "sms", data !== null);
  const [error, setError] = useState<string | null>(null);
  // The lists could not be refreshed, so what is shown may be old. Gone with the next refresh that works.
  const [stale, setStale] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .smsReminders()
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);
  // New answers and unanswered reminders arrive while the page is open: refresh the lists every half
  // minute and at once after a patient's text, like the number in the menu, so reception does not have to reload. Settings and texts keep
  // their objects, so an admin's unsaved edits in those forms are not reset.
  const refresh = useCallback(
    () =>
      api
        .smsReminders()
        .then((fresh) => {
          setStale(null);
          setData((prev) => (prev ? { ...fresh, settings: prev.settings, texts: prev.texts, preview: prev.preview } : fresh));
        })
        .catch((e: Error) => setStale(e.message)),
    [],
  );
  useEffect(() => poll(refresh, 30_000), [refresh]);
  useRequestsChanged(refresh);

  const siteName = (id: string) => sites.find((s) => s.id === id)?.name ?? id;
  const open = (siteId: string, startsAt: string, id: number) => onOpenVisit(siteId, toClinicTime(startsAt).date, id);
  const done = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      load();
      onCountChanged?.();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const inbox = data?.inbox ?? [];
  const failedTexts = data?.failedTexts ?? [];
  const waiting = (data?.attention.length ?? 0) + failedTexts.length;
  const toRead = inbox.filter((m) => !m.handled && (m.outcome === "unclear" || m.outcome === "unmatched"));
  const rest = inbox.filter((m) => !toRead.includes(m));

  return (
    <div ref={scroller} data-scroll-key="sms" className="min-h-0 flex-1 overflow-auto p-3 sm:p-4 lg:px-6 lg:py-5">
      <div className="mx-auto max-w-5xl space-y-4">
        <h1 className="text-xl font-semibold tracking-tight">Przypomnienia SMS</h1>
        {(error ?? stale) && <p className="text-sm text-destructive">{error ?? stale}</p>}
        {data && (
          <>
            <Status data={data} />

            <section className="rounded-lg border border-border bg-surface">
              <h2 className="border-b border-border px-4 py-3 text-[15px] font-semibold">
                Do obsłużenia {waiting > 0 && <span className="text-muted-foreground">({waiting})</span>}
              </h2>
              {waiting === 0 ? (
                <p className="px-4 py-3 text-sm text-muted-foreground">Nic nie czeka. Tu trafiają wizyty bez odpowiedzi, z niejasną odpowiedzią i te, do których SMS nie wyszedł.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {failedTexts.map((t) => (
                    <li key={`text-${t.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm" data-testid="failed-text">
                      <button
                        type="button"
                        className="min-w-0 flex-1 text-left enabled:hover:underline"
                        disabled={!t.appointmentId && !t.patientId}
                        onClick={() => (t.appointmentId && t.siteId && t.startsAt ? open(t.siteId, t.startsAt, t.appointmentId) : t.patientId && onOpenPatient(t.patientId))}
                      >
                        <span className="font-medium">{t.patientName ?? "Pacjent"}</span>{" "}
                        <span className="text-muted-foreground">
                          · {TEXT_LABEL[t.kind] ?? "SMS"} ({when(t.at)})
                          {t.startsAt && ` · wizyta ${when(t.startsAt)}`} · {t.phone}
                        </span>
                      </button>
                      <span className={t.mayHaveGone ? "text-amber-700 dark:text-amber-400" : "text-destructive"}>
                        {t.mayHaveGone ? "Nie wiadomo, czy SMS wyszedł" : "SMS nie wyszedł"}
                        {t.reason ? `: ${t.reason}` : ""}
                      </span>
                      <Button size="sm" variant="outline" onClick={() => done(() => api.smsOutboxDone(t.id))}>
                        Obsłużone
                      </Button>
                    </li>
                  ))}
                  {data.attention.map((r) => (
                    <li key={r.reminderId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm">
                      <button type="button" className="min-w-0 flex-1 text-left hover:underline" onClick={() => open(r.siteId, r.startsAt, r.appointmentId)}>
                        <span className="font-medium">{r.patientName ?? "Pacjent"}</span>{" "}
                        <span className="text-muted-foreground">
                          · {when(r.startsAt)} · {siteName(r.siteId)} · {r.phone}
                        </span>
                      </button>
                      <span className={r.status === "failed" ? "text-destructive" : "text-amber-700 dark:text-amber-400"}>
                        {SMS_REMINDER_LABEL[r.status]}
                        {r.status === "failed" && r.reason ? `: ${r.reason}` : ""}
                      </span>
                      <Button size="sm" variant="outline" onClick={() => done(() => api.smsReminderDone(r.reminderId))}>
                        Obsłużone
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="rounded-lg border border-border bg-surface">
              <h2 className="border-b border-border px-4 py-3 text-[15px] font-semibold">Wiadomości od pacjentów (14 dni)</h2>
              {inbox.length === 0 ? (
                <p className="px-4 py-3 text-sm text-muted-foreground">Brak wiadomości.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {[...toRead, ...rest].map((m) => (
                    <li key={m.id} className={`flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-2 text-sm ${m.handled || !toRead.includes(m) ? "opacity-70" : ""}`}>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs text-muted-foreground">
                          {when(m.receivedAt)} · {m.phone}
                          {m.patientName && m.siteId && m.startsAt && m.appointmentId ? (
                            <>
                              {" · "}
                              <button type="button" className="hover:underline" onClick={() => open(m.siteId!, m.startsAt!, m.appointmentId!)}>
                                {m.patientName}, wizyta {when(m.startsAt)}
                              </button>
                            </>
                          ) : null}
                        </div>
                        <div className="whitespace-pre-wrap break-words">{m.body}</div>
                      </div>
                      <span className="text-xs text-muted-foreground">{OUTCOME_LABEL[m.outcome]}</span>
                      {toRead.includes(m) && (
                        <Button size="sm" variant="outline" onClick={() => done(() => api.smsInboxDone(m.id))}>
                          Przeczytane
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <details className="rounded-lg border border-border bg-surface" open={logOpen} onToggle={(e) => setLogOpen(e.currentTarget.open)}>
              <summary className="cursor-pointer px-4 py-2.5 text-sm font-semibold">Łączność: wszystkie SMS-y z 30 dni</summary>
              <div className="p-3 pt-0 sm:p-4 sm:pt-0">{logOpen && <SmsLog onOpenPatient={onOpenPatient} />}</div>
            </details>

            <SettingsCard settings={data.settings} preview={data.preview} canChange={canChangeSettings} onSaved={load} />

            <TextsCard texts={data.texts} noReply={data.settings.noReply} replyBy={data.settings.cancelAt} site={sites[0]?.name ?? ""} phone={sites[0]?.phone ?? ""} canChange={canChangeSettings} onSaved={load} />
          </>
        )}
      </div>
    </div>
  );
}

function Status({ data }: { data: SmsRemindersOverview }) {
  const { settings, gateway, lastWeek } = data;
  const n = (k: keyof typeof lastWeek) => lastWeek[k] ?? 0;
  const sentTotal = Object.entries(lastWeek)
    .filter(([k]) => k !== "failed" && k !== "sending")
    .reduce((sum, [, v]) => sum + (v ?? 0), 0);
  const dot = (ok: boolean) => <span className={`inline-block size-2 rounded-full ${ok ? "bg-status-confirmed-accent" : "bg-destructive"}`} aria-hidden="true" />;
  return (
    <div className="grid gap-2 text-sm sm:grid-cols-3">
      <div className="rounded-lg border border-border bg-surface px-4 py-2.5">
        <div className="flex items-center gap-2">
          {dot(settings.enabled)} Przypomnienia {settings.enabled ? (settings.testPhones.length ? "włączone (tryb testowy)" : "włączone") : "wyłączone"}
        </div>
        <div className="text-xs text-muted-foreground">
          dzień przed wizytą o {settings.remindAt}, brak odpowiedzi o {settings.cancelAt}
        </div>
      </div>
      <div className="rounded-lg border border-border bg-surface px-4 py-2.5">
        <div className="flex items-center gap-2">
          {dot(gateway.sending && gateway.receiving)} Bramka SMS
        </div>
        <div className="text-xs text-muted-foreground">
          {!gateway.sending ? "nie skonfigurowana: SMS-y nie wychodzą" : gateway.receiving ? "wysyła i odbiera odpowiedzi" : "wysyła, ale nie odbiera odpowiedzi"}
        </div>
      </div>
      <div className="rounded-lg border border-border bg-surface px-4 py-2.5">
        <div>Ostatnie 7 dni: {sentTotal} wysłanych</div>
        <div className="text-xs text-muted-foreground">
          {n("confirmed")} potwierdzonych · {n("cancelled") + n("no_reply_cancelled")} odwołanych · {n("no_reply")} bez odpowiedzi · {n("failed")} nie wyszło
        </div>
      </div>
    </div>
  );
}

function SettingsCard({
  settings,
  preview,
  canChange,
  onSaved,
}: {
  settings: SmsReminderSettings;
  preview: string;
  canChange: boolean;
  onSaved: () => void;
}) {
  const [form, setForm] = useState(settings);
  const [testText, setTestText] = useState(settings.testPhones.join(", "));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    setForm(settings);
    setTestText(settings.testPhones.join(", "));
  }, [settings]);
  const set = (patch: Partial<SmsReminderSettings>) => {
    setForm({ ...form, ...patch });
    setMessage(null);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.saveSmsReminderSettings({ ...form, testPhones: testText.split(/[,;\n]/).map((n) => n.trim()).filter(Boolean) });
      setMessage({ ok: true, text: "Zapisano." });
      onSaved();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-lg border border-border bg-surface">
      <h2 className="border-b border-border px-4 py-3 text-[15px] font-semibold">Ustawienia</h2>
      <form onSubmit={save} className="space-y-3 p-3 sm:p-4">
        <fieldset disabled={!canChange || busy} className="space-y-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            Wysyłaj przypomnienia o wizytach
          </label>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <Label htmlFor="sms-remind-at">Przypomnienie dzień przed wizytą o</Label>
              <TimeInput id="sms-remind-at" value={form.remindAt} onChange={(e) => set({ remindAt: e.target.value })} required />
            </div>
            <div>
              <Label htmlFor="sms-cancel-at">Brak odpowiedzi tego dnia o</Label>
              <TimeInput id="sms-cancel-at" value={form.cancelAt} onChange={(e) => set({ cancelAt: e.target.value })} required />
            </div>
            <div>
              <Label>Godziny wysyłki</Label>
              <div className="flex items-center gap-2">
                <TimeInput value={form.windowStart} onChange={(e) => set({ windowStart: e.target.value })} aria-label="Wysyłka od" required />
                <span className="text-muted-foreground">–</span>
                <TimeInput value={form.windowEnd} onChange={(e) => set({ windowEnd: e.target.value })} aria-label="Wysyłka do" required />
              </div>
            </div>
          </div>
          <div>
            <Label htmlFor="sms-test">Tryb testowy: tylko na te numery</Label>
            <Input
              id="sms-test"
              placeholder="np. 501 655 027 (puste = wszyscy pacjenci)"
              value={testText}
              onChange={(e) => {
                setTestText(e.target.value);
                setMessage(null);
              }}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Gdy pole nie jest puste, przypomnienia idą tylko na te numery (kilka oddziel przecinkiem). Pozostałe wizyty czekają
              nietknięte i dostaną SMS normalnie, gdy wyczyścisz pole.
            </p>
          </div>
          <div>
            <Label htmlFor="sms-noreply">Brak odpowiedzi</Label>
            <Select id="sms-noreply" value={form.noReply} onChange={(e) => set({ noReply: e.target.value as SmsReminderSettings["noReply"] })}>
              <option value="keep">Zostaw wizytę, pokaż recepcji do telefonu</option>
              <option value="cancel">Odwołaj wizytę i wyślij pacjentowi SMS</option>
            </Select>
            <p className="mt-1 text-xs text-muted-foreground">
              Dzieje się to o godzinie „Brak odpowiedzi” dzień przed wizytą. Wizyta umówiona później (np. na ten sam dzień) dostaje przypomnienie od razu, ale nie jest
              odwoływana: gdy pacjent nie odpowie, trafia na listę „Do obsłużenia” na 2 h przed wizytą. Tak samo, gdy przypomnienie wyszło mniej niż godzinę przed
              godziną „Brak odpowiedzi”.
            </p>
          </div>
        </fieldset>
        <div className="rounded-md bg-muted px-3 py-2 text-xs">
          <div className="mb-0.5 font-medium">Treść SMS-a</div>
          <div className="whitespace-pre-line">{preview}</div>
        </div>
        <p className="text-xs text-muted-foreground">
          Odpowiedź TAK potwierdza wizytę, NIE ją odwołuje (pacjent dostaje potwierdzenie SMS-em). Inne odpowiedzi trafiają tu, do recepcji. Gdy na jeden numer jest kilka wizyt, NIE nie odwołuje żadnej: recepcja dzwoni.
        </p>
        {canChange ? (
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={busy}>
              Zapisz
            </Button>
            {message && <span className={`text-sm ${message.ok ? "text-muted-foreground" : "text-destructive"}`}>{message.text}</span>}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Ustawienia zmienia administrator.</p>
        )}
      </form>
    </section>
  );
}

const smsWord = (n: number) => (n === 1 ? "SMS" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "SMS-y" : "SMS-ów");

/** The wording of every text patients get. Admins change it; reception sees it. */
function TextsCard({
  texts,
  noReply,
  replyBy,
  site,
  phone,
  canChange,
  onSaved,
}: {
  texts: SmsTextEntry[];
  noReply: SmsReminderSettings["noReply"];
  replyBy: string;
  site: string;
  phone: string;
  canChange: boolean;
  onSaved: () => void;
}) {
  const initial = () => Object.fromEntries(texts.map((t) => [t.key, t.body])) as Record<SmsTextKey, string>;
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const areas = useRef<Partial<Record<SmsTextKey, HTMLTextAreaElement | null>>>({});
  useEffect(() => setForm(initial()), [texts]); // eslint-disable-line react-hooks/exhaustive-deps

  // An example visit for the preview: tomorrow at 10:00.
  const sample = new Date();
  sample.setDate(sample.getDate() + 1);
  sample.setHours(10, 0, 0, 0);

  const set = (key: SmsTextKey, body: string) => {
    setForm((f) => ({ ...f, [key]: body }));
    setMessage(null);
  };
  const insert = (key: SmsTextKey, name: string) => {
    const el = areas.current[key];
    const body = form[key];
    const at = el ? el.selectionStart : body.length;
    const end = el ? el.selectionEnd : body.length;
    const tag = `{${name}}`;
    set(key, body.slice(0, at) + tag + body.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + tag.length, at + tag.length);
    });
  };
  const changed = texts.filter((t) => form[t.key] !== t.body);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.saveSmsTexts(Object.fromEntries(changed.map((t) => [t.key, form[t.key]])));
      setMessage({ ok: true, text: "Zapisano. Nowe SMS-y pójdą z tą treścią." });
      onSaved();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-lg border border-border bg-surface">
      <h2 className="border-b border-border px-4 py-3 text-[15px] font-semibold">Treści SMS-ów</h2>
      <form onSubmit={save} className="space-y-5 p-3 sm:p-4">
        <p className="text-xs text-muted-foreground">
          Wstawki w nawiasach klamrowych Horarium uzupełnia przy wysyłce, np. {"{data}"} to data wizyty. {"{telefon}"} to numer placówki, w której jest wizyta. Kliknij wstawkę pod polem, żeby ją dodać.
          {" {brak_potwierdzenia}"} to zdanie „Brak potwierdzenia oznacza rezygnację z wizyty.”, dodawane tylko wtedy, gdy przy braku odpowiedzi
          wizyta jest odwoływana. {"{godzina_odpowiedzi}"} to godzina „Brak odpowiedzi” z ustawień powyżej (np. {replyBy || "18:00"}). Polskie znaki skracają jeden SMS do 70 znaków; dłuższy tekst idzie w kilku częściach.
        </p>
        {texts.map((t) => {
          const body = form[t.key];
          const preview = renderSmsText(body.trim() || t.default, { startsAt: sample, site, phone, noReply, replyBy });
          const len = smsLength(preview);
          return (
            <div key={t.key} className="space-y-1.5">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <Label htmlFor={`sms-text-${t.key}`}>{t.label}</Label>
                {t.body !== t.default && <span className="text-xs text-amber-700 dark:text-amber-400">zmieniona</span>}
                <span className="text-xs text-muted-foreground">{t.when}</span>
              </div>
              <textarea
                id={`sms-text-${t.key}`}
                ref={(el) => {
                  areas.current[t.key] = el;
                }}
                rows={t.key === "reminder" ? 5 : 2}
                maxLength={640}
                readOnly={!canChange}
                value={body}
                onChange={(e) => set(t.key, e.target.value)}
                className="w-full rounded-md border border-input bg-surface px-3 py-2 text-sm shadow-xs read-only:bg-muted"
              />
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {canChange &&
                  t.vars.map((v) => (
                    <button
                      key={v}
                      type="button"
                      className="rounded border border-border px-1.5 py-0.5 font-mono hover:bg-muted"
                      onClick={() => insert(t.key, v)}
                    >
                      {`{${v}}`}
                    </button>
                  ))}
                <span className="text-muted-foreground">
                  {len.chars} znaków · {len.parts} {smsWord(len.parts)}
                </span>
                {canChange && body !== t.default && (
                  <button type="button" className="ml-auto text-muted-foreground underline hover:text-foreground" onClick={() => set(t.key, t.default)}>
                    Przywróć domyślną
                  </button>
                )}
              </div>
              <div className="rounded-md bg-muted px-3 py-2 text-xs whitespace-pre-line">{preview}</div>
            </div>
          );
        })}
        {canChange ? (
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={busy || changed.length === 0}>
              Zapisz treści
            </Button>
            {message && <span className={`text-sm ${message.ok ? "text-muted-foreground" : "text-destructive"}`}>{message.text}</span>}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Treści zmienia administrator.</p>
        )}
      </form>
    </section>
  );
}
