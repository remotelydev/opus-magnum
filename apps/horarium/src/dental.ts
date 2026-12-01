// The dental chart's API: the entries on a patient card (imported from Versum and marked in Horarium), and
// the routes doctors use to mark teeth. What a mark may say lives in dental-chart.ts.
import type { FastifyInstance, preHandlerAsyncHookHandler } from "fastify";
import { audit, type Db, type Queryable } from "./db.js";
import {
  classifyVersum,
  DENTAL_CODES,
  isTooth,
  normalizeSurfaces,
  versumSurfaces,
  type DentalKind,
  type Surface,
} from "./dental-chart.js";

type Guard = preHandlerAsyncHookHandler;

export interface DentalEntryOut {
  id: number;
  tooth: number;
  /** Versum's own surface code, on imported entries. */
  surface: string | null;
  diagnosis: string | null;
  treatment: string | null;
  doctorName: string | null;
  description: string | null;
  color: string | null;
  recordedAt: string;
  kind: DentalKind;
  code: string;
  surfaces: Surface[] | null;
  doneAt: string | null;
  resolvedAt: string | null;
  imported: boolean;
  createdById: number | null;
  planItemId: number | null;
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : null);

/** The card's dental entries, newest first; marks removed as mistakes are left out. */
export async function loadDentalEntries(db: Queryable, patientId: number): Promise<DentalEntryOut[]> {
  const { rows } = await db.query(
    `SELECT d.id, d.tooth, d.surface, d.diagnosis, d.treatment, coalesce(u.name, d.doctor_name) AS doctor_name,
            d.description, d.color, d.recorded_at, d.kind, d.code, d.surfaces, d.done_at, d.resolved_at,
            d.created_by, d.plan_item_id
       FROM patient_dental_entries d LEFT JOIN users u ON u.id = d.created_by
      WHERE d.patient_id = $1 AND d.removed_at IS NULL
      ORDER BY d.recorded_at DESC, d.id DESC`,
    [patientId],
  );
  return rows.map((d) => {
    const imported = d.kind === null;
    const read = imported ? classifyVersum(d.diagnosis, d.treatment) : { kind: d.kind as DentalKind, code: d.code as string };
    return {
      id: d.id,
      tooth: d.tooth,
      surface: d.surface,
      diagnosis: imported ? d.diagnosis : null,
      treatment: imported ? d.treatment : null,
      doctorName: d.doctor_name,
      description: d.description,
      color: d.color,
      recordedAt: iso(d.recorded_at)!,
      kind: read.kind,
      code: read.code,
      surfaces: imported ? versumSurfaces(d.tooth, d.surface) : normalizeSurfaces(d.surfaces ?? []),
      doneAt: iso(d.done_at),
      resolvedAt: iso(d.resolved_at),
      imported,
      createdById: d.created_by ?? null,
      planItemId: d.plan_item_id ?? null,
    };
  });
}

interface NewMarks {
  teeth: number[];
  kind: DentalKind;
  code: string;
  surfaces?: string[];
  description?: string | null;
}

/** A new mark checked against the catalogue: an error in Polish, or what to store. */
export function checkMarks(body: NewMarks): { error: string } | { teeth: number[]; surfaces: Surface[]; description: string | null } {
  const def = DENTAL_CODES[body.code];
  if (!def || !def.kinds.includes(body.kind)) return { error: "Tego oznaczenia nie można tu użyć." };
  const teeth = [...new Set(body.teeth)];
  if (!teeth.length || !teeth.every(isTooth)) return { error: "Wybierz ząb (numeracja FDI)." };
  const surfaces = def.surfaces ? normalizeSurfaces(body.surfaces ?? []) : [];
  const description = body.description?.trim() || null;
  return { teeth, surfaces, description };
}

const params = {
  type: "object",
  properties: { id: { type: "integer" }, entryId: { type: "integer" } },
} as const;

