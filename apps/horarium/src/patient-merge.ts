// "Scal karty": one person with two cards (most often a new card set up after a change of phone number) gets one.
// The card kept takes over everything recorded on the other one; the other card is archived and points to the card
// kept, so nothing is deleted and an old link still leads to the patient. Each merge keeps a list of what moved and
// which fields of the kept card changed, so "Cofnij scalenie" puts exactly that back.
//
// "Do scalenia" on the patient list proposes pairs: the same PESEL, or the same first name, surname and phone
// ("prawie pewne"), or the same first name and surname with visits in different periods ("do sprawdzenia": a changed
// number, or two people of one name). Nothing merges by itself; "To różne osoby" takes a pair off for good.
import type { FastifyInstance, preHandlerAsyncHookHandler } from "fastify";
import type pg from "pg";
import { audit, type Db, type Queryable } from "./db.js";

type Guard = preHandlerAsyncHookHandler;

/** Tables whose rows belong to one patient: on a merge they all move to the card kept. */
export const PATIENT_TABLES = [
  "appointments",
  "patient_dental_entries",
  "patient_attachments",
  "patient_phone_consultations",
  "treatment_plans",
  "intake_submissions",
  "sms_outbox",
  "bot_requests",
] as const;

/**
 * Fields where the two cards may disagree and reception picks one (API name → column). An empty field on the card
 * kept is filled from the other card without asking.
 */
export const CHOICE_FIELDS = {
  firstName: "first_name",
  lastName: "last_name",
  phone: "phone",
  email: "email",
  birthDate: "birth_date",
  gender: "gender",
  pesel: "pesel",
  cardNumber: "card_number",
  taxId: "tax_id",
  street: "street",
  houseNumber: "house_number",
  unitNumber: "unit_number",
  postalCode: "postal_code",
  city: "city",
  province: "province",
  country: "country",
  nameDay: "name_day",
  origin: "origin",
  smsConsent: "sms_consent",
  emailConsent: "email_consent",
  marketingConsent: "marketing_consent",
  noReminders: "no_reminders",
} as const;
export type ChoiceField = keyof typeof CHOICE_FIELDS;

/** Yes/no fields: never "empty", so they change only when reception picks the other card's answer. */
const FLAGS = new Set<string>(["sms_consent", "email_consent", "marketing_consent", "no_reminders"]);

/**
 * Texts that are never chosen between but joined: a disease, a medicine or an allergy written on either card must
 * survive the merge. The same for the notes about the patient.
 */
export const JOINED_TEXTS = [
  "general_diseases",
  "medications",
  "anticoagulants",
  "allergies",
  "medical_other",
  "notes",
  "description",
  "attention_note",
] as const;
const JOINED_LISTS = ["medical_flags", "attention", "patient_groups"] as const;
const LATEST_DATES = ["last_cbct_on", "last_opg_on"] as const;

type Row = Record<string, unknown>;
type Changed = Record<string, { before: unknown; after: unknown }>;

const blank = (v: unknown) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "");

/** One text from two: either one when the other is empty or already holds it, else both, the kept card's first. */
export function joinTexts(kept: unknown, other: unknown): unknown {
  if (blank(other)) return kept;
  if (blank(kept)) return other;
  const a = String(kept).trim();
  const b = String(other).trim();
  if (a.toLowerCase().includes(b.toLowerCase())) return kept;
  if (b.toLowerCase().includes(a.toLowerCase())) return other;
  return `${a}\n${b}`;
}

/**
 * The kept card after the merge (as a JSON row), from both cards and the fields where reception took the other
 * card's value. Only the columns that change are returned.
 */
