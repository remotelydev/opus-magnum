import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input, Label } from "@opus-magnum/dentaplus-ui/components/field";
import { useState, type FormEvent, type ReactNode } from "react";
import { api, type MedicalInfo } from "../lib/api.ts";
import { isMedicalEmpty, radiographDate } from "../lib/medical.ts";
import { todayInClinic } from "../lib/time.ts";

interface Props {
  patientId: number;
  medical: MedicalInfo;
  /** Flags from the registration form or Versum ("alergia na penicylinę", "cukrzyca"). */
  flags: string[];
  canEdit: boolean;
  onSaved: (medical: MedicalInfo) => void;
  /** Smaller type for the visit panel beside the calendar. */
  compact?: boolean;
}

const TEXT_FIELDS: { key: keyof MedicalInfo; label: string; placeholder: string }[] = [
  { key: "allergies", label: "Alergie i uczulenia", placeholder: "np. penicylina, lateks, lidokaina" },
  { key: "anticoagulants", label: "Leki przeciwkrzepliwe", placeholder: "np. Xarelto 20 mg, Acard" },
  { key: "medications", label: "Inne przyjmowane leki", placeholder: "np. Euthyrox 50, metformina" },
  { key: "generalDiseases", label: "Choroby ogólnoustrojowe", placeholder: "np. cukrzyca t. 2, nadciśnienie, po zawale 2021" },
  { key: "other", label: "Inne z wywiadu", placeholder: "np. ciąża, rozrusznik, bisfosfoniany, omdlenia" },
];

/**
 * What a doctor needs before touching the patient, kept apart from the visits so it is always in view: allergies
 * in red, anticoagulants on their own line, other medicines, general diseases, the rest of the history, and the
 * dates of the last CBCT and OPG. Anyone treating or registering the patient keeps it up to date.
 */
export function MedicalPanel({ patientId, medical, flags, canEdit, onSaved, compact = false }: Props) {
  const [editing, setEditing] = useState(false);
  const text = compact ? "text-xs" : "text-sm";
  const today = todayInClinic();

  if (editing) {
    return (
      <MedicalForm
        patientId={patientId}
        medical={medical}
        compact={compact}
        onCancel={() => setEditing(false)}
        onSaved={(m) => {
          setEditing(false);
          onSaved(m);
        }}
      />
    );
  }

  const row = (label: string, value: ReactNode, tone?: "danger" | "warn") =>
    value ? (
      <div
        className={
          tone === "danger"
            ? "rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1 text-destructive"
            : tone === "warn"
              ? "rounded-md border border-warning/50 bg-warning/10 px-2 py-1"
              : "px-2"
        }
      >
        <dt className={`font-medium ${tone ? "" : "text-muted-foreground"}`}>{label}</dt>
        <dd className={`whitespace-pre-line ${tone === "danger" ? "font-semibold" : ""}`}>{value}</dd>
      </div>
    ) : null;

  const allergyFlags = flags.filter((f) => /alerg|uczul/i.test(f));
  const otherFlags = flags.filter((f) => !allergyFlags.includes(f));
  const allergies = [medical.allergies, allergyFlags.length ? allergyFlags.join(", ") : null].filter(Boolean).join("\n");
  const empty = isMedicalEmpty(medical) && flags.length === 0;

  return (
    <section
      className={`space-y-2 rounded-lg border border-border bg-surface p-3 ${text}`}
      aria-label="Informacje medyczne"
      data-testid="medical-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className={`font-semibold ${compact ? "text-xs" : "text-sm"}`}>Informacje medyczne</h2>
        {canEdit && (
          <Button size="sm" variant="link" className="h-auto px-0" onClick={() => setEditing(true)}>
            {empty ? "Uzupełnij" : "Edytuj"}
          </Button>
        )}
      </div>
      {empty ? (
        <p className="text-muted-foreground">Nie wpisano wywiadu medycznego.</p>
      ) : (
        <dl className="space-y-1.5">
          {row("Alergie i uczulenia", allergies, "danger")}
          {row("Leki przeciwkrzepliwe", medical.anticoagulants, "warn")}
          {row("Inne leki", medical.medications)}
          {row("Choroby ogólnoustrojowe", medical.generalDiseases)}
          {row("Inne z wywiadu", medical.other)}
          {row("Z ankiety / Versum", otherFlags.length ? otherFlags.join(", ") : null)}
        </dl>
      )}
      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 border-t border-border px-2 pt-2" data-testid="radiographs">
        <dt className="text-muted-foreground">Ostatnie CBCT</dt>
        <dd>{medical.lastCbctOn ? radiographDate(medical.lastCbctOn, today) : <span className="text-muted-foreground">brak danych</span>}</dd>
        <dt className="text-muted-foreground">Ostatnie OPG</dt>
        <dd>{medical.lastOpgOn ? radiographDate(medical.lastOpgOn, today) : <span className="text-muted-foreground">brak danych</span>}</dd>
      </dl>
    </section>
  );
}

