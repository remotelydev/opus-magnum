// "Plany leczenia": every active plan by where it stands, so reception can find patients who stopped
// coming in the middle of treatment, call them or send a reminder, and record the contact.
import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type PlanListState, type TreatmentPlan, type TreatmentPlanRow } from "../lib/api.ts";
import { todayInClinic } from "../lib/time.ts";
import { CHANNEL_LABEL, formatPlanDay, OUTCOME_LABEL, PLAN_LIST_TABS, stateLine } from "../lib/treatment-plans.ts";
import { useRemembered, useRestoredScroll } from "../lib/view-memory.ts";
import { Contacts, Progress, StateBadge } from "./TreatmentPlans.tsx";

const GAPS = [30, 60, 90, 180];

export function TreatmentPlansPage({ onOpenPatient }: { onOpenPatient: (patientId: number) => void }) {
  // The tab, the gap and the open contact form are there again after "Powróć" from a patient's card.
  const [state, setState] = useRemembered<PlanListState>("plans.state", PLAN_LIST_TABS[0].state);
  const [days, setDays] = useRemembered("plans.days", 60);
  const [rows, setRows] = useState<TreatmentPlanRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useRemembered<number | null>("plans.open", null);
  const scroller = useRef<HTMLDivElement>(null);
  useRestoredScroll(scroller, "plans", rows !== null);

  // How many plans each open tab holds (one call for all active plans); closed ones are an archive, not counted.
  const [counts, setCounts] = useState<Map<PlanListState, number> | null>(null);
  const loadCounts = useCallback(() => {
    api
      .treatmentPlanList("active", days)
      .then((all) => {
        const map = new Map<PlanListState, number>();
        for (const p of all) map.set(p.state as PlanListState, (map.get(p.state as PlanListState) ?? 0) + 1);
        setCounts(map);
      })
      .catch(() => setCounts(null));
  }, [days]);

  const load = useCallback(() => {
    loadCounts();
    api
      .treatmentPlanList(state, days)
      .then((r) => {
        setRows(r);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [state, days, loadCounts]);
  useEffect(() => {
    setRows(null);
    load();
  }, [load]);

  const today = todayInClinic();
  return (
    <div ref={scroller} data-scroll-key="plans" className="min-h-0 flex-1 overflow-auto">
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <header className="space-y-1">
        <h1 className="text-lg font-semibold">Plany leczenia</h1>
        <p className="text-sm text-muted-foreground">
          Pacjenci w trakcie planu leczenia. „Przerwali leczenie”: bez umówionej wizyty dłużej niż wybrany czas od ostatniej wizyty lub
          wykonanej procedury. Planowane przerwy (np. osteointegracja) i ustalony dzień ponownego kontaktu nie liczą się jako przerwanie.
        </p>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap overflow-hidden rounded-md border border-input" role="tablist" aria-label="Stan planu">
          {PLAN_LIST_TABS.map((t) => (
            <button
              key={t.state}
              role="tab"
              aria-selected={state === t.state}
              onClick={() => setState(t.state)}
              className={`px-3 py-1 text-xs pointer-coarse:py-2 ${state === t.state ? "bg-primary text-primary-foreground" : "bg-surface hover:bg-muted"}`}
            >
              {t.label}
              {counts && t.state !== "completed" && t.state !== "cancelled" && (
                <span className={`ml-1.5 tabular-nums ${state === t.state ? "opacity-80" : "text-muted-foreground"}`}>{counts.get(t.state) ?? 0}</span>
              )}
            </button>
          ))}
        </div>
        {(state === "stalled" || state === "in_progress") && (
          <label className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
            Bez wizyty dłużej niż
            <select className="h-8 rounded-md border border-input bg-surface px-2 text-xs" value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {GAPS.map((d) => (
                <option key={d} value={d}>
                  {d} dni
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {!rows ? (
        <p className="text-sm text-muted-foreground">Ładowanie…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Brak planów w tym stanie.</p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
          {rows.map((p) => (
            <li key={p.id} className="space-y-2 px-3 py-3 sm:px-4">
              <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" className="font-medium hover:underline" onClick={() => onOpenPatient(p.patientId)}>
                      {p.patientName}
                    </button>
                    {p.patientPhone && (
                      <a className="text-sm tabular-nums text-muted-foreground" href={`tel:${p.patientPhone}`}>
                        {p.patientPhone}
                      </a>
                    )}
                    <StateBadge state={p.state} />
                  </div>
                  <p className="text-sm">
                    {p.title}
                    {p.staffName && <span className="text-muted-foreground"> · {p.staffName}</span>}
                  </p>
                  <p className={`text-xs ${p.state === "stalled" ? "text-destructive" : "text-muted-foreground"}`}>{stateLine(p, today)}</p>
                  {p.lastContact && (
                    <p className="text-xs text-muted-foreground">
                      Ostatni kontakt: {formatPlanDay(p.lastContact.at.slice(0, 10))}, {CHANNEL_LABEL[p.lastContact.channel].toLowerCase()},{" "}
                      {OUTCOME_LABEL[p.lastContact.outcome]}
                      {p.lastContact.note ? ` · ${p.lastContact.note}` : ""}
                      {p.contacts > 1 ? ` (kontaktów: ${p.contacts})` : ""}
                    </p>
                  )}
                  {p.statusNote && <p className="text-xs">Powód: {p.statusNote}</p>}
                </div>
                <div className="flex flex-col items-end gap-2">
                  <Progress done={p.done} total={p.total} />
                  <div className="flex gap-1">
                    {p.status === "active" && (
                      <Button size="sm" variant={open === p.id ? "primary" : "outline"} onClick={() => setOpen(open === p.id ? null : p.id)}>
                        Kontakt
                      </Button>
                    )}
                    <Button size="sm" variant="outline" onClick={() => onOpenPatient(p.patientId)}>
                      Plan
                    </Button>
                  </div>
                </div>
              </div>
              {open === p.id && <RowContacts planId={p.id} onChanged={load} />}
            </li>
          ))}
        </ul>
      )}
    </div>
    </div>
  );
}

/** The contact history and forms of one plan, loaded when its row is opened. */
function RowContacts({ planId, onChanged }: { planId: number; onChanged: () => void }) {
  const [plan, setPlan] = useState<Pick<TreatmentPlan, "id" | "status" | "contacts"> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const row = await api.treatmentPlan(planId);
      setPlan(row);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [planId]);
  useEffect(() => {
    void reload();
  }, [reload]);
  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!plan) return <p className="text-sm text-muted-foreground">Ładowanie…</p>;
  return (
    <div className="rounded-md bg-muted/30 p-3">
      <Contacts
        plan={plan}
        compact
        run={(p) =>
          p
            .catch((e: Error) => setError(e.message))
            .finally(() => {
              void reload();
              onChanged();
            })
        }
      />
    </div>
  );
}
