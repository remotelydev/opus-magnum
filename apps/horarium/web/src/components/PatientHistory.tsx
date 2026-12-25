import { useEffect, useState } from "react";
import { api, STATUS_LABEL, type AppointmentStatus, type HistoryEntry } from "../lib/api.ts";

const ACTION_LABEL: Record<string, string> = {
  "patient.create": "dodał(a) pacjenta",
  "patient.update": "zmienił(a) dane pacjenta",
  "patient.view": "otworzył(a) kartę",
  "patient.print": "wydrukował(a) kartę",
  "patient.plan_print": "wydrukował(a) plan leczenia",
  "patient.attachment_view": "otworzył(a) plik z karty",
  "patient.attachment_add": "dodał(a) plik do karty",
  "patient.attachment_thumbnail": "zapisał(a) miniaturę zdjęcia (automatycznie)",
  "patient.attachment_delete": "usunął(-ęła) plik z karty",
  "patient.dental_add": "dodał(a) oznaczenie na diagramie zębowym",
  "patient.dental_done": "oznaczył(a) leczenie z diagramu jako wykonane",
  "patient.dental_resolve": "oznaczył(a) wpis diagramu jako nieaktualny",
  "patient.dental_remove": "usunął(-ęła) oznaczenie z diagramu",
  "patient.phone_add": "zapisał(a) poradę telefoniczną",
  "patient.phone_update": "poprawił(a) poradę telefoniczną",
  "patient.phone_remove": "usunął(-ęła) poradę telefoniczną",
  "appointment.create": "umówił(a) wizytę",
  "appointment.update": "zmienił(a) wizytę",
};

const FIELD_LABEL: Record<string, string> = {
  firstName: "imię",
  lastName: "nazwisko",
  phone: "telefon",
  email: "e-mail",
  birthDate: "data urodzenia",
  medicalFlags: "flagi medyczne",
  notes: "notatka",
  smsConsent: "zgoda SMS",
  startsAt: "termin",
  endsAt: "koniec",
  staffId: "lekarz",
  siteId: "placówka",
  status: "status",
  serviceId: "usługa",
  title: "opis",
  treatmentNotes: "opis leczenia",
};

const historyTime = new Intl.DateTimeFormat("pl-PL", {
  timeZone: "Europe/Warsaw",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function describe(entry: HistoryEntry): string {
  const what = ACTION_LABEL[entry.action] ?? entry.action;
  const fields = Array.isArray(entry.changes?.fields)
    ? (entry.changes.fields as string[]).map((f) => FIELD_LABEL[f] ?? f).join(", ")
    : "";
  const status = typeof entry.changes?.status === "string" ? STATUS_LABEL[entry.changes.status as AppointmentStatus] : "";
  const detail = status ? `status: ${status}` : fields;
  const visit = entry.entity === "appointment" ? ` nr ${entry.entityId}` : "";
  return `${what}${visit}${detail ? ` (${detail})` : ""}`;
}

export function PatientHistory({ patientId }: { patientId: number }) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.patientHistory(patientId).then(setEntries).catch((err) => setError((err as Error).message));
  }, [patientId]);
  if (error) return <p className="text-xs text-destructive">{error}</p>;
  if (!entries) return <p className="text-xs text-muted-foreground">Ładowanie…</p>;
  if (!entries.length) return <p className="text-xs text-muted-foreground">Brak wpisów.</p>;
  return (
    <ul className="space-y-1 text-xs">
      {entries.map((e) => (
        <li key={e.id}>
          <span className="text-muted-foreground">{historyTime.format(new Date(e.at))}</span> ·{" "}
          {e.userName ?? "system"} {describe(e)}
        </li>
      ))}
    </ul>
  );
}