export function registerDentalChart(app: FastifyInstance, db: Db, guards: { chart: Guard }): void {
  // Marking teeth: one mark per selected tooth (a bridge spans several), the same code and surfaces on each.
  app.post<{ Params: { id: number }; Body: NewMarks }>(
    "/api/patients/:id/dental-entries",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.chart,
      schema: {
        params,
        body: {
          type: "object",
          required: ["teeth", "kind", "code"],
          additionalProperties: false,
          properties: {
            teeth: { type: "array", items: { type: "integer" }, minItems: 1, maxItems: 32 },
            kind: { type: "string", enum: ["pathology", "existing", "planned"] },
            code: { type: "string", maxLength: 40 },
            surfaces: { type: "array", items: { type: "string", maxLength: 1 }, maxItems: 5 },
            description: { type: ["string", "null"], maxLength: 2000 },
          },
        },
      },
    },
    async (req, reply) => {
      const mark = checkMarks(req.body);
      if ("error" in mark) return reply.code(400).send({ error: mark.error });
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO patient_dental_entries (patient_id, tooth, kind, code, surfaces, description, created_by)
         SELECT p.id, t, $3, $4, $5, $6, $7 FROM patients p, unnest($2::smallint[]) AS t WHERE p.id = $1
         RETURNING id`,
        [req.params.id, mark.teeth, req.body.kind, req.body.code, mark.surfaces, mark.description, req.user!.id],
      );
      if (!rows.length) return reply.code(404).send({ error: "Nie ma takiego pacjenta." });
      // Ids and teeth only: the code would say what the patient is treated for.
      await audit(db, req.user!.id, "patient.dental_add", "patient", req.params.id, {
        entryIds: rows.map((r) => r.id),
        teeth: mark.teeth,
      });
      return reply.code(201).send({ ids: rows.map((r) => r.id) });
    },
  );

  const entry = async (patientId: number, entryId: number) =>
    (
      await db.query<{ kind: DentalKind | null; created_by: number | null; done_at: Date | null; resolved_at: Date | null }>(
        `SELECT kind, created_by, done_at, resolved_at FROM patient_dental_entries
          WHERE id = $1 AND patient_id = $2 AND removed_at IS NULL`,
        [entryId, patientId],
      )
    ).rows[0];

  // A planned treatment carried out; it may take pathologies on the tooth with it (caries filled).
  app.post<{ Params: { id: number; entryId: number }; Body: { resolve?: number[] } }>(
    "/api/patients/:id/dental-entries/:entryId/done",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.chart,
      schema: {
        params,
        body: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: { resolve: { type: "array", items: { type: "integer" }, maxItems: 50 } },
        },
      },
    },
    async (req, reply) => {
      const e = await entry(req.params.id, req.params.entryId);
      if (!e) return reply.code(404).send({ error: "Nie ma takiego oznaczenia." });
      if (e.kind !== "planned") return reply.code(400).send({ error: "Tylko planowane leczenie można oznaczyć jako wykonane." });
      if (e.done_at) return reply.code(409).send({ error: "To leczenie jest już oznaczone jako wykonane." });
      const resolve = req.body?.resolve ?? [];
      await db.query("UPDATE patient_dental_entries SET done_at = now(), done_by = $2 WHERE id = $1", [req.params.entryId, req.user!.id]);
      const resolved = resolve.length
        ? (
            await db.query<{ id: number }>(
              `UPDATE patient_dental_entries SET resolved_at = now(), resolved_by = $3
                WHERE patient_id = $1 AND id = ANY($2) AND removed_at IS NULL AND resolved_at IS NULL RETURNING id`,
              [req.params.id, resolve, req.user!.id],
            )
          ).rows.map((r) => r.id)
        : [];
      await audit(db, req.user!.id, "patient.dental_done", "patient", req.params.id, { entryId: req.params.entryId, resolved });
      return { ok: true, resolved };
    },
  );

  // No longer true of the tooth (treated elsewhere, or out of date). Works on Versum's entries too.
  app.post<{ Params: { id: number; entryId: number } }>(
    "/api/patients/:id/dental-entries/:entryId/resolve",
    { config: { access: "staff", audited: true }, preHandler: guards.chart, schema: { params } },
    async (req, reply) => {
      const e = await entry(req.params.id, req.params.entryId);
      if (!e) return reply.code(404).send({ error: "Nie ma takiego oznaczenia." });
      if (e.resolved_at) return reply.code(409).send({ error: "To oznaczenie jest już nieaktualne." });
      await db.query("UPDATE patient_dental_entries SET resolved_at = now(), resolved_by = $2 WHERE id = $1", [
        req.params.entryId,
        req.user!.id,
      ]);
      await audit(db, req.user!.id, "patient.dental_resolve", "patient", req.params.id, { entryId: req.params.entryId });
      return { ok: true };
    },
  );

  // A mark added by mistake: hidden from the card, kept in the table. Its author or an admin; Versum's stay.
  app.delete<{ Params: { id: number; entryId: number } }>(
    "/api/patients/:id/dental-entries/:entryId",
    { config: { access: "staff", audited: true }, preHandler: guards.chart, schema: { params } },
    async (req, reply) => {
      const e = await entry(req.params.id, req.params.entryId);
      if (!e) return reply.code(404).send({ error: "Nie ma takiego oznaczenia." });
      if (e.kind === null) return reply.code(403).send({ error: "Wpisów z Versum nie można usuwać; można je oznaczyć jako nieaktualne." });
      if (e.created_by !== req.user!.id && req.user!.role !== "admin") {
        return reply.code(403).send({ error: "Oznaczenie może usunąć tylko osoba, która je dodała, albo administrator." });
      }
      await db.query("UPDATE patient_dental_entries SET removed_at = now(), removed_by = $2 WHERE id = $1", [
        req.params.entryId,
        req.user!.id,
      ]);
      await audit(db, req.user!.id, "patient.dental_remove", "patient", req.params.id, { entryId: req.params.entryId });
      return { ok: true };
    },
  );
}