export function mergedFields(kept: Row, other: Row, take: ReadonlySet<string>): Row {
  const out: Row = {};
  for (const [field, column] of Object.entries(CHOICE_FIELDS)) {
    const fromOther = FLAGS.has(column)
      ? take.has(field)
      : !blank(other[column]) && (blank(kept[column]) || take.has(field));
    if (fromOther) out[column] = other[column];
  }
  if (blank(kept.referred_by_patient_id) && !blank(other.referred_by_patient_id) && other.referred_by_patient_id !== kept.id) {
    out.referred_by_patient_id = other.referred_by_patient_id;
  }
  for (const column of JOINED_TEXTS) out[column] = joinTexts(kept[column], other[column]);
  for (const column of JOINED_LISTS) {
    out[column] = [...new Set([...((kept[column] as string[] | null) ?? []), ...((other[column] as string[] | null) ?? [])])];
  }
  for (const column of LATEST_DATES) {
    const dates = [kept[column], other[column]].filter((d): d is string => typeof d === "string").sort();
    out[column] = dates.at(-1) ?? null;
  }
  // The patient since the first of the two cards.
  if (typeof other.created_at === "string" && typeof kept.created_at === "string" && Date.parse(other.created_at) < Date.parse(kept.created_at)) {
    out.created_at = other.created_at;
  }
  // A number that is not the card's number after the merge stays findable: the search reads previous_phones.
  const phone = (out.phone ?? kept.phone) as string | null;
  const previous = [
    ...((kept.previous_phones as string[] | null) ?? []),
    ...((other.previous_phones as string[] | null) ?? []),
    ...[kept.phone, other.phone].filter((p): p is string => typeof p === "string" && p.trim() !== ""),
  ];
  const seen = new Set([digits(phone)]);
  out.previous_phones = previous.filter((p) => {
    const d = digits(p);
    if (!d || seen.has(d)) return false;
    seen.add(d);
    return true;
  });
  for (const key of Object.keys(out)) if (same(out[key], kept[key])) delete out[key];
  return out;
}

/** Writes a JSON row's columns to a patient, each converted to its column's type by Postgres. */
async function writeColumns(client: Queryable, id: number, values: Row): Promise<void> {
  const columns = Object.keys(values);
  if (!columns.length) return;
  if (columns.some((c) => !/^[a-z_]+$/.test(c))) throw new Error("bad column name");
  const list = columns.join(", ");
  await client.query(
    `UPDATE patients SET (${list}) = (SELECT ${list} FROM jsonb_populate_record(NULL::patients, $2::jsonb)), updated_at = now()
      WHERE id = $1`,
    [id, JSON.stringify(values)],
  );
}

async function patientJson(client: Queryable, id: number, lock = false): Promise<Row | null> {
  const { rows } = await client.query(`SELECT to_jsonb(p) AS row FROM patients p WHERE id = $1${lock ? " FOR UPDATE" : ""}`, [id]);
  return (rows[0]?.row as Row | undefined) ?? null;
}

const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

async function inTransaction<T>(db: Db, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export interface MergeResult {
  mergeId: number;
  moved: Record<string, number>;
}

/** Merges card `mergedId` into card `keptId`. `take`: the CHOICE_FIELDS where the merged card's value wins. */
export async function mergePatients(
  db: Db,
  keptId: number,
  mergedId: number,
  take: readonly string[],
  userId: number,
): Promise<MergeResult> {
  if (keptId === mergedId) throw fail(400, "To ta sama karta.");
  return inTransaction(db, async (client) => {
    // Both rows locked, the smaller id first, so two merges of the same pair cannot cross.
    const [lowId, highId] = keptId < mergedId ? [keptId, mergedId] : [mergedId, keptId];
    const low = await patientJson(client, lowId, true);
    const high = await patientJson(client, highId, true);
    const kept = keptId === lowId ? low : high;
    const merged = keptId === lowId ? high : low;
    if (!kept || !merged) throw fail(404, "Nie ma takiego pacjenta.");
    if (kept.merged_into_id || merged.merged_into_id) throw fail(409, "Ta karta jest już scalona z inną.");

    const moved: Record<string, number[]> = {};
    for (const table of PATIENT_TABLES) {
      const { rows } = await client.query<{ id: number }>(
        `UPDATE ${table} SET patient_id = $1 WHERE patient_id = $2 RETURNING id`,
        [keptId, mergedId],
      );
      moved[table] = rows.map((r) => r.id).sort((a, b) => a - b);
    }
    const referrals = await client.query<{ id: number }>(
      "UPDATE patients SET referred_by_patient_id = $1 WHERE referred_by_patient_id = $2 AND id <> $1 RETURNING id",
      [keptId, mergedId],
    );
    moved.referrals = referrals.rows.map((r) => r.id);
    // Calendar notes about the patient (a remote check-up) follow the patient too; they are not visits.
    const notes = await client.query<{ id: number }>(
      "UPDATE appointments SET note_patient_id = $1 WHERE note_patient_id = $2 RETURNING id",
      [keptId, mergedId],
    );
    moved.calendarNotes = notes.rows.map((r) => r.id).sort((a, b) => a - b);

    const values = mergedFields(kept, merged, new Set(take.filter((t) => t in CHOICE_FIELDS)));
    // Off the patient list, and pointing to the card kept (an old link opens that one).
    await client.query(
      `UPDATE patients SET merged_into_id = $1, archived_at = coalesce(archived_at, now()),
              archived_by = CASE WHEN archived_at IS NULL THEN $3 ELSE archived_by END, updated_at = now()
        WHERE id = $2`,
      [keptId, mergedId, userId],
    );
    await writeColumns(client, keptId, values);
    const changed: Changed = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { before: kept[k] ?? null, after: v }]));
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO patient_merges (kept_id, merged_id, merged_by, moved, changed, was_archived_at, was_archived_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [keptId, mergedId, userId, JSON.stringify(moved), JSON.stringify(changed), merged.archived_at ?? null, merged.archived_by ?? null],
    );
    const counts = Object.fromEntries(Object.entries(moved).map(([k, ids]) => [k, ids.length]));
    // Field names only in the change log, never the medical text.
    await audit(client, userId, "patient.merge", "patient", keptId, { mergeId: rows[0]!.id, mergedId, moved: counts, fields: Object.keys(changed) });
    await audit(client, userId, "patient.merged_into", "patient", mergedId, { mergeId: rows[0]!.id, keptId });
    return { mergeId: rows[0]!.id, moved: counts };
  });
}

