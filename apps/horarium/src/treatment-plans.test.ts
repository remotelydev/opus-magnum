import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";
import { addDays, clinicDay, isTooth, planMonitor, stageProgress, type PlanFacts, type StageFacts } from "./treatment-plans.js";

const at = (day: string) => new Date(`${day}T10:00:00Z`);
const treatment = (...done: (string | null)[]): StageFacts => ({
  kind: "treatment",
  doneAt: null,
  breakDays: null,
  breakStartedOn: null,
  items: done.map((d) => ({ doneAt: d ? at(d) : null })),
});
const pause = (days: number, startedOn: string | null = null): StageFacts => ({
  kind: "break",
  doneAt: null,
  breakDays: days,
  breakStartedOn: startedOn,
  items: [],
});
const plan = (stages: StageFacts[], extra: Partial<PlanFacts> = {}): PlanFacts => ({
  status: "active",
  createdAt: at("2026-01-10"),
  stages,
  nextVisitAt: null,
  lastVisitAt: null,
  nextContactOn: null,
  ...extra,
});

describe("treatment plan monitoring", () => {
  test("FDI tooth numbers", () => {
    for (const t of ["11", "18", "48", "51", "85"]) assert.ok(isTooth(t), t);
    for (const t of ["10", "19", "49", "56", "91", "1", "111"]) assert.ok(!isTooth(t), t);
  });

  test("a break starts when the stage before it is finished and ends after its days", () => {
    const stages = [treatment("2026-02-01", "2026-02-03"), pause(90), treatment(null)];
    const p = stageProgress(stages, "2026-01-10", "2026-03-01");
    assert.deepEqual(p[0], { done: true, doneOn: "2026-02-03", breakStartsOn: null, breakEndsOn: null });
    assert.equal(p[1].breakStartsOn, "2026-02-03");
    assert.equal(p[1].breakEndsOn, addDays("2026-02-03", 90));
    assert.equal(p[1].done, false);
    assert.equal(stageProgress(stages, "2026-01-10", "2026-05-04")[1].done, true);
  });

  test("a patient in an osseointegration pause is not counted as stalled, even months without visits", () => {
    const m = planMonitor(plan([treatment("2026-02-03"), pause(120), treatment(null)]), "2026-05-20", 60);
    assert.equal(m.state, "on_break");
    assert.equal(m.dueOn, addDays("2026-02-03", 120));
    assert.deepEqual([m.done, m.total], [1, 2]);
  });

  test("after the pause ends the gap is counted from its last day", () => {
    const stages = [treatment("2026-02-03"), pause(30), treatment(null)];
    const ends = addDays("2026-02-03", 30);
    assert.equal(planMonitor(plan(stages), addDays(ends, 59), 60).state, "in_progress");
    const late = planMonitor(plan(stages), addDays(ends, 60), 60);
    assert.equal(late.state, "stalled");
    assert.equal(late.lastActivityOn, ends);
  });

  test("a booked visit, then a day to call again, keep a plan off the stalled list", () => {
    const stages = [treatment("2026-02-03", null)];
    assert.equal(planMonitor(plan(stages), "2026-06-01").state, "stalled");
    assert.equal(planMonitor(plan(stages, { nextVisitAt: at("2026-06-10") }), "2026-06-01").state, "scheduled");
    const followUp = planMonitor(plan(stages, { nextContactOn: "2026-06-15" }), "2026-06-01");
    assert.deepEqual([followUp.state, followUp.dueOn], ["follow_up", "2026-06-15"]);
    assert.equal(planMonitor(plan(stages, { nextContactOn: "2026-06-01" }), "2026-06-01").state, "stalled");
  });

  test("a visit that took place counts as activity; closed plans are not monitored", () => {
    const stages = [treatment("2026-02-03", null)];
    assert.equal(planMonitor(plan(stages, { lastVisitAt: at("2026-05-20") }), "2026-06-01").state, "in_progress");
    assert.equal(planMonitor(plan(stages, { status: "cancelled" }), "2026-12-01").state, "cancelled");
    assert.equal(planMonitor(plan([treatment("2026-02-03")]), "2026-12-01").state, "completed");
  });

  test("clinic days are in Warsaw time", () => {
    assert.equal(clinicDay(new Date("2026-03-01T23:30:00Z")), "2026-03-02");
  });
});

