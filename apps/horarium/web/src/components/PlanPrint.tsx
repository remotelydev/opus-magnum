import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { api, type DentalEntry, type PlanPrintPatient, type PlanStage, type TreatmentPlan } from "../lib/api.ts";
import { formatPlanDay, PLAN_STATUS_LABEL } from "../lib/treatment-plans.ts";
import { ChartDrawing, Legend } from "./DentalChart.tsx";

interface Props {
  planId: number;
  /** Who prints, for the footer. */
  printedBy: string;
  onClose: () => void;
}

type Loaded = { plan: TreatmentPlan; patient: PlanPrintPatient; dentalEntries: DentalEntry[] };

const stampFmt = new Intl.DateTimeFormat("pl-PL", {
  timeZone: "Europe/Warsaw",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const dayFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "2-digit", month: "2-digit", year: "numeric" });

/**
 * One treatment plan as a printout (A4) for the doctor to show and give the patient: who it is for, the
 * dental chart with the plan's teeth in bold, and the stages with their procedures and breaks. Nothing
 * from reception's side (contacts, reminders). Shown first as a preview; "Drukuj" prints only the sheet,
 * the same way as the printed patient card (PatientPrint, styles.css). The server logs it as a printout.
 */
export function PlanPrint({ planId, printedBy, onClose }: Props) {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [withChart, setWithChart] = useState(true);
  const [withDone, setWithDone] = useState(true);
  const [printedAt] = useState(() => new Date());

  useEffect(() => {
    let current = true;
    api
      .treatmentPlanPrint(planId)
      .then((d) => current && setData(d))
      .catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [planId]);

  // While the preview is open the rest of the app is left out of the printout (see styles.css).
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("printing-card");
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      root.classList.remove("printing-card");
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  // The browser offers the title as the PDF's file name.
  useEffect(() => {
    if (!data) return;
    const before = document.title;
    document.title = `Plan leczenia ${data.patient.lastName} ${data.patient.firstName}`;
    return () => {
      document.title = before;
    };
  }, [data]);

  const anyDone = data?.plan.stages.some((s) => s.items.some((i) => i.doneAt)) ?? false;

  return createPortal(
    <div className="patient-print fixed inset-0 z-50 overflow-auto bg-muted" role="dialog" aria-modal="true" aria-label="Wydruk planu leczenia">
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-surface px-4 py-2 text-sm print:hidden">
        <span className="font-medium">Wydruk planu leczenia</span>
        {data && (
          <>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={withChart} onChange={(e) => setWithChart(e.target.checked)} />
              Diagram zębowy
            </label>
            {anyDone && (
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={withDone} onChange={(e) => setWithDone(e.target.checked)} />
                Wykonane procedury
              </label>
            )}
          </>
        )}
        <div className="ml-auto flex gap-2">
          <Button size="sm" onClick={() => window.print()} disabled={!data} autoFocus>
            Drukuj
          </Button>
          <Button size="sm" variant="outline" onClick={onClose}>
            Zamknij
          </Button>
        </div>
      </div>
      <div className="print-sheet mx-auto my-6 w-[210mm] max-w-full bg-white p-[15mm] text-[10pt] leading-snug text-neutral-900 shadow-md">
        {error && <p className="text-red-700">{error}</p>}
        {!data && !error && <p className="text-neutral-500">Ładowanie…</p>}
        {data && <Sheet {...data} withChart={withChart} withDone={withDone || !anyDone} printedBy={printedBy} printedAt={printedAt} />}
      </div>
    </div>,
    document.body,
  );
}

function Sheet({
  plan,
  patient,
  dentalEntries,
  withChart,
  withDone,
  printedBy,
  printedAt,
}: Loaded & { withChart: boolean; withDone: boolean; printedBy: string; printedAt: Date }) {
  const teeth = [...new Set(plan.stages.flatMap((s) => s.items.flatMap((i) => i.teeth.map(Number))))];
  const deciduous = dentalEntries.some((e) => e.tooth >= 51) || teeth.some((t) => t >= 51);
  // Without what is done: finished stages and breaks are left out, and ticked procedures of the rest.
  const stages = withDone ? plan.stages : plan.stages.filter((s) => !s.done).map((s) => ({ ...s, items: s.items.filter((i) => !i.doneAt) }));
  const who = [
    patient.birthDate && `ur. ${formatPlanDay(patient.birthDate)}`,
    patient.pesel && `PESEL ${patient.pesel}`,
    patient.cardNumber && `nr karty ${patient.cardNumber}`,
  ].filter(Boolean);

  return (
    <article className="space-y-5">
      <header className="flex items-end justify-between gap-4 border-b-2 border-neutral-900 pb-2">
        <div>
          <p className="text-[9pt] uppercase tracking-wide text-neutral-600">DentaPlus+</p>
          <h1 className="text-[16pt] font-semibold leading-tight">Plan leczenia</h1>
        </div>
        <p className="text-right text-[9pt] text-neutral-600">Wydruk z dnia {stampFmt.format(printedAt)}</p>
      </header>

      <section className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5">
        <span className="text-neutral-600">Pacjent</span>
        <span>
          <span className="font-semibold">
            {patient.firstName} {patient.lastName}
          </span>
          {who.length > 0 && <span className="text-neutral-600"> · {who.join(" · ")}</span>}
        </span>
        <span className="text-neutral-600">Plan</span>
        <span className="font-semibold">{plan.title}</span>
        {plan.staffName && (
          <>
            <span className="text-neutral-600">Lekarz prowadzący</span>
            <span>{plan.staffName}</span>
          </>
        )}
        <span className="text-neutral-600">Założony</span>
        <span>
          {dayFmt.format(new Date(plan.createdAt))}
          {plan.status !== "active" && ` · ${PLAN_STATUS_LABEL[plan.status].toLowerCase()}${plan.closedAt ? ` ${dayFmt.format(new Date(plan.closedAt))}` : ""}`}
          {plan.total > 0 && ` · wykonano ${plan.done} z ${plan.total} procedur`}
        </span>
      </section>

      {plan.notes && (
        <section>
          <h2 className="print-h2">Uwagi</h2>
          <p className="whitespace-pre-line">{plan.notes}</p>
        </section>
      )}

      {withChart && (
        <section className="break-inside-avoid space-y-1.5">
          <h2 className="print-h2">Diagram zębowy</h2>
          <ChartDrawing entries={dentalEntries} showDeciduous={deciduous} emphasis={teeth} className="w-full" />
          <div className="text-[8pt]">
            <Legend />
          </div>
          {teeth.length > 0 && <p className="text-[8pt] text-neutral-600">Pogrubione numery: zęby objęte planem.</p>}
        </section>
      )}

      <section>
        <h2 className="print-h2">Etapy leczenia</h2>
        {stages.length ? (
          <ol className="space-y-3">
            {stages.map((s) => (
              <StagePrint key={s.id} stage={s} number={plan.stages.findIndex((x) => x.id === s.id) + 1} />
            ))}
          </ol>
        ) : (
          <p className="text-neutral-600">Brak etapów.</p>
        )}
      </section>

      <footer className="border-t border-neutral-400 pt-2 text-[8pt] text-neutral-600">
        Wydrukował(a): {printedBy}, {stampFmt.format(printedAt)}. Plan może się zmienić w trakcie leczenia. Dokument zawiera dane o stanie
        zdrowia pacjenta.
      </footer>
    </article>
  );
}

function StagePrint({ stage, number }: { stage: PlanStage; number: number }) {
  if (stage.kind === "break") {
    const when = stage.breakStartsOn
      ? `${formatPlanDay(stage.breakStartsOn)} – ${stage.breakEndsOn ? formatPlanDay(stage.breakEndsOn) : "?"}`
      : "po zakończeniu poprzedniego etapu";
    return (
      <li className="break-inside-avoid rounded border border-dashed border-neutral-500 px-3 py-1.5">
        <p>
          <span className="font-medium">Przerwa terapeutyczna: {stage.name}</span>
          <span className="text-neutral-600">
            {" "}
            · {stage.breakDays} dni · {when}
            {stage.done && " · zakończona"}
          </span>
        </p>
      </li>
    );
  }
  return (
    <li className="break-inside-avoid">
      <p className="font-medium">
        {number}. {stage.name}
        {stage.done && <span className="font-normal text-neutral-600"> · wykonany</span>}
      </p>
      {stage.items.length > 0 && (
        <table className="print-table mt-1">
          <thead>
            <tr>
              <th className="w-[6mm]" aria-label="Wykonane" />
              <th>Procedura</th>
              <th className="w-[30mm]">Zęby</th>
              <th className="w-[34mm]">Wykonano</th>
            </tr>
          </thead>
          <tbody>
            {stage.items.map((i) => (
              <tr key={i.id}>
                <td>{i.doneAt ? "✓" : "☐"}</td>
                <td>
                  {i.name}
                  {i.notes && <span className="block text-[9pt] whitespace-pre-line text-neutral-600">{i.notes}</span>}
                </td>
                <td className="tabular-nums">{i.teeth.join(", ") || "—"}</td>
                <td className="tabular-nums">{i.doneAt ? dayFmt.format(new Date(i.appointmentStartsAt ?? i.doneAt)) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </li>
  );
}
