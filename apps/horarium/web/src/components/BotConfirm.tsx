import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input, Label } from "@opus-magnum/dentaplus-ui/components/field";
import { useState } from "react";
import { api, type Appointment, type Patient } from "../lib/api.ts";
import { PatientPicker } from "./BookingDialog.tsx";

/** "Karol Nowak" → first name and surname for a new card; a single word goes to the surname. */
export function splitCallerName(name: string): { firstName: string; lastName: string } {
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2) return { firstName: "", lastName: parts[0] ?? "" };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}

/**
 * A visit the reception bot put in ("Do potwierdzenia"): who called, the card it belongs to (found by the
 * caller's number, picked, or created here from what the caller said) and "Potwierdź wizytę", with the
 * confirmation SMS ticked. Cancelling is the ordinary "Odwołana" button.
 */
export function BotConfirm({
  appointment: a,
  busy,
  run,
}: {
  appointment: Appointment;
  busy: boolean;
  run: (body: Parameters<typeof api.updateAppointment>[1], done: string) => Promise<boolean>;
}) {
  const caller = a.botRequest;
  const [picked, setPicked] = useState<Patient | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState(() => ({ ...splitCallerName(caller?.name ?? ""), phone: caller?.phone ?? "" }));
  const [sms, setSms] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setError(null);
    let patientId = a.patientId ?? picked?.id ?? null;
    if (!patientId && creating) {
      if (!draft.firstName.trim() || !draft.lastName.trim()) return setError("Podaj imię i nazwisko pacjenta.");
      try {
        patientId = (
          await api.createPatient({ firstName: draft.firstName.trim(), lastName: draft.lastName.trim(), phone: draft.phone.trim() || null, smsConsent: true })
        ).id;
      } catch (err) {
        return setError((err as Error).message);
      }
    }
    if (!patientId) return setError("Wybierz kartę pacjenta albo załóż nową.");
    await run(
      { status: "booked", ...(a.patientId ? {} : { patientId }), ...(sms ? { notifyPatient: true } : {}) },
      "Wizyta potwierdzona.",
    );
  };

  return (
    <section className="space-y-2 rounded-lg border-2 border-dashed border-status-tentative-accent p-3" data-testid="bot-confirm">
      <p className="font-medium">Zgłoszenie od Recepcji AI: wizyta do potwierdzenia</p>
      {caller && (
        <>
          <p>
            Dzwonił(a): <strong>{caller.name}</strong>, <a href={`tel:${caller.phone}`}>{caller.phone}</a>
            {caller.urgent && <span className="ml-1 inline-block rounded-[0.25rem] bg-destructive px-1.5 text-[11px] font-semibold text-white first-letter:uppercase">pilne</span>}
            {caller.returning === true && <span className="text-muted-foreground"> · stały pacjent</span>}
            {caller.returning === false && <span className="text-muted-foreground"> · nowy pacjent</span>}
          </p>
          {caller.preferred && <p className="text-muted-foreground">Prosił(a) o: {caller.preferred}</p>}
        </>
      )}
      {a.patientId ? (
        <p>
          Karta: <strong>{a.patientName}</strong> <span className="text-muted-foreground">(po numerze telefonu)</span>
        </p>
      ) : creating ? (
        <fieldset className="space-y-2 rounded-md border border-border p-2">
          <legend className="px-1 text-xs text-muted-foreground">Nowa karta pacjenta</legend>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="bc-first">Imię</Label>
              <Input id="bc-first" value={draft.firstName} onChange={(e) => setDraft({ ...draft, firstName: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="bc-last">Nazwisko</Label>
              <Input id="bc-last" value={draft.lastName} onChange={(e) => setDraft({ ...draft, lastName: e.target.value })} />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="bc-phone">Telefon</Label>
            <Input id="bc-phone" value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} />
          </div>
          <Button type="button" size="sm" variant="link" className="px-0" onClick={() => setCreating(false)}>
            Wybierz istniejącą kartę
          </Button>
        </fieldset>
      ) : (
        <PatientPicker label="Karta pacjenta" patient={picked} onPick={setPicked} onCreate={() => setCreating(true)} />
      )}
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={sms} onChange={(e) => setSms(e.target.checked)} data-testid="bot-confirm-sms" />
        Wyślij pacjentowi SMS z potwierdzeniem
      </label>
      <Button size="sm" disabled={busy} onClick={confirm} data-testid="bot-confirm-button">
        Potwierdź wizytę
      </Button>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