function MedicalForm({
  patientId,
  medical,
  compact,
  onCancel,
  onSaved,
}: {
  patientId: number;
  medical: MedicalInfo;
  compact: boolean;
  onCancel: () => void;
  onSaved: (m: MedicalInfo) => void;
}) {
  const [form, setForm] = useState<Record<keyof MedicalInfo, string>>({
    generalDiseases: medical.generalDiseases ?? "",
    medications: medical.medications ?? "",
    anticoagulants: medical.anticoagulants ?? "",
    allergies: medical.allergies ?? "",
    other: medical.other ?? "",
    lastCbctOn: medical.lastCbctOn?.slice(0, 10) ?? "",
    lastOpgOn: medical.lastOpgOn?.slice(0, 10) ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const today = todayInClinic();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const next = Object.fromEntries(
      Object.entries(form).map(([k, v]) => [k, v.trim() || null]),
    ) as unknown as MedicalInfo;
    if ((next.lastCbctOn && next.lastCbctOn > today) || (next.lastOpgOn && next.lastOpgOn > today)) {
      return setError("Data zdjęcia nie może być z przyszłości.");
    }
    // Only what changed, so the change log names the fields really edited.
    const before = (k: keyof MedicalInfo) => {
      const v = medical[k];
      return v ? (k === "lastCbctOn" || k === "lastOpgOn" ? v.slice(0, 10) : v) : null;
    };
    const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== before(k as keyof MedicalInfo)));
    if (!Object.keys(changed).length) return onCancel();
    setBusy(true);
    setError(null);
    try {
      await api.saveMedical(patientId, changed);
      onSaved(next);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const id = (k: string) => `med-${k}-${patientId}`;
  return (
    <form onSubmit={submit} className={`space-y-2 rounded-lg border border-border bg-surface p-3 ${compact ? "text-xs" : "text-sm"}`}>
      <h2 className="text-[15px] font-semibold">Informacje medyczne</h2>
      {TEXT_FIELDS.map((f) => (
        <div key={f.key} className="space-y-1">
          <Label htmlFor={id(f.key)} className={f.key === "allergies" ? "text-destructive" : undefined}>
            {f.label}
          </Label>
          <textarea
            id={id(f.key)}
            rows={2}
            value={form[f.key]}
            placeholder={f.placeholder}
            onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
            className="w-full rounded-md border border-input bg-surface px-2 py-1 text-sm"
          />
        </div>
      ))}
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor={id("cbct")}>Ostatnie CBCT</Label>
          <Input id={id("cbct")} type="date" max={today} value={form.lastCbctOn} onChange={(e) => setForm({ ...form, lastCbctOn: e.target.value })} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={id("opg")}>Ostatnie OPG</Label>
          <Input id={id("opg")} type="date" max={today} value={form.lastOpgOn} onChange={(e) => setForm({ ...form, lastOpgOn: e.target.value })} />
        </div>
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