/**
 * "Cofnij scalenie": the rows that moved go back to the merged card, unless they have moved on since; each field of the
 * kept card the merge changed gets its old value back, unless someone has changed it since; the merged card returns
 * to the list (or stays archived if it was before).
 */
export async function undoMerge(db: Db, mergeId: number, userId: number): Promise<{ keptId: number; mergedId: number }> {
  return inTransaction(db, async (client) => {
    const { rows } = await client.query("SELECT * FROM patient_merges WHERE id = $1 FOR UPDATE", [mergeId]);
    const merge = rows[0];
    if (!merge) throw fail(404, "Nie ma takiego scalenia.");
    if (merge.undone_at) throw fail(409, "To scalenie już cofnięto.");
    const keptId = merge.kept_id as number;
    const mergedId = merge.merged_id as number;
    const [lowId, highId] = keptId < mergedId ? [keptId, mergedId] : [mergedId, keptId];
    await patientJson(client, lowId, true);
    await patientJson(client, highId, true);
    const kept = (await patientJson(client, keptId))!;
    if (kept.merged_into_id) {
      throw fail(409, "Ta karta została potem scalona z jeszcze inną. Najpierw cofnij tamto scalenie.");
    }
    const moved = merge.moved as Record<string, number[]>;
    for (const table of PATIENT_TABLES) {
      const ids = moved[table] ?? [];
      if (ids.length) {
        await client.query(`UPDATE ${table} SET patient_id = $1 WHERE id = ANY($2::int[]) AND patient_id = $3`, [mergedId, ids, keptId]);
      }
    }
    if (moved.referrals?.length) {
      await client.query(
        "UPDATE patients SET referred_by_patient_id = $1 WHERE id = ANY($2::int[]) AND referred_by_patient_id = $3",
        [mergedId, moved.referrals, keptId],
      );
    }
    if (moved.calendarNotes?.length) {
      await client.query(
        "UPDATE appointments SET note_patient_id = $1 WHERE id = ANY($2::int[]) AND note_patient_id = $3",
        [mergedId, moved.calendarNotes, keptId],
      );
    }
    const back: Row = {};
    for (const [column, { before, after }] of Object.entries(merge.changed as Changed)) {
      if (same(kept[column], after)) back[column] = before;
    }
    await writeColumns(client, keptId, back);
    await client.query(
      "UPDATE patients SET merged_into_id = NULL, archived_at = $2, archived_by = $3, updated_at = now() WHERE id = $1",
      [mergedId, merge.was_archived_at, merge.was_archived_by],
    );
    await client.query("UPDATE patient_merges SET undone_at = now(), undone_by = $2 WHERE id = $1", [mergeId, userId]);
    await audit(client, userId, "patient.unmerge", "patient", keptId, { mergeId, mergedId });
    await audit(client, userId, "patient.unmerged", "patient", mergedId, { mergeId, keptId });
    return { keptId, mergedId };
  });
}

