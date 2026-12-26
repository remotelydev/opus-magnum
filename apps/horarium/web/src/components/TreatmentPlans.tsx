// "Plan leczenia" tab of the patient card: the doctor's plan apart from the visit history, its stages and
// procedures ticked off as they are done, planned therapeutic breaks, and reception's contacts with the
// patient about continuing (calls, reminder texts).
import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input, Label, Select } from "@opus-magnum/dentaplus-ui/components/field";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircleIcon,
  ClockIcon,
  PauseCircleIcon,
  PrinterIcon,
  TrashIcon,
} from "@heroicons/react/24/outline";
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { SMS_TEXT_MAX, smsLength } from "../../../src/sms-texts.ts";
import {
  api,
  type Appointment,
  type ContactChannel,
  type ContactOutcome,
  type PlanItem,
  type PlanStage,
  type Service,
  type Staff,
  type TreatmentPlan,
} from "../lib/api.ts";
import { todayInClinic, addDays } from "../lib/time.ts";
import {
  BREAK_PRESETS,
  CHANNEL_LABEL,
  formatPlanDay,
  OUTCOME_LABEL,
  parseTeeth,
  percent,
  PLAN_STATE_CLASS,
  PLAN_STATE_LABEL,
  PLAN_STATUS_LABEL,
  stateLine,
} from "../lib/treatment-plans.ts";
import { PlanPrint } from "./PlanPrint.tsx";

const whenFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "numeric", month: "short", year: "numeric" });
const visitFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const contactFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

const textarea = "w-full rounded-md border border-input bg-surface px-3 py-2 text-sm shadow-xs";

export function StateBadge({ state }: { state: TreatmentPlan["state"] }) {
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ${PLAN_STATE_CLASS[state]}`}>{PLAN_STATE_LABEL[state]}</span>;
}

export function Progress({ done, total }: { done: number; total: number }) {
  const p = percent(done, total);
  return (
    <div className="flex min-w-32 items-center gap-2" title={`Wykonano ${done} z ${total} procedur`}>
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${p}%` }} />
      </div>
      <span className="text-xs text-muted-foreground tabular-nums">
        {done}/{total}
      </span>
    </div>
  );
}

/**
 * The tab itself. `canPlan`: doctors, hygienists and admins write and tick off plans; everyone (reception
 * included) records contacts and sends the reminder text.
 */
