// "Plan leczenia": the doctor's plan for a patient, apart from the visit history, ticked off as it is
// carried out, and watched by reception: patients who stopped coming in the middle of a plan show up on
// the "Plany leczenia" list, where reception records each contact and sends a reminder text.
import type { FastifyInstance, FastifyReply, preHandlerAsyncHookHandler } from "fastify";
import { audit, type Db } from "./db.js";
import { loadDentalEntries } from "./dental.js";
import { normalizePhone } from "./phone.js";
import { repeatedText, type PatientTexts } from "./patient-texts.js";
import { loadSmsTexts } from "./reminders.js";
import { renderSmsText, SMS_TEXT_MAX } from "./sms-texts.js";
import { CLINIC_TZ } from "./settings.js";

export type PlanStatus = "active" | "completed" | "cancelled";
export type StageKind = "treatment" | "break";
export type ContactChannel = "phone" | "sms" | "visit" | "other";
export type ContactOutcome = "reached" | "no_answer" | "booked" | "declined" | "sent";

/**
 * Where an active plan stands, for the list reception works through:
 * - on_break: in a planned therapeutic pause (e.g. osseointegration) that has not ended yet;
 * - scheduled: the patient has a visit booked;
 * - follow_up: reception spoke with the patient and set a day to try again, still ahead;
 * - in_progress: no visit booked, but the last activity is recent;
 * - stalled: no visit booked for longer than the allowed gap ("przerwali leczenie").
 */
export type PlanState = "completed" | "cancelled" | "on_break" | "scheduled" | "follow_up" | "in_progress" | "stalled";

/** How long a patient in the middle of a plan may go without a visit booked before they count as stalled. */
export const DEFAULT_STALL_DAYS = 60;

/** FDI tooth numbers: permanent 11–48, deciduous 51–85. */
export const TOOTH_PATTERN = "^([1-4][1-8]|[5-8][1-5])$";
const TOOTH = new RegExp(TOOTH_PATTERN);
export const isTooth = (t: string) => TOOTH.test(t);

export interface StageFacts {
  kind: StageKind;
  doneAt: Date | null;
  breakDays: number | null;
  /** "YYYY-MM-DD". */
  breakStartedOn: string | null;
  items: { doneAt: Date | null }[];
}

const DAY_MS = 86_400_000;
const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: CLINIC_TZ, year: "numeric", month: "2-digit", day: "2-digit" });
/** The clinic's calendar day of a moment, "YYYY-MM-DD". */
export const clinicDay = (d: Date) => dayFmt.format(d);
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const maxDate = (dates: (Date | null | undefined)[]) =>
  dates.reduce<Date | null>((m, d) => (d && (!m || d > m) ? d : m), null);

export interface StageProgress {
  done: boolean;
  /** When it was finished (a break: the day it ends), for the next stage and "last activity". */
  doneOn: string | null;
  /** Breaks: the first and last day of the pause, once it has started. */
  breakStartsOn: string | null;
  breakEndsOn: string | null;
}

/**
 * Works out each stage in order. A treatment stage is done when ticked by hand or when it has
 * procedures and all are done. A break starts on the day set by hand, or on the day the stage before it
 * was finished (the plan's first stage: the day the plan was made), and is done once its days have
 * passed, or when ticked by hand.
 */
export function stageProgress(stages: StageFacts[], planCreatedOn: string, today: string): StageProgress[] {
  const out: StageProgress[] = [];
  let previousDoneOn: string | null = planCreatedOn;
  for (const s of stages) {
    if (s.kind === "break") {
      const startsOn: string | null = s.breakStartedOn ?? previousDoneOn;
      const endsOn: string | null = startsOn && s.breakDays ? addDays(startsOn, s.breakDays) : null;
      const done: boolean = Boolean(s.doneAt) || Boolean(endsOn && endsOn <= today);
      const doneOn: string | null = s.doneAt ? clinicDay(s.doneAt) : done ? endsOn : null;
      out.push({ done, doneOn, breakStartsOn: startsOn, breakEndsOn: endsOn });
      previousDoneOn = doneOn;
    } else {
      const allItems = s.items.length > 0 && s.items.every((i) => i.doneAt);
      const done = Boolean(s.doneAt) || allItems;
      const last = s.doneAt ?? (allItems ? maxDate(s.items.map((i) => i.doneAt)) : null);
      const doneOn = done && last ? clinicDay(last) : null;
      out.push({ done, doneOn, breakStartsOn: null, breakEndsOn: null });
      previousDoneOn = doneOn;
    }
  }
  return out;
}

export interface PlanFacts {
  status: PlanStatus;
  createdAt: Date;
  stages: StageFacts[];
  /** The patient's next booked visit (booked, confirmed or arrived, from now on). */
  nextVisitAt: Date | null;
  /** The patient's last visit that took place (since the plan was made). */
  lastVisitAt: Date | null;
  /** From the latest contact: try again on this day. */
  nextContactOn: string | null;
}

export interface PlanMonitor {
  state: PlanState;
  /** Procedures done out of all, for the progress bar. */
  done: number;
  total: number;
  /** The last thing that happened in the plan: a procedure, a visit, a break that ended, or the plan made. */
  lastActivityOn: string;
  /** stalled: since when; on_break: the day the pause ends; follow_up: the day to call again. */
  dueOn: string | null;
}