describe("treatment plans API", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  const tokens: Record<string, string> = {};
  const sent: { to: string; text: string }[] = [];
  let patientId: number;
  let staffId: number;
  let second: number;

  async function call(method: string, url: string, who: string, payload?: unknown) {
    const res = await app.inject({ method: method as "GET", url, payload: payload as object, headers: { authorization: `Bearer ${tokens[who]}` } });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  }

  before(async () => {
    db = await freshDb();
    app = buildApp(db, {
      twoFactor: false,
      sendSms: async (to, text) => {
        sent.push({ to, text });
        return { sent: true };
      },
    });
    staffId = (await db.query<{ id: number }>("INSERT INTO staff (name) VALUES ('Dr Implant') RETURNING id")).rows[0].id;
    for (const [login, role] of [["admin", "admin"], ["recepcja", "reception"], ["lekarz", "doctor"]] as const) {
      await createUser(db, { login, name: login, role, password: "correct-horse-battery", staffId: role === "doctor" ? staffId : null });
      tokens[login] = (
        await app.inject({ method: "POST", url: "/api/auth/login", payload: { login, password: "correct-horse-battery" } })
      ).json().token;
    }
    patientId = (
      await db.query("INSERT INTO patients (first_name, last_name, phone, sms_consent) VALUES ('Ewa', 'Implant', '600 100 200', true) RETURNING id")
    ).rows[0].id;
  });
  after(async () => {
    await app.close();
    await db.end();
  });

  test("a doctor writes a plan with stages, teeth and a break; reception cannot change it", async () => {
    const res = await call("POST", `/api/patients/${patientId}/treatment-plans`, "lekarz", {
      title: "Implant 36 i korona",
      stages: [
        { name: "Leczenie zachowawcze", items: [{ name: "Wypełnienie", teeth: ["37", "36", "37"] }, { name: "Skaling" }] },
        { name: "Osteointegracja", kind: "break", breakDays: 90 },
        { name: "Korona na implancie", items: [{ name: "Korona", teeth: ["36"] }] },
      ],
    });
    assert.equal(res.status, 201);
    assert.equal((await call("POST", `/api/patients/${patientId}/treatment-plans`, "recepcja", { title: "x" })).status, 403);
    assert.equal(
      (await call("POST", `/api/patients/${patientId}/treatment-plans`, "lekarz", { title: "x", stages: [{ name: "p", kind: "break" }] })).status,
      400,
    );
    assert.equal(
      (await call("POST", `/api/patients/${patientId}/treatment-plans`, "lekarz", { title: "x", stages: [{ name: "p", items: [{ name: "a", teeth: ["19"] }] }] }))
        .status,
      400,
    );

    const plans = (await call("GET", `/api/patients/${patientId}/treatment-plans`, "recepcja")).body;
    assert.equal(plans.length, 1);
    const p = plans[0];
    assert.equal(p.staffId, staffId, "a doctor's own plan is led by them");
    assert.deepEqual(p.stages.map((s: { kind: string }) => s.kind), ["treatment", "break", "treatment"]);
    assert.deepEqual(p.stages[0].items[0].teeth, ["36", "37"]);
    assert.deepEqual([p.state, p.done, p.total], ["in_progress", 0, 3]);
  });

  test("a plan printed for the patient comes with the dental chart and is logged on the patient", async () => {
    const [p] = (await call("GET", `/api/patients/${patientId}/treatment-plans`, "recepcja")).body;
    await call("POST", `/api/patients/${patientId}/dental-entries`, "lekarz", { teeth: [36], kind: "planned", code: "implant", surfaces: [], description: null });
    const res = await call("GET", `/api/treatment-plans/${p.id}/print`, "recepcja");
    assert.equal(res.status, 200);
    assert.equal(res.body.plan.title, "Implant 36 i korona");
    assert.deepEqual([res.body.patient.firstName, res.body.patient.lastName], ["Ewa", "Implant"]);
    assert.deepEqual(res.body.dentalEntries.map((e: { tooth: number; code: string }) => [e.tooth, e.code]), [[36, "implant"]]);
    const { rows } = await db.query("SELECT action, changes FROM audit_log WHERE entity = 'patient' AND entity_id = $1 AND action = 'patient.plan_print'", [
      String(patientId),
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].changes.planId, p.id);
    assert.equal((await call("GET", "/api/treatment-plans/999999/print", "recepcja")).status, 404);
  });

  test("ticking procedures starts the break; the last tick completes the plan; unticking reopens it", async () => {
    const [p] = (await call("GET", `/api/patients/${patientId}/treatment-plans`, "lekarz")).body;
    const [s1, pauseStage, s3] = p.stages;
    for (const item of s1.items) assert.equal((await call("PATCH", `/api/treatment-plan-items/${item.id}`, "lekarz", { done: true })).status, 200);
    assert.equal((await call("PATCH", `/api/treatment-plan-items/${s1.items[0].id}`, "recepcja", { done: false })).status, 403);

    let [now] = (await call("GET", `/api/patients/${patientId}/treatment-plans`, "lekarz")).body;
    assert.equal(now.stages[0].done, true);
    assert.equal(now.stages[1].breakStartsOn, clinicDay(new Date()));
    assert.equal(now.state, "on_break");

    // The break can be ended by hand (e.g. the surgeon says the implant is ready earlier).
    await call("PATCH", `/api/treatment-plan-stages/${pauseStage.id}`, "lekarz", { done: true });
    await call("PATCH", `/api/treatment-plan-items/${s3.items[0].id}`, "lekarz", { done: true });
    [now] = (await call("GET", `/api/patients/${patientId}/treatment-plans`, "lekarz")).body;
    assert.equal(now.status, "completed");
    assert.ok(now.closedAt);

    await call("PATCH", `/api/treatment-plan-items/${s3.items[0].id}`, "lekarz", { done: false });
    [now] = (await call("GET", `/api/patients/${patientId}/treatment-plans`, "lekarz")).body;
    assert.equal(now.status, "active");
    assert.equal(now.closedAt, null);
  });

  test("a procedure done at a visit takes that visit's day; another patient's visit is refused", async () => {
    const [p] = (await call("GET", `/api/patients/${patientId}/treatment-plans`, "lekarz")).body;
    const item = p.stages[2].items[0];
    const visitAt = new Date(Date.now() - 3 * 86_400_000);
    const visit = (
      await db.query(
        "INSERT INTO appointments (site_id, staff_id, patient_id, starts_at, ends_at, status) VALUES ('turek', $1, $2, $3, $4, 'done') RETURNING id",
        [staffId, patientId, visitAt, new Date(visitAt.getTime() + 1_800_000)],
      )
    ).rows[0].id;
    const other = (await db.query("INSERT INTO patients (first_name, last_name) VALUES ('Inny', 'Pacjent') RETURNING id")).rows[0].id;
    const otherVisit = (
      await db.query(
        "INSERT INTO appointments (site_id, staff_id, patient_id, starts_at, ends_at, status) VALUES ('poddebice', $1, $2, $3, $4, 'done') RETURNING id",
        [staffId, other, new Date(visitAt.getTime() - 86_400_000), new Date(visitAt.getTime() - 86_400_000 + 1_800_000)],
      )
    ).rows[0].id;
    assert.equal((await call("PATCH", `/api/treatment-plan-items/${item.id}`, "lekarz", { appointmentId: otherVisit })).status, 400);
    assert.equal((await call("PATCH", `/api/treatment-plan-items/${item.id}`, "lekarz", { appointmentId: visit })).status, 200);
    const [now] = (await call("GET", `/api/patients/${patientId}/treatment-plans`, "lekarz")).body;
    const done = now.stages[2].items[0];
    assert.equal(done.appointmentId, visit);
    assert.equal(done.doneAt, visitAt.toISOString());
    assert.equal(now.status, "completed");
    await call("PATCH", `/api/treatment-plan-items/${item.id}`, "lekarz", { done: false });
  });

  test("reception finds a stalled patient, records a call with a day to try again, and sends a reminder", async () => {
    // Another patient: a plan started long ago with nothing done and no visit since.
    second = (
      await db.query("INSERT INTO patients (first_name, last_name, phone) VALUES ('Jan', 'Kanałowy', '600 300 400') RETURNING id")
    ).rows[0].id;
    const old = (
      await db.query(
        "INSERT INTO treatment_plans (patient_id, title, staff_id, created_at) VALUES ($1, 'Leczenie kanałowe 46', $2, now() - interval '120 days') RETURNING id",
        [second, staffId],
      )
    ).rows[0].id;
    await db.query("INSERT INTO treatment_plan_stages (plan_id, name) VALUES ($1, 'Kanałowe')", [old]);
    await db.query(
      "INSERT INTO treatment_plan_items (stage_id, name, teeth) SELECT id, 'Leczenie kanałowe', '{46}' FROM treatment_plan_stages WHERE plan_id = $1",
      [old],
    );

    let list = (await call("GET", "/api/treatment-plans?state=stalled", "recepcja")).body;
    assert.deepEqual(list.map((p: { id: number }) => p.id), [old]);
    assert.equal(list[0].patientName, "Jan Kanałowy");
    assert.equal(list[0].lastContact, null);
    assert.equal((await call("GET", "/api/treatment-plans?state=stalled&days=365", "recepcja")).body.length, 0);

    const nextWeek = addDays(clinicDay(new Date()), 7);
    const contact = await call("POST", `/api/treatment-plans/${old}/contacts`, "recepcja", {
      channel: "phone",
      outcome: "no_answer",
      note: "Nie odbiera",
      nextContactOn: nextWeek,
    });
    assert.equal(contact.status, 201);
    assert.equal((await call("GET", "/api/treatment-plans?state=stalled", "recepcja")).body.length, 0);
    list = (await call("GET", "/api/treatment-plans?state=follow_up", "recepcja")).body;
    assert.deepEqual([list[0].id, list[0].dueOn, list[0].lastContact.outcome], [old, nextWeek, "no_answer"]);

    const draft = (await call("GET", `/api/treatment-plans/${old}/reminder`, "recepcja")).body;
    assert.match(draft.text, /kontynuacji rozpoczętego leczenia/);
    assert.equal(draft.phone, "+48600300400");
    const remind = await call("POST", `/api/treatment-plans/${old}/reminder`, "recepcja", { text: draft.text });
    assert.equal(remind.status, 200);
    assert.deepEqual(sent.at(-1), { to: "+48600300400", text: draft.text });
    const outbox = (await db.query("SELECT kind, patient_id FROM sms_outbox ORDER BY id DESC LIMIT 1")).rows[0];
    assert.deepEqual(outbox, { kind: "planReminder", patient_id: second });
    const [reminder] = (await call("GET", `/api/patients/${second}/treatment-plans`, "recepcja")).body;
    assert.equal(reminder.contacts[0].channel, "sms");
    // The newest contact has no day to try again, so the patient is back on the stalled list.
    assert.equal((await call("GET", "/api/treatment-plans?state=stalled", "recepcja")).body.length, 1);

    // A booked visit takes them off it.
    const soon = new Date(Date.now() + 5 * 86_400_000);
    await db.query(
      "INSERT INTO appointments (site_id, staff_id, patient_id, starts_at, ends_at, status) VALUES ('turek', $1, $2, $3, $4, 'booked')",
      [staffId, second, soon, new Date(soon.getTime() + 1_800_000)],
    );
    assert.equal((await call("GET", "/api/treatment-plans?state=stalled", "recepcja")).body.length, 0);
    assert.deepEqual((await call("GET", "/api/treatment-plans?state=scheduled", "recepcja")).body.map((p: { id: number }) => p.id), [old]);
    // The first patient was at the clinic three days ago: in progress, not stalled.
    assert.equal((await call("GET", "/api/treatment-plans?state=in_progress", "recepcja")).body[0].patientId, patientId);
  });

  test("each plan gets its own stages, procedures and contacts, in order; counts come with any tab", async () => {
    const add = async (title: string) =>
      (await db.query("INSERT INTO treatment_plans (patient_id, title, created_at) VALUES ($1, $2, now() - interval '200 days') RETURNING id", [second, title]))
        .rows[0].id as number;
    const [a, empty, b] = [await add("A"), await add("Bez etapów"), await add("B")];
    // Written interleaved and against their positions, so neither the ids nor the order of writing give the answer.
    for (const position of [1, 0]) {
      for (const plan of [b, a]) {
        const stage = (
          await db.query("INSERT INTO treatment_plan_stages (plan_id, position, name) VALUES ($1, $2, $3) RETURNING id", [plan, position, `${plan}-${position}`])
        ).rows[0].id;
        if (position === 1) continue; // the second stage stays empty
        for (const i of [1, 0]) {
          await db.query("INSERT INTO treatment_plan_items (stage_id, position, name) VALUES ($1, $2, $3)", [stage, i, `${plan}-${position}-${i}`]);
        }
      }
    }
    for (const [plan, note, ago] of [[a, "a stary", 2], [b, "b", 1], [a, "a nowy", 0]] as const) {
      await db.query(
        "INSERT INTO treatment_plan_contacts (plan_id, channel, outcome, note, at) VALUES ($1, 'phone', 'no_answer', $2, now() - make_interval(days => $3))",
        [plan, note, ago],
      );
    }
    const shape = async (id: number) => {
      const p = (await call("GET", `/api/patients/${second}/treatment-plans`, "recepcja")).body.find((x: { id: number }) => x.id === id);
      return {
        stages: p.stages.map((s: { name: string; items: { name: string }[] }) => [s.name, s.items.map((i) => i.name)]),
        contacts: p.contacts.map((c: { note: string }) => c.note),
      };
    };
    for (const [id, contacts] of [[a, ["a nowy", "a stary"]], [b, ["b"]]] as const) {
      assert.deepEqual(await shape(id), { stages: [[`${id}-0`, [`${id}-0-0`, `${id}-0-1`]], [`${id}-1`, []]], contacts });
    }
    assert.deepEqual(await shape(empty), { stages: [], contacts: [] });

    // The tabs' numbers are the same from an open and a closed tab, and match the lists.
    const active = (await call("GET", "/api/treatment-plans?state=active", "recepcja")).body as { state: string }[];
    const expected: Record<string, number> = {};
    for (const p of active) expected[p.state] = (expected[p.state] ?? 0) + 1;
    for (const state of ["scheduled", "completed"]) {
      const bare = (await call("GET", `/api/treatment-plans?state=${state}`, "recepcja")).body;
      assert.ok(Array.isArray(bare), "without counts: the bare list, for pages opened before the update");
      assert.deepEqual((await call("GET", `/api/treatment-plans?state=${state}&counts=true`, "recepcja")).body, { rows: bare, counts: expected });
    }
    await db.query("DELETE FROM treatment_plans WHERE id = ANY($1)", [[a, empty, b]]);
  });

  test("a plan with history is cancelled, not deleted; every change is in the log", async () => {
    const [used] = (await call("GET", `/api/patients/${second}/treatment-plans`, "admin")).body;
    assert.equal((await call("DELETE", `/api/treatment-plans/${used.id}`, "lekarz")).status, 409);
    assert.equal((await call("PATCH", `/api/treatment-plans/${used.id}`, "lekarz", { status: "cancelled", statusNote: "Pacjent zrezygnował" })).status, 200);
    assert.equal((await call("GET", "/api/treatment-plans?state=cancelled", "recepcja")).body[0].statusNote, "Pacjent zrezygnował");

    const fresh = (await call("POST", `/api/patients/${patientId}/treatment-plans`, "lekarz", { title: "Pomyłka" })).body.id;
    assert.equal((await call("DELETE", `/api/treatment-plans/${fresh}`, "lekarz")).status, 200);
    const actions = (await db.query("SELECT DISTINCT action FROM audit_log WHERE entity = 'treatment_plan'")).rows.map((r) => r.action).sort();
    for (const a of ["treatment_plan.create", "treatment_plan.contact", "treatment_plan.reminder", "treatment_plan.item_update", "treatment_plan.delete"]) {
      assert.ok(actions.includes(a), a);
    }
  });
});