export function TreatmentPlansTab({
  patientId,
  staff,
  services,
  appointments,
  canPlan,
  myStaffId,
  printedBy = "",
  onCountChange,
}: {
  patientId: number;
  staff: Staff[];
  services: Service[];
  /** The patient's visits, to say at which one a procedure was done. */
  appointments: Appointment[];
  canPlan: boolean;
  myStaffId: number | null;
  /** The logged-in person, named on the printed plan. */
  printedBy?: string;
  onCountChange?: (active: number) => void;
}) {
  const [plans, setPlans] = useState<TreatmentPlan[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [showClosed, setShowClosed] = useState(false);

  const load = useCallback(() => {
    api
      .treatmentPlans(patientId)
      .then((p) => {
        setPlans(p);
        setError(null);
        onCountChange?.(p.filter((x) => x.status === "active").length);
      })
      .catch((e: Error) => setError(e.message));
  }, [patientId, onCountChange]);
  useEffect(load, [load]);

  if (!plans) return error ? <p className="text-sm text-destructive">{error}</p> : <p className="text-sm text-muted-foreground">Ładowanie…</p>;
  const open = plans.filter((p) => p.status === "active");
  const closed = plans.filter((p) => p.status !== "active");

  return (
    <div className="space-y-4">
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold">Plany w realizacji ({open.length})</h2>
        {canPlan && !creating && (
          <Button size="sm" onClick={() => setCreating(true)}>
            Nowy plan leczenia
          </Button>
        )}
      </div>
      {creating && (
        <NewPlanForm
          patientId={patientId}
          staff={staff}
          myStaffId={myStaffId}
          onCancel={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            load();
          }}
        />
      )}
      {open.length === 0 && !creating && (
        <p className="text-sm text-muted-foreground">
          {canPlan ? "Pacjent nie ma planu leczenia w realizacji. Dodaj go przyciskiem „Nowy plan leczenia”." : "Pacjent nie ma planu leczenia w realizacji. Plan zakłada lekarz albo higienistka na karcie pacjenta."}
        </p>
      )}
      {open.map((p) => (
        <PlanCard key={p.id} plan={p} staff={staff} services={services} appointments={appointments} canPlan={canPlan} printedBy={printedBy} onChanged={load} onError={setError} />
      ))}
      {closed.length > 0 && (
        <details className="border-t border-border pt-3" open={showClosed} onToggle={(e) => setShowClosed(e.currentTarget.open)}>
          <summary className="cursor-pointer text-sm font-medium">Zakończone i anulowane ({closed.length})</summary>
          <div className="mt-3 space-y-4">
            {closed.map((p) => (
              <PlanCard key={p.id} plan={p} staff={staff} services={services} appointments={appointments} canPlan={canPlan} printedBy={printedBy} onChanged={load} onError={setError} />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

function NewPlanForm({
  patientId,
  staff,
  myStaffId,
  onCancel,
  onCreated,
}: {
  patientId: number;
  staff: Staff[];
  myStaffId: number | null;
  onCancel: () => void;
  onCreated: () => void;
}) {
  const doctors = staff.filter((s) => s.active && s.kind === "person");
  const [title, setTitle] = useState("");
  const [staffId, setStaffId] = useState<string>(myStaffId ? String(myStaffId) : "");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.createTreatmentPlan(patientId, {
        title: title.trim(),
        staffId: staffId ? Number(staffId) : null,
        notes: notes.trim() || null,
        // A first stage to fill in straight away; renamed or removed like any other.
        stages: [{ name: "Etap 1" }],
      });
      onCreated();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border border-border bg-surface p-4">
      <div className="grid gap-3 sm:grid-cols-[1fr_14rem]">
        <div className="space-y-1">
          <Label htmlFor="plan-title">Nazwa planu</Label>
          <Input id="plan-title" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="np. Implant 36 i korona, leczenie kompleksowe" autoFocus />
        </div>
        <div className="space-y-1">
          <Label htmlFor="plan-staff">Lekarz prowadzący</Label>
          <Select id="plan-staff" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="">—</option>
            {doctors.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="plan-notes">Uwagi do planu</Label>
        <textarea id="plan-notes" rows={2} maxLength={4000} className={textarea} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || !title.trim()}>
          Utwórz plan
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          Anuluj
        </Button>
      </div>
    </form>
  );
}

function PlanCard({
  plan,
  staff,
  services,
  appointments,
  canPlan,
  printedBy,
  onChanged,
  onError,
}: {
  plan: TreatmentPlan;
  staff: Staff[];
  services: Service[];
  appointments: Appointment[];
  canPlan: boolean;
  printedBy: string;
  onChanged: () => void;
  onError: (message: string) => void;
}) {
  const today = todayInClinic();
  const editable = canPlan && plan.status === "active";
  const [editing, setEditing] = useState(false);
  const [addingStage, setAddingStage] = useState<"treatment" | "break" | null>(null);
  const [printing, setPrinting] = useState(false);
  const run = (p: Promise<unknown>) =>
    p.then(onChanged).catch((e: Error) => {
      onError(e.message);
      onChanged();
    });
  const line = stateLine(plan, today);

  return (
    <article className="space-y-3 rounded-lg border border-border bg-surface p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          {editing ? (
            <PlanEditForm plan={plan} staff={staff} onDone={() => setEditing(false)} onSaved={onChanged} />
          ) : (
            <>
              <h3 className="flex flex-wrap items-center gap-2 text-base font-semibold">
                {plan.title}
                <StateBadge state={plan.state} />
              </h3>
              <p className="text-xs text-muted-foreground">
                {plan.staffName ? `Prowadzi: ${plan.staffName} · ` : ""}
                założony {whenFmt.format(new Date(plan.createdAt))}
                {plan.createdByName ? ` (${plan.createdByName})` : ""}
                {plan.closedAt ? ` · ${PLAN_STATUS_LABEL[plan.status].toLowerCase()} ${whenFmt.format(new Date(plan.closedAt))}` : ""}
              </p>
              {line && <p className={`text-sm ${plan.state === "stalled" ? "font-medium text-destructive" : ""}`}>{line}</p>}
              {plan.notes && <p className="text-sm whitespace-pre-line text-muted-foreground">{plan.notes}</p>}
              {plan.statusNote && <p className="text-sm">Powód: {plan.statusNote}</p>}
            </>
          )}
        </div>
        <div className="flex flex-col items-end gap-2">
          <Progress done={plan.done} total={plan.total} />
          {!editing && (
            <div className="flex flex-wrap justify-end gap-1">
              <Button size="sm" variant="ghost" onClick={() => setPrinting(true)} title="Wydruk planu z diagramem zębowym, dla pacjenta (A4)">
                <PrinterIcon className="size-4" aria-hidden="true" /> Drukuj
              </Button>
              {canPlan && (
                <>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
                    Edytuj
                  </Button>
                  <PlanStatusMenu plan={plan} run={run} />
                </>
              )}
            </div>
          )}
          {printing && <PlanPrint planId={plan.id} printedBy={printedBy} onClose={() => setPrinting(false)} />}
        </div>
      </header>

      <ol className="space-y-2">
        {plan.stages.map((s, i) => (
          <StageView
            key={s.id}
            stage={s}
            index={i}
            last={i === plan.stages.length - 1}
            editable={editable}
            services={services}
            appointments={appointments}
            run={run}
            today={today}
          />
        ))}
      </ol>
      {editable &&
        (addingStage ? (
          <AddStageForm planId={plan.id} kind={addingStage} onDone={() => setAddingStage(null)} run={run} />
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setAddingStage("treatment")}>
              + Etap leczenia
            </Button>
            <Button size="sm" variant="outline" onClick={() => setAddingStage("break")}>
              <PauseCircleIcon className="size-4" aria-hidden="true" /> Przerwa terapeutyczna
            </Button>
          </div>
        ))}

      {plan.status === "active" || plan.contacts.length > 0 ? <Contacts plan={plan} run={run} /> : null}
    </article>
  );
}

function PlanEditForm({ plan, staff, onDone, onSaved }: { plan: TreatmentPlan; staff: Staff[]; onDone: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(plan.title);
  const [staffId, setStaffId] = useState(plan.staffId ? String(plan.staffId) : "");
  const [notes, setNotes] = useState(plan.notes ?? "");
  const [error, setError] = useState<string | null>(null);
  const doctors = staff.filter((s) => (s.active && s.kind === "person") || s.id === plan.staffId);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.updateTreatmentPlan(plan.id, { title: title.trim(), staffId: staffId ? Number(staffId) : null, notes: notes.trim() || null });
      onSaved();
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-2">
      <Input aria-label="Nazwa planu" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
      <Select aria-label="Lekarz prowadzący" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
        <option value="">— lekarz prowadzący —</option>
        {doctors.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </Select>
      <textarea aria-label="Uwagi do planu" rows={2} className={textarea} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Uwagi do planu" />
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm">
          Zapisz
        </Button>
        <Button size="sm" variant="outline" onClick={onDone}>
          Anuluj
        </Button>
      </div>
    </form>
  );
}

/** Finish, cancel (with a reason), reopen or delete a plan written by mistake. */
function PlanStatusMenu({ plan, run }: { plan: TreatmentPlan; run: (p: Promise<unknown>) => void }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  if (plan.status !== "active") {
    return (
      <Button size="sm" variant="ghost" onClick={() => run(api.updateTreatmentPlan(plan.id, { status: "active", statusNote: null }))}>
        Wznów plan
      </Button>
    );
  }
  if (asking) {
    return (
      <form
        className="flex flex-wrap items-center gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          run(api.updateTreatmentPlan(plan.id, { status: "cancelled", statusNote: reason.trim() || null }));
        }}
      >
        <Input className="h-7 w-56 text-xs" placeholder="Powód, np. pacjent zrezygnował" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
        <Button type="submit" size="sm" variant="destructive">
          Anuluj plan
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
          Wróć
        </Button>
      </form>
    );
  }
  const untouched = plan.done === 0 && plan.contacts.length === 0 && plan.stages.every((s) => !s.doneAt);
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => run(api.updateTreatmentPlan(plan.id, { status: "completed" }))}>
        Zakończ
      </Button>
      {untouched ? (
        <Button size="sm" variant="ghost" className="text-destructive" onClick={() => run(api.deleteTreatmentPlan(plan.id))}>
          Usuń
        </Button>
      ) : (
        <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setAsking(true)}>
          Anuluj plan
        </Button>
      )}
    </>
  );
}