export function planMonitor(p: PlanFacts, today: string, stallDays = DEFAULT_STALL_DAYS): PlanMonitor {
  const createdOn = clinicDay(p.createdAt);
  const progress = stageProgress(p.stages, createdOn, today);
  const items = p.stages.flatMap((s) => s.items);
  const done = items.filter((i) => i.doneAt).length;
  const lastActivity = maxDate([p.lastVisitAt, ...items.map((i) => i.doneAt), ...p.stages.map((s) => s.doneAt)]);
  const ends = progress.map((s) => s.breakEndsOn).filter((d): d is string => Boolean(d && d <= today));
  const lastActivityOn = [createdOn, lastActivity ? clinicDay(lastActivity) : "", ...ends].sort().at(-1)!;
  const base = { done, total: items.length, lastActivityOn };
  if (p.status !== "active") return { ...base, state: p.status, dueOn: null };
  const current = progress.findIndex((s) => !s.done);
  // Everything done but not closed yet (e.g. the last break ended on its own): nothing to chase.
  if (current < 0 && progress.length > 0) return { ...base, state: "completed", dueOn: null };
  if (current >= 0 && p.stages[current].kind === "break") {
    const s = progress[current];
    if (s.breakStartsOn && s.breakEndsOn && s.breakStartsOn <= today) return { ...base, state: "on_break", dueOn: s.breakEndsOn };
  }
  if (p.nextVisitAt) return { ...base, state: "scheduled", dueOn: clinicDay(p.nextVisitAt) };
  if (p.nextContactOn && p.nextContactOn > today) return { ...base, state: "follow_up", dueOn: p.nextContactOn };
  const stallOn = addDays(lastActivityOn, stallDays);
  if (stallOn <= today) return { ...base, state: "stalled", dueOn: stallOn };
  return { ...base, state: "in_progress", dueOn: stallOn };
}

/** All stages done (a cancelled plan stays cancelled). Breaks still running do not count as done. */
export function allDone(stages: StageFacts[], planCreatedOn: string, today: string): boolean {
  return stages.length > 0 && stageProgress(stages, planCreatedOn, today).every((s) => s.done);
}

// ---------------------------------------------------------------------------------------------------

type Guards = { read: preHandlerAsyncHookHandler; plan: preHandlerAsyncHookHandler; contact: preHandlerAsyncHookHandler };

const idParams = { type: "object", properties: { id: { type: "integer" } } } as const;
const teethSchema = { type: "array", maxItems: 32, items: { type: "string", pattern: TOOTH_PATTERN } } as const;
const itemProps = {
  name: { type: "string", minLength: 1, maxLength: 200 },
  serviceId: { type: ["integer", "null"] },
  teeth: teethSchema,
  notes: { type: ["string", "null"], maxLength: 2000 },
} as const;
const itemSchema = { type: "object", additionalProperties: false, required: ["name"], properties: itemProps } as const;
const stageProps = {
  name: { type: "string", minLength: 1, maxLength: 200 },
  kind: { type: "string", enum: ["treatment", "break"] },
  breakDays: { type: ["integer", "null"], minimum: 1, maximum: 730 },
  breakStartedOn: { type: ["string", "null"], format: "date" },
} as const;
const stageSchema = {
  type: "object",
  additionalProperties: false,
  required: ["name"],
  properties: { ...stageProps, items: { type: "array", maxItems: 100, items: itemSchema } },
} as const;

interface ItemInput {
  name: string;
  serviceId?: number | null;
  teeth?: string[];
  notes?: string | null;
}
interface StageInput {
  name: string;
  kind?: StageKind;
  breakDays?: number | null;
  breakStartedOn?: string | null;
  items?: ItemInput[];
}

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}
const send = (reply: FastifyReply, e: unknown) => {
  if (e instanceof HttpError) return reply.code(e.statusCode).send({ error: e.message });
  throw e;
};

const today = () => clinicDay(new Date());

/** Rows under their key, in the order they came. */
function groupBy<T>(rows: T[], key: (row: T) => number): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group) group.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
}

const uniqTeeth = (teeth: string[] | undefined) => [...new Set(teeth ?? [])].sort();

function checkStage(s: StageInput) {
  const kind = s.kind ?? "treatment";
  if (kind === "break" && !s.breakDays) throw new HttpError(400, "Podaj, ile dni trwa przerwa.");
  if (kind === "treatment" && (s.breakDays || s.breakStartedOn)) throw new HttpError(400, "Długość przerwy podaje się tylko dla przerwy.");
  if (kind === "break" && s.items?.length) throw new HttpError(400, "Przerwa nie ma procedur.");
}