/** Lower case, Polish letters without their marks, letters only: "Łukasz  Nowak-Kowalska" and "lukasz nowakkowalska". */
const norm = (column: string) =>
  `regexp_replace(translate(lower(${column}), 'ąćęłńóśźżäöüé', 'acelnoszzaoue'), '[^a-z]', '', 'g')`;

/** Why a pair is proposed, from the surest. */
export type PairReason = "pesel" | "phone" | "name";

/**
 * The pairs proposed in "Do scalenia", each pair once (smaller id first). Archived and merged cards are left out, and
 * so are pairs marked "To różne osoby". A pair of the same name only ("name") is proposed when both have visits and
 * the visits do not overlap in time: two cards used at the same time are two people.
 */
/** More cards than this with one name (or PESEL) are not proposed: up to 45 pairs from a single name. */
const MAX_GROUP = 10;

export const DUPLICATE_PAIRS_SQL = `
  WITH p AS MATERIALIZED (
    SELECT id, ${norm("first_name")} AS fn, ${norm("last_name")} AS ln,
           right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 9) AS ph,
           CASE WHEN pesel ~ '^[0-9]{11}$' THEN pesel END AS pesel
      FROM patients WHERE archived_at IS NULL AND merged_into_id IS NULL
  ), groups AS (
    -- Grouped, not joined to itself: a join on names makes Postgres compare every card with every other. A name
    -- on more than ${MAX_GROUP} cards is a placeholder ("Pacjent", "Procedury") or very common: no pairs from it.
    SELECT array_agg(id ORDER BY id) AS ids, array_agg(ph ORDER BY id) AS phs, false AS by_pesel
      FROM p WHERE fn <> '' AND ln <> '' GROUP BY fn, ln HAVING count(*) BETWEEN 2 AND ${MAX_GROUP}
    UNION ALL
    SELECT array_agg(id ORDER BY id), array_agg(ph ORDER BY id), true
      FROM p WHERE pesel IS NOT NULL GROUP BY pesel HAVING count(*) BETWEEN 2 AND ${MAX_GROUP}
  ), pairs AS MATERIALIZED (
    SELECT g.ids[i] AS a_id, g.ids[j] AS b_id,
           CASE WHEN bool_or(g.by_pesel) THEN 'pesel'
                WHEN bool_or(length(g.phs[i]) = 9 AND g.phs[i] = g.phs[j]) THEN 'phone'
                ELSE 'name' END AS reason
      FROM groups g
     CROSS JOIN LATERAL generate_series(1, cardinality(g.ids)) i
     CROSS JOIN LATERAL generate_series(i + 1, cardinality(g.ids)) j
     GROUP BY 1, 2
  ), v AS MATERIALIZED (
    SELECT patient_id, count(*)::int AS n, min(starts_at) AS first_at, max(starts_at) AS last_at
      FROM appointments
     WHERE patient_id IS NOT NULL AND status <> 'deleted' AND kind IS DISTINCT FROM 'note'
     GROUP BY patient_id
  )
  SELECT pairs.a_id, pairs.b_id, pairs.reason,
         va.n AS a_visits, va.first_at AS a_first, va.last_at AS a_last,
         vb.n AS b_visits, vb.first_at AS b_first, vb.last_at AS b_last
    FROM pairs
    LEFT JOIN v va ON va.patient_id = pairs.a_id
    LEFT JOIN v vb ON vb.patient_id = pairs.b_id
   WHERE NOT EXISTS (SELECT 1 FROM patient_duplicate_dismissals d WHERE d.low_id = pairs.a_id AND d.high_id = pairs.b_id)
     AND (pairs.reason <> 'name' OR (va.n > 0 AND vb.n > 0 AND (va.last_at < vb.first_at OR vb.last_at < va.first_at)))`;

