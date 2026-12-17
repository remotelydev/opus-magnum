import { PhoneIcon } from "@heroicons/react/20/solid";
import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input, Label } from "@opus-magnum/dentaplus-ui/components/field";
import { useState, type FormEvent } from "react";
import { api, type PhoneConsultation, type Staff } from "../lib/api.ts";
import { formatMinutes, fromClinicTime, parseHhmm, toClinicTime, todayInClinic } from "../lib/time.ts";

const dateFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const formatDate = (iso: string) => dateFmt.format(new Date(`${iso.slice(0, 10)}T12:00:00Z`));

/**
 * "Porada telefoniczna" in the list of earlier visits: when, who spoke with the patient and what was said. Styled
 * like a visit card but without a status, a clinic or money: it is a note in the record, not a visit.
 */
export function PhoneConsultationItem({
  call,
  canChange,
  onEdit,
  onRemove,
}: {
  call: PhoneConsultation;
  canChange: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const t = toClinicTime(call.calledAt);
  return (
    <div className="overflow-hidden rounded-md border border-border bg-surface text-sm shadow-xs" data-testid="phone-consultation">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted px-3 py-1.5">
        <span className="tabular-nums font-semibold">
          {formatDate(t.date)}, {formatMinutes(t.minutes)}
        </span>
        {canChange && (
          <span className="ml-auto flex gap-3 text-xs">
            <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={onEdit}>
              Popraw
            </button>
            <button type="button" className="text-destructive underline-offset-2 hover:underline" onClick={onRemove}>
              Usuń
            </button>
          </span>
        )}
        <span className="flex basis-full items-center gap-1.5 font-medium">
          <PhoneIcon className="size-4 text-muted-foreground" aria-hidden />
          Porada telefoniczna
        </span>
      </div>
      <div className="space-y-1 px-3 py-2">
        {call.staffName && <p className="text-muted-foreground">{call.staffName}</p>}
        <p className="whitespace-pre-line">{call.description}</p>
      </div>
    </div>
  );
}

/** Writing a phone consultation, or correcting one. The time defaults to now; a call is never in the future. */
export function PhoneConsultationForm({
  patientId,
  staff,
  myStaffId,
  call,
  onSaved,
  onCancel,
}: {
  patientId: number;
  staff: Staff[];
  myStaffId: number | null;
  /** The one being corrected; none for a new one. */
  call?: PhoneConsultation;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const start = toClinicTime(call?.calledAt ?? new Date());
  const [date, setDate] = useState(start.date);
  const [time, setTime] = useState(formatMinutes(start.minutes));
  const [staffId, setStaffId] = useState<string>(String(call ? (call.staffId ?? "") : (myStaffId ?? "")));
  const [description, setDescription] = useState(call?.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const people = staff.filter((s) => s.kind === "person" && (s.active || String(s.id) === staffId));
  const id = (k: string) => `phone-${k}-${call?.id ?? "new"}`;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const minutes = parseHhmm(time);
    if (!date || minutes === null) return setError("Podaj datę i godzinę rozmowy.");
    if (!description.trim()) return setError("Opisz, czego dotyczyła rozmowa.");
    const body = {
      calledAt: fromClinicTime(date, minutes).toISOString(),
      staffId: staffId ? Number(staffId) : null,
      description: description.trim(),
    };
    setBusy(true);
    setError(null);
    try {
      await (call ? api.updatePhoneConsultation(patientId, call.id, body) : api.addPhoneConsultation(patientId, body));
      onSaved();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm" data-testid="phone-consultation-form">
      <h3 className="flex items-center gap-1.5 font-semibold">
        <PhoneIcon className="size-4 text-muted-foreground" aria-hidden />
        {call ? "Popraw poradę telefoniczną" : "Porada telefoniczna"}
      </h3>
      <p className="text-xs text-muted-foreground">
        Wpis do dokumentacji: nie zajmuje czasu w grafiku i nie liczy się w statystykach.
      </p>
      <div className="grid gap-2 sm:grid-cols-[auto_auto_1fr]">
        <div className="space-y-1">
          <Label htmlFor={id("date")}>Data</Label>
          <Input id={id("date")} type="date" max={todayInClinic()} value={date} onChange={(e) => setDate(e.target.value)} required />
        </div>
        <div className="space-y-1">
          <Label htmlFor={id("time")}>Godzina</Label>
          <Input id={id("time")} type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
        </div>
        <div className="space-y-1">
          <Label htmlFor={id("staff")}>Rozmawiał(a)</Label>
          <select
            id={id("staff")}
            value={staffId}
            onChange={(e) => setStaffId(e.target.value)}
            className="h-9 w-full rounded-md border border-input bg-surface px-2 text-sm"
          >
            <option value="">—</option>
            {people.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor={id("text")}>Opis rozmowy</Label>
        <textarea
          id={id("text")}
          rows={4}
          value={description}
          autoFocus
          placeholder="Czego dotyczyła rozmowa, co zalecono"
          onChange={(e) => setDescription(e.target.value)}
          className="w-full rounded-md border border-input bg-surface px-2 py-1 text-sm"
        />
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          Zapisz
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onCancel}>
          Anuluj
        </Button>
      </div>
    </form>
  );
}