export function registerTreatmentPlans(app: FastifyInstance, db: Db, guards: Guards, patientTexts?: PatientTexts) {
  async function insertStage(planId: number, s: StageInput, position: number) {
    checkStage(s);
    const kind = s.kind ?? "treatment";
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO treatment_plan_stages (plan_id, position, name, kind, break_days, break_started_on)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [planId, position, s.name.trim(), kind, kind === "break" ? s.breakDays : null, kind === "break" ? (s.breakStartedOn ?? null) : null],
    );
    for (const [i, item] of (s.items ?? []).entries()) await insertItem(rows[0].id, item, i);
    return rows[0].id;
  }
  async function insertItem(stageId: number, item: ItemInput, position: number) {
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO treatment_plan_items (stage_id, position, name, service_id, teeth, notes)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [stageId, position, item.name.trim(), item.serviceId ?? null, uniqTeeth(item.teeth), item.notes?.trim() || null],
    );
    return rows[0].id;
  }

  /** Plans with their stages, procedures and contacts, and where each stands. */
  async function loadPlans(where: string, params: unknown[], stallDays = DEFAULT_STALL_DAYS) {
    const { rows: plans } = await db.query(
      `SELECT tp.*, st.name AS staff_name, u.name AS created_by_name,
              p.first_name, p.last_name, p.phone,
              (SELECT min(a.starts_at) FROM appointments a
                WHERE a.patient_id = tp.patient_id AND a.kind = 'visit' AND a.starts_at >= now()
                  AND a.status IN ('booked', 'confirmed', 'arrived')) AS next_visit_at,
              (SELECT max(a.starts_at) FROM appointments a
                WHERE a.patient_id = tp.patient_id AND a.kind = 'visit' AND a.starts_at < now()
                  AND a.starts_at >= tp.created_at AND a.status IN ('arrived', 'done')) AS last_visit_at
         FROM treatment_plans tp
         JOIN patients p ON p.id = tp.patient_id
         LEFT JOIN staff st ON st.id = tp.staff_id
         LEFT JOIN users u ON u.id = tp.created_by
        WHERE ${where}
        ORDER BY (tp.status = 'active') DESC, tp.created_at DESC, tp.id DESC`,
      params,
    );
    if (!plans.length) return [];
    const ids = plans.map((p) => p.id);
    const [stages, items, contacts] = await Promise.all([
      db.query(
        `SELECT s.*, u.name AS done_by_name FROM treatment_plan_stages s LEFT JOIN users u ON u.id = s.done_by
          WHERE s.plan_id = ANY($1) ORDER BY s.plan_id, s.position, s.id`,
        [ids],
      ),
      db.query(
        `SELECT i.*, s.plan_id, u.name AS done_by_name, a.starts_at AS appointment_starts_at
           FROM treatment_plan_items i
           JOIN treatment_plan_stages s ON s.id = i.stage_id
           LEFT JOIN users u ON u.id = i.done_by
           LEFT JOIN appointments a ON a.id = i.appointment_id
          WHERE s.plan_id = ANY($1) ORDER BY i.stage_id, i.position, i.id`,
        [ids],
      ),
      db.query(
        `SELECT c.*, u.name AS user_name FROM treatment_plan_contacts c LEFT JOIN users u ON u.id = c.user_id
          WHERE c.plan_id = ANY($1) ORDER BY c.at DESC, c.id DESC`,
        [ids],
      ),
    ]);
    const day = today();
    // Grouped once: searching all rows again for every plan held up every other request when there were many.
    const stagesOf = groupBy(stages.rows, (s) => s.plan_id);
    const itemsOf = groupBy(items.rows, (i) => i.stage_id);
    const contactsOf = groupBy(contacts.rows, (c) => c.plan_id);
    return plans.map((p) => {
      const planStages = (stagesOf.get(p.id) ?? [])
        .map((s) => ({
          id: s.id as number,
          name: s.name as string,
          kind: s.kind as StageKind,
          breakDays: (s.break_days as number | null) ?? null,
          breakStartedOn: (s.break_started_on as string | null) ?? null,
          doneAt: (s.done_at as Date | null) ?? null,
          doneByName: (s.done_by_name as string | null) ?? null,
          items: (itemsOf.get(s.id) ?? [])
            .map((i) => ({
              id: i.id as number,
              name: i.name as string,
              serviceId: (i.service_id as number | null) ?? null,
              teeth: i.teeth as string[],
              notes: (i.notes as string | null) ?? null,
              doneAt: (i.done_at as Date | null) ?? null,
              doneByName: (i.done_by_name as string | null) ?? null,
              appointmentId: (i.appointment_id as number | null) ?? null,
              appointmentStartsAt: (i.appointment_starts_at as Date | null)?.toISOString() ?? null,
            })),
        }));
      const planContacts = (contactsOf.get(p.id) ?? [])
        .map((c) => ({
          id: c.id as number,
          at: (c.at as Date).toISOString(),
          userName: (c.user_name as string | null) ?? null,
          channel: c.channel as ContactChannel,
          outcome: c.outcome as ContactOutcome,
          note: (c.note as string | null) ?? null,
          nextContactOn: (c.next_contact_on as string | null) ?? null,
        }));
      const monitor = planMonitor(
        {
          status: p.status,
          createdAt: p.created_at,
          stages: planStages,
          nextVisitAt: p.next_visit_at ?? null,
          lastVisitAt: p.last_visit_at ?? null,
          nextContactOn: planContacts[0]?.nextContactOn ?? null,
        },
        day,
        stallDays,
      );
      const progress = stageProgress(planStages, clinicDay(p.created_at), day);
      return {
        id: p.id as number,
        patientId: p.patient_id as number,
        patientName: `${p.first_name} ${p.last_name}`,
        patientPhone: (p.phone as string | null) ?? null,
        title: p.title as string,
        staffId: (p.staff_id as number | null) ?? null,
        staffName: (p.staff_name as string | null) ?? null,
        status: p.status as PlanStatus,
        notes: (p.notes as string | null) ?? null,
        statusNote: (p.status_note as string | null) ?? null,
        createdAt: (p.created_at as Date).toISOString(),
        createdByName: (p.created_by_name as string | null) ?? null,
        closedAt: (p.closed_at as Date | null)?.toISOString() ?? null,
        nextVisitAt: (p.next_visit_at as Date | null)?.toISOString() ?? null,
        lastVisitAt: (p.last_visit_at as Date | null)?.toISOString() ?? null,
        ...monitor,
        stages: planStages.map((s, i) => ({
          ...s,
          doneAt: s.doneAt?.toISOString() ?? null,
          items: s.items.map((it) => ({ ...it, doneAt: it.doneAt?.toISOString() ?? null })),
          done: progress[i].done,
          breakStartsOn: progress[i].breakStartsOn,
          breakEndsOn: progress[i].breakEndsOn,
        })),
        contacts: planContacts,
      };
    });
  }

  async function planOf(sql: string, id: number): Promise<{ planId: number; patientId: number; status: PlanStatus }> {
    const { rows } = await db.query(sql, [id]);
    if (!rows[0]) throw new HttpError(404, "Nie ma takiej pozycji planu.");
    return { planId: rows[0].plan_id, patientId: rows[0].patient_id, status: rows[0].status };
  }
  const PLAN_OF_STAGE = `SELECT tp.id AS plan_id, tp.patient_id, tp.status FROM treatment_plan_stages s
                           JOIN treatment_plans tp ON tp.id = s.plan_id WHERE s.id = $1`;
  const PLAN_OF_ITEM = `SELECT tp.id AS plan_id, tp.patient_id, tp.status FROM treatment_plan_items i
                          JOIN treatment_plan_stages s ON s.id = i.stage_id
                          JOIN treatment_plans tp ON tp.id = s.plan_id WHERE i.id = $1`;

  /** After a tick: an active plan with everything done is completed; unticking reopens a completed one. */
  async function settle(planId: number, userId: number) {
    const [plan] = (await db.query("SELECT status, created_at FROM treatment_plans WHERE id = $1", [planId])).rows;
    if (!plan || plan.status === "cancelled") return;
    const stages = (await db.query("SELECT * FROM treatment_plan_stages WHERE plan_id = $1 ORDER BY position, id", [planId])).rows;
    const items = (
      await db.query(
        "SELECT i.stage_id, i.done_at FROM treatment_plan_items i JOIN treatment_plan_stages s ON s.id = i.stage_id WHERE s.plan_id = $1",
        [planId],
      )
    ).rows;
    const facts: StageFacts[] = stages.map((s) => ({
      kind: s.kind,
      doneAt: s.done_at,
      breakDays: s.break_days,
      breakStartedOn: s.break_started_on,
      items: items.filter((i) => i.stage_id === s.id).map((i) => ({ doneAt: i.done_at })),
    }));
    const finished = allDone(facts, clinicDay(plan.created_at), today());
    const next = finished ? "completed" : "active";
    if (next !== plan.status) {
      await db.query(
        `UPDATE treatment_plans SET status = $2, closed_at = CASE WHEN $2 = 'active' THEN NULL ELSE now() END, updated_at = now() WHERE id = $1`,
        [planId, next],
      );
      await audit(db, userId, finished ? "treatment_plan.complete" : "treatment_plan.reopen", "treatment_plan", planId, { automatic: true });
    }
  }
  const touch = (planId: number) => db.query("UPDATE treatment_plans SET updated_at = now() WHERE id = $1", [planId]);

  // ---- Reading ----------------------------------------------------------------------------------

  app.get<{ Params: { id: number } }>(
    "/api/patients/:id/treatment-plans",
    { config: { access: "staff" }, preHandler: guards.read, schema: { params: idParams } },
    async (req) => loadPlans("tp.patient_id = $1", [req.params.id]),
  );

  app.get<{ Params: { id: number } }>(
    "/api/treatment-plans/:id",
    { config: { access: "staff" }, preHandler: guards.read, schema: { params: idParams } },
    async (req, reply) => {
      const [plan] = await loadPlans("tp.id = $1", [req.params.id]);
      return plan ?? reply.code(404).send({ error: "Nie ma takiego planu." });
    },
  );

  // One plan to print and show the patient ("Drukuj" on the plan): the plan, who the patient is and the
  // dental chart drawn beside it. Logged on the patient as a printout, like the printed card: a paper
  // copy of health data leaves the system.
  app.get<{ Params: { id: number } }>(
    "/api/treatment-plans/:id/print",
    { config: { access: "staff", audited: true }, preHandler: guards.read, schema: { params: idParams } },
    async (req, reply) => {
      const [plan] = await loadPlans("tp.id = $1", [req.params.id]);
      if (!plan) return reply.code(404).send({ error: "Nie ma takiego planu." });
      const { rows } = await db.query(
        "SELECT first_name, last_name, birth_date, pesel, card_number FROM patients WHERE id = $1",
        [plan.patientId],
      );
      await audit(db, req.user!.id, "patient.plan_print", "patient", plan.patientId, { planId: plan.id, title: plan.title });
      const p = rows[0];
      return {
        plan,
        patient: {
          firstName: p.first_name,
          lastName: p.last_name,
          birthDate: p.birth_date ?? null,
          pesel: p.pesel ?? null,
          cardNumber: p.card_number ?? null,
        },
        dentalEntries: await loadDentalEntries(db, plan.patientId),
      };
    },
  );

  // The monitoring list: active plans (or all), with where each stands. "stalled" = przerwali leczenie.
  // With counts=true also how many active plans stand where, from the same load; without it the bare list,
  // as pages opened before counts existed expect.
  app.get<{ Querystring: { state?: string; days?: number; staffId?: number; counts?: boolean } }>(
    "/api/treatment-plans",
    {
      config: { access: "staff" },
      preHandler: guards.read,
      schema: {
        querystring: {
          type: "object",
          properties: {
            state: { type: "string", enum: ["stalled", "follow_up", "on_break", "scheduled", "in_progress", "active", "completed", "cancelled"] },
            days: { type: "integer", minimum: 7, maximum: 730 },
            staffId: { type: "integer" },
            counts: { type: "boolean" },
          },
        },
      },
    },
    async (req) => {
      const state = req.query.state ?? "stalled";
      const closed = state === "completed" || state === "cancelled";
      const load = (status: string) => {
        const params: unknown[] = [status];
        let where = "tp.status = $1";
        if (req.query.staffId) {
          params.push(req.query.staffId);
          where += ` AND tp.staff_id = $${params.length}`;
        }
        return loadPlans(where, params, req.query.days ?? DEFAULT_STALL_DAYS);
      };
      const plans = await load(closed ? state : "active");
      const list = closed || state === "active" ? plans : plans.filter((p) => p.state === state);
      // Longest-waiting first for the stalled list; soonest first for the rest.
      list.sort((a, b) => (a.dueOn ?? "").localeCompare(b.dueOn ?? ""));
      const rows = list.map(({ stages: _s, contacts, ...p }) => ({ ...p, lastContact: contacts[0] ?? null, contacts: contacts.length }));
      if (!req.query.counts) return rows;
      const counts: Partial<Record<PlanState, number>> = {};
      for (const p of closed ? await load("active") : plans) counts[p.state] = (counts[p.state] ?? 0) + 1;
      return { rows, counts };
    },
  );

  // ---- The plan ------------------------------------------------------------------------------------

  app.post<{ Params: { id: number }; Body: { title: string; staffId?: number | null; notes?: string | null; stages?: StageInput[] } }>(
    "/api/patients/:id/treatment-plans",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.plan,
      schema: {
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["title"],
          properties: {
            title: { type: "string", minLength: 1, maxLength: 200 },
            staffId: { type: ["integer", "null"] },
            notes: { type: ["string", "null"], maxLength: 4000 },
            stages: { type: "array", maxItems: 30, items: stageSchema },
          },
        },
      },
    },
    async (req, reply) => {
      try {
        const b = req.body;
        for (const s of b.stages ?? []) checkStage(s);
        const patient = (await db.query("SELECT id FROM patients WHERE id = $1", [req.params.id])).rows[0];
        if (!patient) throw new HttpError(404, "Nie ma takiego pacjenta.");
        // A doctor writing their own plan leads it, unless they pick someone else.
        const staffId = b.staffId !== undefined ? b.staffId : (req.user!.staffId ?? null);
        const { rows } = await db.query<{ id: number }>(
          `INSERT INTO treatment_plans (patient_id, title, staff_id, notes, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [req.params.id, b.title.trim(), staffId, b.notes?.trim() || null, req.user!.id],
        );
        const planId = rows[0].id;
        for (const [i, s] of (b.stages ?? []).entries()) await insertStage(planId, s, i);
        await audit(db, req.user!.id, "treatment_plan.create", "treatment_plan", planId, { patientId: req.params.id, title: b.title, staffId });
        return reply.code(201).send({ id: planId });
      } catch (e) {
        return send(reply, e);
      }
    },
  );

  app.patch<{ Params: { id: number }; Body: { title?: string; staffId?: number | null; notes?: string | null; status?: PlanStatus; statusNote?: string | null } }>(
    "/api/treatment-plans/:id",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.plan,
      schema: {
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            title: { type: "string", minLength: 1, maxLength: 200 },
            staffId: { type: ["integer", "null"] },
            notes: { type: ["string", "null"], maxLength: 4000 },
            status: { type: "string", enum: ["active", "completed", "cancelled"] },
            statusNote: { type: ["string", "null"], maxLength: 1000 },
          },
        },
      },
    },
    async (req, reply) => {
      const current = (await db.query("SELECT * FROM treatment_plans WHERE id = $1", [req.params.id])).rows[0];
      if (!current) return reply.code(404).send({ error: "Nie ma takiego planu." });
      const b = req.body;
      const sets: string[] = [];
      const values: unknown[] = [req.params.id];
      const set = (column: string, value: unknown) => {
        values.push(value);
        sets.push(`${column} = $${values.length}`);
      };
      if (b.title !== undefined) set("title", b.title.trim());
      if (b.staffId !== undefined) set("staff_id", b.staffId);
      if (b.notes !== undefined) set("notes", b.notes?.trim() || null);
      if (b.statusNote !== undefined) set("status_note", b.statusNote?.trim() || null);
      if (b.status !== undefined && b.status !== current.status) {
        set("status", b.status);
        sets.push(b.status === "active" ? "closed_at = NULL" : "closed_at = now()");
      }
      if (sets.length) await db.query(`UPDATE treatment_plans SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`, values);
      await audit(db, req.user!.id, "treatment_plan.update", "treatment_plan", req.params.id, { patientId: current.patient_id, ...b });
      return { ok: true };
    },
  );

  // Deleting is for a plan written by mistake: once something was done or the patient was contacted,
  // the plan is cancelled instead, so its history stays.
  app.delete<{ Params: { id: number } }>(
    "/api/treatment-plans/:id",
    { config: { access: "staff", audited: true }, preHandler: guards.plan, schema: { params: idParams } },
    async (req, reply) => {
      const { rows } = await db.query(
        `SELECT tp.patient_id, tp.title,
                EXISTS (SELECT 1 FROM treatment_plan_items i JOIN treatment_plan_stages s ON s.id = i.stage_id
                         WHERE s.plan_id = tp.id AND i.done_at IS NOT NULL)
                OR EXISTS (SELECT 1 FROM treatment_plan_stages s WHERE s.plan_id = tp.id AND s.done_at IS NOT NULL)
                OR EXISTS (SELECT 1 FROM treatment_plan_contacts c WHERE c.plan_id = tp.id) AS used
           FROM treatment_plans tp WHERE tp.id = $1`,
        [req.params.id],
      );
      if (!rows[0]) return reply.code(404).send({ error: "Nie ma takiego planu." });
      if (rows[0].used) return reply.code(409).send({ error: "W planie są już wykonane procedury lub kontakty: zamiast usuwać, anuluj plan." });
      await db.query("DELETE FROM treatment_plans WHERE id = $1", [req.params.id]);
      await audit(db, req.user!.id, "treatment_plan.delete", "treatment_plan", req.params.id, { patientId: rows[0].patient_id, title: rows[0].title });
      return { ok: true };
    },
  );

  // ---- Stages --------------------------------------------------------------------------------------

  app.post<{ Params: { id: number }; Body: StageInput }>(
    "/api/treatment-plans/:id/stages",
    { config: { access: "staff", audited: true }, preHandler: guards.plan, schema: { params: idParams, body: stageSchema } },
    async (req, reply) => {
      try {
        const plan = (await db.query("SELECT id, patient_id FROM treatment_plans WHERE id = $1", [req.params.id])).rows[0];
        if (!plan) throw new HttpError(404, "Nie ma takiego planu.");
        const { rows } = await db.query<{ n: number }>(
          "SELECT coalesce(max(position) + 1, 0)::int AS n FROM treatment_plan_stages WHERE plan_id = $1",
          [req.params.id],
        );
        const id = await insertStage(req.params.id, req.body, rows[0].n);
        await touch(req.params.id);
        await settle(req.params.id, req.user!.id);
        await audit(db, req.user!.id, "treatment_plan.stage_add", "treatment_plan", req.params.id, { patientId: plan.patient_id, stageId: id, name: req.body.name });
        return reply.code(201).send({ id });
      } catch (e) {
        return send(reply, e);
      }
    },
  );

  app.patch<{ Params: { id: number }; Body: { name?: string; breakDays?: number; breakStartedOn?: string | null; done?: boolean; move?: "up" | "down" } }>(
    "/api/treatment-plan-stages/:id",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.plan,
      schema: {
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            name: stageProps.name,
            breakDays: { type: "integer", minimum: 1, maximum: 730 },
            breakStartedOn: stageProps.breakStartedOn,
            done: { type: "boolean" },
            move: { type: "string", enum: ["up", "down"] },
          },
        },
      },
    },
    async (req, reply) => {
      try {
        const { planId, patientId } = await planOf(PLAN_OF_STAGE, req.params.id);
        const stage = (await db.query("SELECT * FROM treatment_plan_stages WHERE id = $1", [req.params.id])).rows[0];
        const b = req.body;
        if ((b.breakDays !== undefined || b.breakStartedOn !== undefined) && stage.kind !== "break") {
          throw new HttpError(400, "Długość przerwy podaje się tylko dla przerwy.");
        }
        if (b.name !== undefined) await db.query("UPDATE treatment_plan_stages SET name = $2 WHERE id = $1", [req.params.id, b.name.trim()]);
        if (b.breakDays !== undefined) await db.query("UPDATE treatment_plan_stages SET break_days = $2 WHERE id = $1", [req.params.id, b.breakDays]);
        if (b.breakStartedOn !== undefined) {
          await db.query("UPDATE treatment_plan_stages SET break_started_on = $2 WHERE id = $1", [req.params.id, b.breakStartedOn]);
        }
        if (b.done !== undefined) {
          await db.query(
            `UPDATE treatment_plan_stages SET done_at = CASE WHEN $2 THEN coalesce(done_at, now()) END, done_by = CASE WHEN $2 THEN coalesce(done_by, $3) END WHERE id = $1`,
            [req.params.id, b.done, req.user!.id],
          );
        }
        if (b.move) await move("treatment_plan_stages", "plan_id", planId, req.params.id, b.move);
        await touch(planId);
        await settle(planId, req.user!.id);
        await audit(db, req.user!.id, "treatment_plan.stage_update", "treatment_plan", planId, { patientId, stageId: req.params.id, ...b });
        return { ok: true };
      } catch (e) {
        return send(reply, e);
      }
    },
  );

  app.delete<{ Params: { id: number } }>(
    "/api/treatment-plan-stages/:id",
    { config: { access: "staff", audited: true }, preHandler: guards.plan, schema: { params: idParams } },
    async (req, reply) => {
      try {
        const { planId, patientId } = await planOf(PLAN_OF_STAGE, req.params.id);
        const { rows } = await db.query("DELETE FROM treatment_plan_stages WHERE id = $1 RETURNING name", [req.params.id]);
        await touch(planId);
        await settle(planId, req.user!.id);
        await audit(db, req.user!.id, "treatment_plan.stage_delete", "treatment_plan", planId, { patientId, stageId: req.params.id, name: rows[0]?.name });
        return { ok: true };
      } catch (e) {
        return send(reply, e);
      }
    },
  );

  // ---- Procedures ----------------------------------------------------------------------------------

  app.post<{ Params: { id: number }; Body: ItemInput }>(
    "/api/treatment-plan-stages/:id/items",
    { config: { access: "staff", audited: true }, preHandler: guards.plan, schema: { params: idParams, body: itemSchema } },
    async (req, reply) => {
      try {
        const { planId, patientId } = await planOf(PLAN_OF_STAGE, req.params.id);
        const stage = (await db.query("SELECT kind FROM treatment_plan_stages WHERE id = $1", [req.params.id])).rows[0];
        if (stage.kind === "break") throw new HttpError(400, "Przerwa nie ma procedur.");
        const { rows } = await db.query<{ n: number }>(
          "SELECT coalesce(max(position) + 1, 0)::int AS n FROM treatment_plan_items WHERE stage_id = $1",
          [req.params.id],
        );
        const id = await insertItem(req.params.id, req.body, rows[0].n);
        await touch(planId);
        await settle(planId, req.user!.id);
        await audit(db, req.user!.id, "treatment_plan.item_add", "treatment_plan", planId, { patientId, itemId: id, name: req.body.name, teeth: req.body.teeth });
        return reply.code(201).send({ id });
      } catch (e) {
        return send(reply, e);
      }
    },
  );

  app.patch<{ Params: { id: number }; Body: { name?: string; teeth?: string[]; notes?: string | null; done?: boolean; appointmentId?: number | null; move?: "up" | "down" } }>(
    "/api/treatment-plan-items/:id",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.plan,
      schema: {
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            name: itemProps.name,
            teeth: itemProps.teeth,
            notes: itemProps.notes,
            done: { type: "boolean" },
            appointmentId: { type: ["integer", "null"] },
            move: { type: "string", enum: ["up", "down"] },
          },
        },
      },
    },
    async (req, reply) => {
      try {
        const { planId, patientId } = await planOf(PLAN_OF_ITEM, req.params.id);
        const b = req.body;
        if (b.appointmentId) {
          const visit = (await db.query("SELECT patient_id FROM appointments WHERE id = $1", [b.appointmentId])).rows[0];
          if (!visit || visit.patient_id !== patientId) throw new HttpError(400, "To nie jest wizyta tego pacjenta.");
        }
        if (b.name !== undefined) await db.query("UPDATE treatment_plan_items SET name = $2 WHERE id = $1", [req.params.id, b.name.trim()]);
        if (b.teeth !== undefined) await db.query("UPDATE treatment_plan_items SET teeth = $2 WHERE id = $1", [req.params.id, uniqTeeth(b.teeth)]);
        if (b.notes !== undefined) await db.query("UPDATE treatment_plan_items SET notes = $2 WHERE id = $1", [req.params.id, b.notes?.trim() || null]);
        if (b.done !== undefined) {
          // Unticking also forgets the visit it was done at.
          await db.query(
            `UPDATE treatment_plan_items
                SET done_at = CASE WHEN $2 THEN coalesce(done_at, now()) END,
                    done_by = CASE WHEN $2 THEN coalesce(done_by, $3) END,
                    appointment_id = CASE WHEN $2 THEN appointment_id END
              WHERE id = $1`,
            [req.params.id, b.done, req.user!.id],
          );
        }
        if (b.appointmentId !== undefined) {
          // Done at a visit: the procedure counts as done on the day of that visit.
          await db.query(
            `UPDATE treatment_plan_items i SET appointment_id = $2,
                    done_at = CASE WHEN $2::int IS NULL THEN i.done_at ELSE (SELECT least(a.starts_at, now()) FROM appointments a WHERE a.id = $2) END,
                    done_by = CASE WHEN $2::int IS NULL THEN i.done_by ELSE coalesce(i.done_by, $3) END
              WHERE i.id = $1`,
            [req.params.id, b.appointmentId, req.user!.id],
          );
        }
        if (b.move) {
          const stageId = (await db.query("SELECT stage_id FROM treatment_plan_items WHERE id = $1", [req.params.id])).rows[0].stage_id;
          await move("treatment_plan_items", "stage_id", stageId, req.params.id, b.move);
        }
        await touch(planId);
        await settle(planId, req.user!.id);
        await audit(db, req.user!.id, "treatment_plan.item_update", "treatment_plan", planId, { patientId, itemId: req.params.id, ...b });
        return { ok: true };
      } catch (e) {
        return send(reply, e);
      }
    },
  );

  app.delete<{ Params: { id: number } }>(
    "/api/treatment-plan-items/:id",
    { config: { access: "staff", audited: true }, preHandler: guards.plan, schema: { params: idParams } },
    async (req, reply) => {
      try {
        const { planId, patientId } = await planOf(PLAN_OF_ITEM, req.params.id);
        const { rows } = await db.query("DELETE FROM treatment_plan_items WHERE id = $1 RETURNING name", [req.params.id]);
        await touch(planId);
        await settle(planId, req.user!.id);
        await audit(db, req.user!.id, "treatment_plan.item_delete", "treatment_plan", planId, { patientId, itemId: req.params.id, name: rows[0]?.name });
        return { ok: true };
      } catch (e) {
        return send(reply, e);
      }
    },
  );

  /** Swaps a stage or procedure with its neighbour; positions are renumbered 0..n first. */
  async function move(table: "treatment_plan_stages" | "treatment_plan_items", parent: string, parentId: number, id: number, dir: "up" | "down") {
    const { rows } = await db.query<{ id: number }>(`SELECT id FROM ${table} WHERE ${parent} = $1 ORDER BY position, id`, [parentId]);
    const order = rows.map((r) => r.id);
    const i = order.indexOf(id);
    const j = dir === "up" ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    await db.query(`UPDATE ${table} t SET position = o.pos FROM unnest($1::int[]) WITH ORDINALITY AS o(id, pos) WHERE t.id = o.id`, [order]);
  }

  // ---- Contacts with the patient ---------------------------------------------------------------------

  app.post<{ Params: { id: number }; Body: { channel: ContactChannel; outcome: ContactOutcome; note?: string | null; nextContactOn?: string | null } }>(
    "/api/treatment-plans/:id/contacts",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.contact,
      schema: {
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["channel", "outcome"],
          properties: {
            channel: { type: "string", enum: ["phone", "sms", "visit", "other"] },
            outcome: { type: "string", enum: ["reached", "no_answer", "booked", "declined", "sent"] },
            note: { type: ["string", "null"], maxLength: 2000 },
            nextContactOn: { type: ["string", "null"], format: "date" },
          },
        },
      },
    },
    async (req, reply) => {
      const plan = (await db.query("SELECT patient_id FROM treatment_plans WHERE id = $1", [req.params.id])).rows[0];
      if (!plan) return reply.code(404).send({ error: "Nie ma takiego planu." });
      const b = req.body;
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO treatment_plan_contacts (plan_id, user_id, channel, outcome, note, next_contact_on)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [req.params.id, req.user!.id, b.channel, b.outcome, b.note?.trim() || null, b.nextContactOn ?? null],
      );
      await audit(db, req.user!.id, "treatment_plan.contact", "treatment_plan", req.params.id, {
        patientId: plan.patient_id,
        channel: b.channel,
        outcome: b.outcome,
        nextContactOn: b.nextContactOn ?? null,
      });
      return reply.code(201).send({ id: rows[0].id });
    },
  );

  // The reminder text for one plan, filled in for the clinic of the patient's last visit, to edit before sending.
  app.get<{ Params: { id: number } }>(
    "/api/treatment-plans/:id/reminder",
    { config: { access: "staff" }, preHandler: guards.contact, schema: { params: idParams } },
    async (req, reply) => {
      const { rows } = await db.query(
        `SELECT p.phone, p.sms_consent,
                (SELECT s.name FROM appointments a JOIN sites s ON s.id = a.site_id
                  WHERE a.patient_id = tp.patient_id AND a.kind = 'visit' ORDER BY a.starts_at DESC LIMIT 1) AS site_name,
                (SELECT s.phone FROM appointments a JOIN sites s ON s.id = a.site_id
                  WHERE a.patient_id = tp.patient_id AND a.kind = 'visit' ORDER BY a.starts_at DESC LIMIT 1) AS site_phone
           FROM treatment_plans tp JOIN patients p ON p.id = tp.patient_id WHERE tp.id = $1`,
        [req.params.id],
      );
      if (!rows[0]) return reply.code(404).send({ error: "Nie ma takiego planu." });
      const texts = await loadSmsTexts(db);
      const phone = rows[0].phone ? normalizePhone(rows[0].phone) : null;
      return {
        text: renderSmsText(texts.planReminder, { site: rows[0].site_name ?? "", phone: rows[0].site_phone ?? "" }),
        phone,
        smsConsent: Boolean(rows[0].sms_consent),
        canSend: Boolean(patientTexts),
      };
    },
  );

  app.post<{ Params: { id: number }; Body: { text: string; nextContactOn?: string | null } }>(
    "/api/treatment-plans/:id/reminder",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.contact,
      schema: {
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["text"],
          properties: {
            text: { type: "string", minLength: 1, maxLength: SMS_TEXT_MAX },
            nextContactOn: { type: ["string", "null"], format: "date" },
          },
        },
      },
    },
    async (req, reply) => {
      const text = req.body.text.replace(/\r\n/g, "\n").trim();
      if (!text) return reply.code(400).send({ error: "Wpisz treść SMS-a." });
      if (!patientTexts) return reply.code(503).send({ error: "Wysyłka SMS nie jest skonfigurowana." });
      const { rows } = await db.query("SELECT tp.patient_id, p.phone FROM treatment_plans tp JOIN patients p ON p.id = tp.patient_id WHERE tp.id = $1", [
        req.params.id,
      ]);
      if (!rows[0]) return reply.code(404).send({ error: "Nie ma takiego planu." });
      const phone = rows[0].phone ? normalizePhone(rows[0].phone) : null;
      if (!phone) return reply.code(400).send({ error: "Pacjent nie ma prawidłowego numeru telefonu." });
      const patientId: number = rows[0].patient_id;
      const userId = req.user!.id;
      const log = (changes: object) => audit(db, userId, "treatment_plan.reminder", "treatment_plan", req.params.id, { patientId, ...changes });
      const sms = await patientTexts.send({
        to: phone,
        text,
        kind: "planReminder",
        patientId,
        userId,
        onResult: async (result) => {
          await log({ sent: result.sent, reason: result.reason });
          if (!result.sent) return;
          // The text itself is in "Łączność"; the contact list only says a reminder went out.
          await db.query(
            `INSERT INTO treatment_plan_contacts (plan_id, user_id, channel, outcome, note, next_contact_on) VALUES ($1, $2, 'sms', 'sent', $3, $4)`,
            [req.params.id, userId, "Przypomnienie o kontynuacji leczenia (SMS)", req.body.nextContactOn ?? null],
          );
        },
      });
      if (sms.state === "failed") return reply.code(502).send({ error: `SMS nie został wysłany: ${sms.reason ?? "nieznany błąd bramki"}.` });
      if (sms.repeated) return reply.code(409).send({ error: repeatedText(sms.state, phone) });
      if (sms.state === "sending") {
        await log({ sending: true });
        return { ok: true, phone, sending: true };
      }
      return { ok: true, phone };
    },
  );
}