export async function countDuplicatePairs(db: Queryable): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${DUPLICATE_PAIRS_SQL}) x`);
  return rows[0]!.n;
}

export interface PairCard {
  id: number;
  firstName: string;
  lastName: string;
  phone: string | null;
  birthDate: string | null;
  createdAt: string | null;
  visits: number;
  firstVisit: string | null;
  lastVisit: string | null;
}

export interface DuplicatePair {
  reason: PairReason;
  /** The card proposed to keep: the one with the latest visit (its phone number is the current one), else the newer. */
  keep: PairCard;
  other: PairCard;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : null);

export async function listDuplicatePairs(db: Queryable, page: number, pageSize: number): Promise<{ items: DuplicatePair[]; total: number }> {
  const { rows } = await db.query(`SELECT * FROM (${DUPLICATE_PAIRS_SQL}) x`);
  const ids = [...new Set(rows.flatMap((r) => [r.a_id as number, r.b_id as number]))];
  const people = ids.length
    ? (
        await db.query(
          "SELECT id, first_name, last_name, phone, birth_date, created_at FROM patients WHERE id = ANY($1::int[])",
          [ids],
        )
      ).rows
    : [];
  const byId = new Map(people.map((p) => [p.id as number, p]));
  const card = (id: number, n: unknown, first: unknown, last: unknown): PairCard => {
    const p = byId.get(id)!;
    return {
      id,
      firstName: p.first_name,
      lastName: p.last_name,
      phone: p.phone ?? null,
      birthDate: p.birth_date ?? null,
      createdAt: iso(p.created_at),
      visits: (n as number | null) ?? 0,
      firstVisit: iso(first),
      lastVisit: iso(last),
    };
  };
  const rank = { pesel: 0, phone: 1, name: 2 } as const;
  const pairs = rows
    .map((r) => {
      const a = card(r.a_id, r.a_visits, r.a_first, r.a_last);
      const b = card(r.b_id, r.b_visits, r.b_first, r.b_last);
      const aFirst = (a.lastVisit ?? "") > (b.lastVisit ?? "") || ((a.lastVisit ?? "") === (b.lastVisit ?? "") && a.id > b.id);
      return { reason: r.reason as PairReason, keep: aFirst ? a : b, other: aFirst ? b : a };
    })
    .sort(
      (x, y) =>
        rank[x.reason] - rank[y.reason] ||
        x.keep.lastName.localeCompare(y.keep.lastName, "pl") ||
        x.keep.firstName.localeCompare(y.keep.firstName, "pl") ||
        x.keep.id - y.keep.id,
    );
  return { items: pairs.slice((page - 1) * pageSize, page * pageSize), total: pairs.length };
}

/** One card for the side-by-side view before a merge: the fields to choose between and what it holds. */
async function mergeSide(db: Queryable, id: number) {
  const row = await patientJson(db, id);
  if (!row) return null;
  const counts = await db.query(
    `SELECT
       (SELECT count(*)::int FROM appointments WHERE patient_id = $1 AND status <> 'deleted' AND kind IS DISTINCT FROM 'note') AS visits,
       (SELECT min(starts_at) FROM appointments WHERE patient_id = $1 AND status <> 'deleted' AND kind IS DISTINCT FROM 'note') AS first_visit,
       (SELECT max(starts_at) FROM appointments WHERE patient_id = $1 AND status <> 'deleted' AND kind IS DISTINCT FROM 'note') AS last_visit,
       (SELECT count(*)::int FROM patient_dental_entries WHERE patient_id = $1 AND removed_at IS NULL) AS dental,
       (SELECT count(*)::int FROM patient_attachments WHERE patient_id = $1) AS files,
       (SELECT count(*)::int FROM treatment_plans WHERE patient_id = $1) AS plans,
       (SELECT count(*)::int FROM patient_phone_consultations WHERE patient_id = $1 AND removed_at IS NULL) AS calls`,
    [id],
  );
  const c = counts.rows[0];
  return {
    id,
    mergedIntoId: (row.merged_into_id as number | null) ?? null,
    archivedAt: (row.archived_at as string | null) ?? null,
    createdAt: (row.created_at as string | null) ?? null,
    fields: Object.fromEntries(Object.entries(CHOICE_FIELDS).map(([field, column]) => [field, row[column] ?? null])),
    hasMedical: JOINED_TEXTS.slice(0, 5).some((column) => !blank(row[column])) || ((row.medical_flags as string[] | null) ?? []).length > 0,
    visits: c.visits,
    firstVisit: iso(c.first_visit),
    lastVisit: iso(c.last_visit),
    dentalEntries: c.dental,
    files: c.files,
    plans: c.plans,
    phoneConsultations: c.calls,
  };
}

/** The merges into this card that can still be undone, for the card's "Scalono z…" line. */
export async function activeMerges(db: Queryable, keptId: number) {
  const { rows } = await db.query(
    `SELECT m.id, m.merged_id, m.merged_at, p.first_name, p.last_name, p.phone, u.name AS merged_by_name
       FROM patient_merges m JOIN patients p ON p.id = m.merged_id LEFT JOIN users u ON u.id = m.merged_by
      WHERE m.kept_id = $1 AND m.undone_at IS NULL ORDER BY m.merged_at DESC`,
    [keptId],
  );
  return rows.map((r) => ({
    id: r.id as number,
    mergedId: r.merged_id as number,
    mergedName: `${r.first_name} ${r.last_name}`.trim(),
    mergedPhone: (r.phone as string | null) ?? null,
    mergedAt: (r.merged_at as Date).toISOString(),
    mergedByName: (r.merged_by_name as string | null) ?? null,
  }));
}

const idParam = { type: "integer", minimum: 1 } as const;

export function registerPatientMerge(app: FastifyInstance, db: Db, guards: { desk: Guard }): void {
  app.get<{ Querystring: { page?: number; pageSize?: number } }>(
    "/api/patients/duplicates",
    {
      config: { access: "staff" },
      preHandler: guards.desk,
      schema: {
        querystring: {
          type: "object",
          properties: {
            page: { type: "integer", minimum: 1, default: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 100, default: 25 },
          },
        },
      },
    },
    async (req) => {
      const page = req.query.page ?? 1;
      const pageSize = req.query.pageSize ?? 25;
      return { ...(await listDuplicatePairs(db, page, pageSize)), page, pageSize };
    },
  );

  // Both cards side by side before "Scal": opening them is logged as opening each card.
  app.get<{ Params: { id: number; otherId: number } }>(
    "/api/patients/:id/merge/:otherId",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.desk,
      schema: { params: { type: "object", properties: { id: idParam, otherId: idParam } } },
    },
    async (req, reply) => {
      const [kept, other] = await Promise.all([mergeSide(db, req.params.id), mergeSide(db, req.params.otherId)]);
      if (!kept || !other) return reply.code(404).send({ error: "Nie ma takiego pacjenta." });
      await audit(db, req.user!.id, "patient.view", "patient", kept.id, { merge: other.id });
      await audit(db, req.user!.id, "patient.view", "patient", other.id, { merge: kept.id });
      return { kept, other };
    },
  );

  app.post<{ Params: { id: number }; Body: { otherId: number; take?: string[] } }>(
    "/api/patients/:id/merge",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.desk,
      schema: {
        params: { type: "object", properties: { id: idParam } },
        body: {
          type: "object",
          required: ["otherId"],
          additionalProperties: false,
          properties: {
            otherId: idParam,
            take: { type: "array", maxItems: 50, items: { type: "string", enum: Object.keys(CHOICE_FIELDS) } },
          },
        },
      },
    },
    async (req) => mergePatients(db, req.params.id, req.body.otherId, req.body.take ?? [], req.user!.id),
  );

  app.post<{ Params: { mergeId: number } }>(
    "/api/patient-merges/:mergeId/undo",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.desk,
      schema: { params: { type: "object", properties: { mergeId: idParam } } },
    },
    async (req) => undoMerge(db, req.params.mergeId, req.user!.id),
  );

  // "To różne osoby": the pair is not proposed again.
  app.post<{ Body: { ids: [number, number] } }>(
    "/api/patients/duplicates/dismiss",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.desk,
      schema: {
        body: {
          type: "object",
          required: ["ids"],
          additionalProperties: false,
          properties: { ids: { type: "array", minItems: 2, maxItems: 2, items: idParam } },
        },
      },
    },
    async (req, reply) => {
      const [low, high] = [...req.body.ids].sort((a, b) => a - b) as [number, number];
      if (low === high) return reply.code(400).send({ error: "To ta sama karta." });
      try {
        await db.query(
          `INSERT INTO patient_duplicate_dismissals (low_id, high_id, dismissed_by) VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING`,
          [low, high, req.user!.id],
        );
      } catch (error) {
        if ((error as { code?: string }).code === "23503") return reply.code(404).send({ error: "Nie ma takiego pacjenta." });
        throw error;
      }
      await audit(db, req.user!.id, "patient.not_duplicate", "patient", low, { otherId: high });
      return { ok: true };
    },
  );
}