function StageView({
  stage,
  index,
  last,
  editable,
  services,
  appointments,
  run,
  today,
}: {
  stage: PlanStage;
  index: number;
  last: boolean;
  editable: boolean;
  services: Service[];
  appointments: Appointment[];
  run: (p: Promise<unknown>) => void;
  today: string;
}) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(stage.name);
  const [adding, setAdding] = useState(false);
  const isBreak = stage.kind === "break";
  const running = isBreak && !stage.done && stage.breakStartsOn && stage.breakStartsOn <= today;
  const doneItems = stage.items.filter((i) => i.doneAt).length;

  const tools = editable && (
    <div className="flex items-center gap-0.5">
      <Button size="icon" variant="ghost" aria-label="Przesuń wyżej" title="Przesuń wyżej" disabled={index === 0} onClick={() => run(api.updatePlanStage(stage.id, { move: "up" }))}>
        <ArrowUpIcon aria-hidden="true" />
      </Button>
      <Button size="icon" variant="ghost" aria-label="Przesuń niżej" title="Przesuń niżej" disabled={last} onClick={() => run(api.updatePlanStage(stage.id, { move: "down" }))}>
        <ArrowDownIcon aria-hidden="true" />
      </Button>
      <Button
        size="icon"
        variant="ghost"
        aria-label="Usuń etap"
        title="Usuń etap"
        disabled={stage.items.some((i) => i.doneAt)}
        onClick={() => run(api.deletePlanStage(stage.id))}
      >
        <TrashIcon aria-hidden="true" />
      </Button>
    </div>
  );

  return (
    <li
      className={`rounded-md border p-3 ${isBreak ? "border-dashed border-sky-400/70 bg-sky-50/50 dark:bg-sky-950/20" : "border-border"} ${stage.done ? "opacity-80" : ""}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        {isBreak ? (
          <PauseCircleIcon className={`size-5 ${running ? "text-sky-600" : "text-muted-foreground"}`} aria-hidden="true" />
        ) : stage.done ? (
          <CheckCircleIcon className="size-5 text-status-confirmed-accent" aria-hidden="true" />
        ) : (
          <span className="flex size-5 items-center justify-center rounded-full border border-border text-xs tabular-nums">{index + 1}</span>
        )}
        {renaming ? (
          <form
            className="flex flex-1 gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) run(api.updatePlanStage(stage.id, { name: name.trim() }));
              setRenaming(false);
            }}
          >
            <Input className="h-7 text-sm" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={200} />
            <Button type="submit" size="sm">
              OK
            </Button>
          </form>
        ) : (
          <h4
            className={`text-sm font-medium ${stage.done && !isBreak ? "line-through decoration-muted-foreground/60" : ""} ${editable ? "cursor-text" : ""}`}
            onDoubleClick={() => editable && setRenaming(true)}
            title={editable ? "Kliknij dwukrotnie, aby zmienić nazwę" : undefined}
          >
            {stage.name}
          </h4>
        )}
        {!isBreak && stage.items.length > 0 && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {doneItems}/{stage.items.length}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {editable && !isBreak && stage.items.length === 0 && (
            <label className="flex items-center gap-1 text-xs">
              <input type="checkbox" checked={Boolean(stage.doneAt)} onChange={(e) => run(api.updatePlanStage(stage.id, { done: e.target.checked }))} />
              wykonany
            </label>
          )}
          {tools}
        </div>
      </div>

      {isBreak ? (
        <BreakDetails stage={stage} editable={editable} run={run} running={Boolean(running)} />
      ) : (
        <ul className="mt-2 space-y-1">
          {stage.items.map((item, i) => (
            <ItemRow key={item.id} item={item} first={i === 0} last={i === stage.items.length - 1} editable={editable} appointments={appointments} run={run} />
          ))}
          {editable &&
            (adding ? (
              <AddItemForm stageId={stage.id} services={services} onDone={() => setAdding(false)} run={run} />
            ) : (
              <li>
                <button type="button" className="text-xs text-primary hover:underline" onClick={() => setAdding(true)}>
                  + Dodaj procedurę
                </button>
              </li>
            ))}
          {!editable && stage.items.length === 0 && <li className="text-xs text-muted-foreground">Brak procedur.</li>}
        </ul>
      )}
    </li>
  );
}

function BreakDetails({ stage, editable, run, running }: { stage: PlanStage; editable: boolean; run: (p: Promise<unknown>) => void; running: boolean }) {
  const [editing, setEditing] = useState(false);
  const [days, setDays] = useState(String(stage.breakDays ?? 90));
  const [start, setStart] = useState(stage.breakStartedOn ?? stage.breakStartsOn ?? "");
  const when = stage.breakStartsOn
    ? `${formatPlanDay(stage.breakStartsOn)} – ${stage.breakEndsOn ? formatPlanDay(stage.breakEndsOn) : "?"}`
    : "zacznie się po zakończeniu poprzedniego etapu";
  return (
    <div className="mt-1.5 space-y-1.5 pl-7 text-sm">
      {editing ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(api.updatePlanStage(stage.id, { breakDays: Math.max(1, Number(days) || 1), breakStartedOn: start || null }));
            setEditing(false);
          }}
        >
          <div className="space-y-1">
            <Label htmlFor={`bd-${stage.id}`}>Dni przerwy</Label>
            <Input id={`bd-${stage.id}`} type="number" min={1} max={730} className="h-8 w-24" value={days} onChange={(e) => setDays(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`bs-${stage.id}`}>Początek (pusty: po poprzednim etapie)</Label>
            <Input id={`bs-${stage.id}`} type="date" className="h-8 w-40" value={start} onChange={(e) => setStart(e.target.value)} />
          </div>
          <Button type="submit" size="sm">
            Zapisz
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
            Anuluj
          </Button>
        </form>
      ) : (
        <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
          <ClockIcon className="size-4" aria-hidden="true" />
          {stage.breakDays} dni · {when}
          {running && <span className="font-medium text-sky-700 dark:text-sky-300">trwa</span>}
          {stage.done && <span>· zakończona</span>}
          {editable && (
            <button type="button" className="text-xs text-primary hover:underline" onClick={() => setEditing(true)}>
              zmień
            </button>
          )}
        </p>
      )}
      {editable && !stage.done && running && (
        <Button size="sm" variant="outline" onClick={() => run(api.updatePlanStage(stage.id, { done: true }))}>
          Zakończ przerwę wcześniej
        </Button>
      )}
      {editable && stage.doneAt && (
        <Button size="sm" variant="ghost" onClick={() => run(api.updatePlanStage(stage.id, { done: false }))}>
          Cofnij zakończenie przerwy
        </Button>
      )}
    </div>
  );
}

function ItemRow({
  item,
  first,
  last,
  editable,
  appointments,
  run,
}: {
  item: PlanItem;
  first: boolean;
  last: boolean;
  editable: boolean;
  appointments: Appointment[];
  run: (p: Promise<unknown>) => void;
}) {
  const [editing, setEditing] = useState(false);
  // Visits that could be the one where it was done: the patient's visits up to today, newest first.
  const visits = useMemo(
    () =>
      appointments
        .filter((a) => a.kind !== "note" && a.status !== "cancelled" && a.status !== "no_show" && a.status !== "deleted" && new Date(a.startsAt) <= new Date(Date.now() + 86_400_000))
        .sort((a, b) => b.startsAt.localeCompare(a.startsAt))
        .slice(0, 30),
    [appointments],
  );
  if (editing) return <EditItemForm item={item} onDone={() => setEditing(false)} run={run} />;
  const done = Boolean(item.doneAt);
  return (
    <li className="group flex flex-wrap items-center gap-x-2 gap-y-1 rounded px-1 py-0.5 text-sm hover:bg-muted/50">
      <label className="flex min-w-0 flex-1 items-center gap-2">
        <input
          type="checkbox"
          className="size-4 shrink-0"
          checked={done}
          disabled={!editable}
          onChange={(e) => run(api.updatePlanItem(item.id, { done: e.target.checked }))}
          aria-label={`${item.name}: ${done ? "wykonane" : "do wykonania"}`}
        />
        <span className={done ? "text-muted-foreground line-through decoration-muted-foreground/60" : ""}>{item.name}</span>
        {item.teeth.length > 0 && (
          <span className="flex flex-wrap gap-1">
            {item.teeth.map((t) => (
              <span key={t} className="rounded border border-border px-1 text-xs tabular-nums" title={`Ząb ${t}`}>
                {t}
              </span>
            ))}
          </span>
        )}
      </label>
      {item.notes && <span className="w-full pl-6 text-xs text-muted-foreground">{item.notes}</span>}
      {done && (
        <span className="flex items-center gap-1 pl-6 text-xs text-muted-foreground sm:pl-0">
          {item.appointmentStartsAt ? `na wizycie ${visitFmt.format(new Date(item.appointmentStartsAt))}` : `wykonano ${whenFmt.format(new Date(item.doneAt!))}`}
          {item.doneByName ? ` · ${item.doneByName}` : ""}
          {editable && visits.length > 0 && (
            <select
              aria-label="Wizyta, na której wykonano"
              className="ml-1 h-6 max-w-44 rounded border border-input bg-surface px-1 text-xs"
              value={item.appointmentId ?? ""}
              onChange={(e) => run(api.updatePlanItem(item.id, { appointmentId: e.target.value ? Number(e.target.value) : null }))}
            >
              <option value="">wizyta…</option>
              {visits.map((v) => (
                <option key={v.id} value={v.id}>
                  {visitFmt.format(new Date(v.startsAt))}
                </option>
              ))}
            </select>
          )}
        </span>
      )}
      {editable && (
        <span className="flex items-center gap-0.5 opacity-60 group-hover:opacity-100 pointer-coarse:opacity-100">
          <button type="button" className="px-1 text-xs text-primary hover:underline" onClick={() => setEditing(true)}>
            edytuj
          </button>
          <Button size="icon" variant="ghost" aria-label="Wyżej" disabled={first} onClick={() => run(api.updatePlanItem(item.id, { move: "up" }))}>
            <ArrowUpIcon aria-hidden="true" />
          </Button>
          <Button size="icon" variant="ghost" aria-label="Niżej" disabled={last} onClick={() => run(api.updatePlanItem(item.id, { move: "down" }))}>
            <ArrowDownIcon aria-hidden="true" />
          </Button>
          <Button size="icon" variant="ghost" aria-label="Usuń procedurę" onClick={() => run(api.deletePlanItem(item.id))}>
            <TrashIcon aria-hidden="true" />
          </Button>
        </span>
      )}
    </li>
  );
}

function TeethField({ id, value, onChange, error }: { id: string; value: string; onChange: (v: string) => void; error: string | null }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>Zęby (FDI)</Label>
      <Input id={id} className="h-8 w-32" value={value} onChange={(e) => onChange(e.target.value)} placeholder="np. 36, 37" aria-invalid={Boolean(error)} />
    </div>
  );
}

function AddItemForm({ stageId, services, onDone, run }: { stageId: number; services: Service[]; onDone: () => void; run: (p: Promise<unknown>) => void }) {
  const [name, setName] = useState("");
  const [teeth, setTeeth] = useState("");
  const [error, setError] = useState<string | null>(null);
  const listId = `services-${stageId}`;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseTeeth(teeth);
    if (parsed.invalid.length) return setError(`To nie są numery zębów (FDI): ${parsed.invalid.join(", ")}.`);
    const service = services.find((s) => s.name === name.trim());
    run(api.addPlanItem(stageId, { name: name.trim(), teeth: parsed.teeth, serviceId: service?.id ?? null }));
    setName("");
    setTeeth("");
    setError(null);
  };
  return (
    <li>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2 rounded-md bg-muted/40 p-2">
        <div className="min-w-48 flex-1 space-y-1">
          <Label htmlFor={`item-${stageId}`}>Procedura</Label>
          <Input id={`item-${stageId}`} className="h-8" list={listId} required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder="z cennika lub własna nazwa" autoFocus />
          <datalist id={listId}>
            {services.map((s) => (
              <option key={s.id} value={s.name} />
            ))}
          </datalist>
        </div>
        <TeethField id={`teeth-${stageId}`} value={teeth} onChange={setTeeth} error={error} />
        <Button type="submit" size="sm" disabled={!name.trim()}>
          Dodaj
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Gotowe
        </Button>
        {error && <p className="w-full text-xs text-destructive">{error}</p>}
      </form>
    </li>
  );
}

function EditItemForm({ item, onDone, run }: { item: PlanItem; onDone: () => void; run: (p: Promise<unknown>) => void }) {
  const [name, setName] = useState(item.name);
  const [teeth, setTeeth] = useState(item.teeth.join(", "));
  const [notes, setNotes] = useState(item.notes ?? "");
  const [error, setError] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseTeeth(teeth);
    if (parsed.invalid.length) return setError(`To nie są numery zębów (FDI): ${parsed.invalid.join(", ")}.`);
    run(api.updatePlanItem(item.id, { name: name.trim(), teeth: parsed.teeth, notes: notes.trim() || null }));
    onDone();
  };
  return (
    <li>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2 rounded-md bg-muted/40 p-2">
        <div className="min-w-48 flex-1 space-y-1">
          <Label htmlFor={`ei-${item.id}`}>Procedura</Label>
          <Input id={`ei-${item.id}`} className="h-8" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <TeethField id={`et-${item.id}`} value={teeth} onChange={setTeeth} error={error} />
        <div className="w-full space-y-1">
          <Label htmlFor={`en-${item.id}`}>Uwagi</Label>
          <Input id={`en-${item.id}`} className="h-8" maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        <Button type="submit" size="sm">
          Zapisz
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Anuluj
        </Button>
        {error && <p className="w-full text-xs text-destructive">{error}</p>}
      </form>
    </li>
  );
}

function AddStageForm({ planId, kind, onDone, run }: { planId: number; kind: "treatment" | "break"; onDone: () => void; run: (p: Promise<unknown>) => void }) {
  const isBreak = kind === "break";
  const [name, setName] = useState(isBreak ? BREAK_PRESETS[0].name : "");
  const [days, setDays] = useState(String(isBreak ? BREAK_PRESETS[0].days : ""));
  const [start, setStart] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run(
      api.addPlanStage(
        planId,
        isBreak ? { name: name.trim(), kind: "break", breakDays: Math.max(1, Number(days) || 1), breakStartedOn: start || null } : { name: name.trim() },
      ),
    );
    onDone();
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2 rounded-md border border-border p-3">
      <div className="min-w-56 flex-1 space-y-1">
        <Label htmlFor={`stage-${planId}`}>{isBreak ? "Przerwa terapeutyczna" : "Nazwa etapu"}</Label>
        <Input
          id={`stage-${planId}`}
          className="h-8"
          list={isBreak ? `breaks-${planId}` : undefined}
          required
          maxLength={200}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            const preset = BREAK_PRESETS.find((b) => b.name === e.target.value);
            if (preset) setDays(String(preset.days));
          }}
          placeholder={isBreak ? undefined : "np. Leczenie zachowawcze, Chirurgia, Protetyka"}
          autoFocus
        />
        {isBreak && (
          <datalist id={`breaks-${planId}`}>
            {BREAK_PRESETS.map((b) => (
              <option key={b.name} value={b.name}>
                {b.days} dni
              </option>
            ))}
          </datalist>
        )}
      </div>
      {isBreak && (
        <>
          <div className="space-y-1">
            <Label htmlFor={`days-${planId}`}>Dni</Label>
            <Input id={`days-${planId}`} type="number" min={1} max={730} required className="h-8 w-20" value={days} onChange={(e) => setDays(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`start-${planId}`}>Od (opcjonalnie)</Label>
            <Input id={`start-${planId}`} type="date" className="h-8 w-40" value={start} onChange={(e) => setStart(e.target.value)} />
          </div>
        </>
      )}
      <Button type="submit" size="sm" disabled={!name.trim()}>
        Dodaj
      </Button>
      <Button size="sm" variant="ghost" onClick={onDone}>
        Anuluj
      </Button>
      {isBreak && <p className="w-full text-xs text-muted-foreground">Bez daty przerwa zaczyna się, gdy zostanie zakończony etap przed nią. W czasie przerwy pacjent nie trafia na listę „Przerwali leczenie”.</p>}
    </form>
  );
}

// ---- Contacts ------------------------------------------------------------------------------------------

/** Reception's contacts with the patient about this plan, the form to record one, and the reminder text. */
export function Contacts({ plan, run, compact = false }: { plan: Pick<TreatmentPlan, "id" | "status" | "contacts">; run: (p: Promise<unknown>) => void; compact?: boolean }) {
  const [mode, setMode] = useState<"contact" | "sms" | null>(null);
  return (
    <section className={compact ? "space-y-2" : "space-y-2 border-t border-border pt-3"}>
      <div className="flex flex-wrap items-center gap-2">
        {!compact && <h4 className="text-sm font-medium">Kontakt z pacjentem</h4>}
        {plan.status === "active" && (
          <div className="flex gap-1 sm:ml-auto">
            <Button size="sm" variant={mode === "contact" ? "primary" : "outline"} onClick={() => setMode(mode === "contact" ? null : "contact")}>
              Odnotuj kontakt
            </Button>
            <Button size="sm" variant={mode === "sms" ? "primary" : "outline"} onClick={() => setMode(mode === "sms" ? null : "sms")}>
              Przypomnij SMS-em
            </Button>
          </div>
        )}
      </div>
      {mode === "contact" && (
        <ContactForm
          planId={plan.id}
          onDone={() => setMode(null)}
          run={run}
        />
      )}
      {mode === "sms" && <ReminderForm planId={plan.id} onDone={() => setMode(null)} run={run} />}
      {plan.contacts.length > 0 ? (
        <ul className="space-y-1 text-sm">
          {plan.contacts.map((c) => (
            <li key={c.id} className="flex flex-wrap gap-x-2 text-sm">
              <span className="text-xs text-muted-foreground tabular-nums">{contactFmt.format(new Date(c.at))}</span>
              <span className="font-medium">{CHANNEL_LABEL[c.channel]}</span>
              <span>{OUTCOME_LABEL[c.outcome]}</span>
              {c.note && <span className="text-muted-foreground">· {c.note}</span>}
              {c.nextContactOn && <span className="text-amber-700 dark:text-amber-300">· ponownie {formatPlanDay(c.nextContactOn)}</span>}
              {c.userName && <span className="text-xs text-muted-foreground">({c.userName})</span>}
            </li>
          ))}
        </ul>
      ) : (
        !compact && <p className="text-xs text-muted-foreground">Brak odnotowanych kontaktów.</p>
      )}
    </section>
  );
}

const QUICK_DAYS = [7, 14, 30];

function NextContactField({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const today = todayInClinic();
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>Zadzwonić ponownie</Label>
      <div className="flex flex-wrap items-center gap-1">
        <Input id={id} type="date" min={addDays(today, 1)} className="h-8 w-40" value={value} onChange={(e) => onChange(e.target.value)} />
        {QUICK_DAYS.map((d) => (
          <Button key={d} size="sm" variant="ghost" onClick={() => onChange(addDays(today, d))}>
            +{d} dni
          </Button>
        ))}
      </div>
    </div>
  );
}

function ContactForm({ planId, onDone, run }: { planId: number; onDone: () => void; run: (p: Promise<unknown>) => void }) {
  const [channel, setChannel] = useState<ContactChannel>("phone");
  const [outcome, setOutcome] = useState<ContactOutcome>("reached");
  const [note, setNote] = useState("");
  const [next, setNext] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run(api.addPlanContact(planId, { channel, outcome, note: note.trim() || null, nextContactOn: next || null }));
    onDone();
  };
  return (
    <form onSubmit={submit} className="space-y-2 rounded-md bg-muted/40 p-3">
      <div className="flex flex-wrap gap-2">
        <div className="space-y-1">
          <Label htmlFor={`ch-${planId}`}>Forma</Label>
          <Select id={`ch-${planId}`} className="h-8 w-36" value={channel} onChange={(e) => setChannel(e.target.value as ContactChannel)}>
            {(Object.keys(CHANNEL_LABEL) as ContactChannel[]).map((c) => (
              <option key={c} value={c}>
                {CHANNEL_LABEL[c]}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`oc-${planId}`}>Wynik</Label>
          <Select id={`oc-${planId}`} className="h-8 w-48" value={outcome} onChange={(e) => setOutcome(e.target.value as ContactOutcome)}>
            {(Object.keys(OUTCOME_LABEL) as ContactOutcome[]).map((o) => (
              <option key={o} value={o}>
                {OUTCOME_LABEL[o]}
              </option>
            ))}
          </Select>
        </div>
        <NextContactField id={`nc-${planId}`} value={next} onChange={setNext} />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`note-${planId}`}>Notatka</Label>
        <Input id={`note-${planId}`} className="h-8" maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="np. oddzwoni po urlopie, prosi o termin po 15-tej" />
      </div>
      <div className="flex gap-2">
        <Button type="submit" size="sm">
          Zapisz kontakt
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Anuluj
        </Button>
      </div>
      {outcome === "declined" && (
        <p className="text-xs text-muted-foreground">Jeśli pacjent rezygnuje, lekarz może anulować plan; do tego czasu pacjent zostaje na liście.</p>
      )}
    </form>
  );
}

function ReminderForm({ planId, onDone, run }: { planId: number; onDone: () => void; run: (p: Promise<unknown>) => void }) {
  const [draft, setDraft] = useState<{ phone: string | null; smsConsent: boolean; canSend: boolean } | null>(null);
  const [text, setText] = useState("");
  const [next, setNext] = useState(addDays(todayInClinic(), 14));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    api
      .planReminder(planId)
      .then((d) => {
        setDraft(d);
        setText(d.text);
      })
      .catch((e: Error) => setError(e.message));
  }, [planId]);
  const len = smsLength(text.trim());
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.sendPlanReminder(planId, text, next || null);
      run(Promise.resolve());
      if (r.sending) setSending(true);
      else onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  if (!draft) return error ? <p className="text-sm text-destructive">{error}</p> : <p className="text-sm text-muted-foreground">Ładowanie…</p>;
  if (sending) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/40 p-3 text-sm">
        <span>SMS do pacjenta ({draft.phone}) jest wysyłany. Kontakt pojawi się na liście, gdy SMS wyjdzie.</span>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Zamknij
        </Button>
      </div>
    );
  }
  const blocked: ReactNode = !draft.canSend
    ? "Wysyłka SMS nie jest skonfigurowana."
    : !draft.phone
      ? "Pacjent nie ma prawidłowego numeru telefonu."
      : null;
  return (
    <form onSubmit={submit} className="space-y-2 rounded-md bg-muted/40 p-3">
      <p className="text-xs text-muted-foreground">
        Na numer {draft.phone ?? "—"}
        {!draft.smsConsent && " · pacjent nie ma zgody na przypomnienia SMS"}. Wysłany SMS trafi też do „Łączność” na karcie.
      </p>
      <textarea rows={3} maxLength={SMS_TEXT_MAX} className={textarea} value={text} onChange={(e) => setText(e.target.value)} aria-label="Treść SMS-a" />
      <p className="text-xs text-muted-foreground">
        {len.chars} znaków · {len.parts} SMS{len.parts === 1 ? "" : len.parts < 5 ? "-y" : "-ów"}
      </p>
      <NextContactField id={`rn-${planId}`} value={next} onChange={setNext} />
      {(error || blocked) && <p className="text-sm text-destructive">{error ?? blocked}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || Boolean(blocked) || !text.trim()}>
          {busy ? "Wysyłanie…" : "Wyślij przypomnienie"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Anuluj
        </Button>
      </div>
    </form>
  );
}
