// "Porada telefoniczna" on the patient card: a phone call with a patient, written into the medical record.
// Kept apart from appointments on purpose: no time in the calendar or the working hours, no SMS, and so no
// place in the statistics. Anyone at the clinic writes one (as the visit description); its author or an
// admin corrects or removes it. The change log keeps only that it happened, never the medical text.
import type { FastifyInstance, preHandlerAsyncHookHandler } from "fastify";
import { audit, type Db, type Queryable } from "./db.js";

type Guard = preHandlerAsyncHookHandler;

export interface PhoneConsultationOut {
  id: number;
  calledAt: string;
  staffId: number | null;
  /** Who spoke with the patient: the staff card's name, else who wrote it. */
  staffName: string | null;
  description: string;
  createdById: number | null;
  createdByName: string | null;
  updatedAt: string | null;
}

/** The card's phone consultations, newest first; those removed as mistakes are left out. */
export async function loadPhoneConsultations(db: Queryable, patientId: number): Promise<PhoneConsultationOut[]> {
  const { rows } = await db.query(
    `SELECT c.id, c.called_at, c.staff_id, s.name AS staff_name, c.description, c.created_by, u.name AS created_by_name,
            c.updated_at
       FROM patient_phone_consultations c
       LEFT JOIN staff s ON s.id = c.staff_id
       LEFT JOIN users u ON u.id = c.created_by
      WHERE c.patient_id = $1 AND c.removed_at IS NULL
      ORDER BY c.called_at DESC, c.id DESC`,
    [patientId],
  );
  return rows.map((r) => ({
    id: r.id,
    calledAt: (r.called_at as Date).toISOString(),
    staffId: r.staff_id ?? null,
    staffName: r.staff_name ?? r.created_by_name ?? null,
    description: r.description,
    createdById: r.created_by ?? null,
    createdByName: r.created_by_name ?? null,
    updatedAt: r.updated_at ? (r.updated_at as Date).toISOString() : null,
  }));
}

interface Body {
  calledAt?: string;
  staffId?: number | null;
  description: string;
}

const params = {
  type: "object",
  properties: { id: { type: "integer" }, consultationId: { type: "integer" } },
} as const;
const body = (required: string[]) =>
  ({
    type: "object",
    required,
    additionalProperties: false,
    properties: {
      calledAt: { type: "string", format: "date-time" },
      staffId: { type: ["integer", "null"] },
      description: { type: "string", maxLength: 20000 },
    },
  }) as const;

/** A call cannot be logged ahead of time; a few minutes of clock difference are let through. */
const inFuture = (at: string) => Date.parse(at) > Date.now() + 10 * 60_000;

export function registerPhoneConsultations(app: FastifyInstance, db: Db, guards: { write: Guard }): void {
  app.post<{ Params: { id: number }; Body: Body }>(
    "/api/patients/:id/phone-consultations",
    { config: { access: "staff", audited: true }, preHandler: guards.write, schema: { params, body: body(["description"]) } },
    async (req, reply) => {
      const description = req.body.description.trim();
      if (!description) return reply.code(400).send({ error: "Opisz, czego dotyczyła rozmowa." });
      if (req.body.calledAt && inFuture(req.body.calledAt)) {
        return reply.code(400).send({ error: "Porady telefonicznej nie można zapisać z datą w przyszłości." });
      }
      // Who spoke: as chosen, else the doctor or hygienist writing it.
      const staffId = req.body.staffId === undefined ? (req.user!.staffId ?? null) : req.body.staffId;
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO patient_phone_consultations (patient_id, called_at, staff_id, description, created_by)
         SELECT p.id, coalesce($2::timestamptz, now()), $3, $4, $5 FROM patients p WHERE p.id = $1
         RETURNING id`,
        [req.params.id, req.body.calledAt ?? null, staffId, description, req.user!.id],
      );
      if (!rows[0]) return reply.code(404).send({ error: "Nie ma takiego pacjenta." });
      await audit(db, req.user!.id, "patient.phone_add", "patient", req.params.id, { consultationId: rows[0].id });
      return reply.code(201).send({ id: rows[0].id });
    },
  );

  const owned = async (req: { params: { id: number; consultationId: number }; user: { id: number; role: string } | null }) => {
    const { rows } = await db.query<{ created_by: number | null }>(
      "SELECT created_by FROM patient_phone_consultations WHERE id = $1 AND patient_id = $2 AND removed_at IS NULL",
      [req.params.consultationId, req.params.id],
    );
    if (!rows[0]) return { code: 404, error: "Nie ma takiej porady telefonicznej." } as const;
    if (rows[0].created_by !== req.user!.id && req.user!.role !== "admin") {
      return { code: 403, error: "Poradę może zmienić lub usunąć tylko osoba, która ją zapisała, albo administrator." } as const;
    }
    return null;
  };

  app.patch<{ Params: { id: number; consultationId: number }; Body: Partial<Body> }>(
    "/api/patients/:id/phone-consultations/:consultationId",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.write,
      schema: { params, body: { ...body([]), minProperties: 1 } },
    },
    async (req, reply) => {
      const denied = await owned(req);
      if (denied) return reply.code(denied.code).send({ error: denied.error });
      const description = req.body.description?.trim();
      if (req.body.description !== undefined && !description) return reply.code(400).send({ error: "Opisz, czego dotyczyła rozmowa." });
      if (req.body.calledAt && inFuture(req.body.calledAt)) {
        return reply.code(400).send({ error: "Porady telefonicznej nie można zapisać z datą w przyszłości." });
      }
      await db.query(
        `UPDATE patient_phone_consultations
            SET called_at = coalesce($2::timestamptz, called_at),
                staff_id = CASE WHEN $3 THEN $4 ELSE staff_id END,
                description = coalesce($5, description),
                updated_at = now(), updated_by = $6
          WHERE id = $1`,
        [req.params.consultationId, req.body.calledAt ?? null, req.body.staffId !== undefined, req.body.staffId ?? null, description ?? null, req.user!.id],
      );
      const fields = Object.keys(req.body);
      await audit(db, req.user!.id, "patient.phone_update", "patient", req.params.id, { consultationId: req.params.consultationId, fields });
      return { ok: true };
    },
  );

  app.delete<{ Params: { id: number; consultationId: number } }>(
    "/api/patients/:id/phone-consultations/:consultationId",
    { config: { access: "staff", audited: true }, preHandler: guards.write, schema: { params } },
    async (req, reply) => {
      const denied = await owned(req);
      if (denied) return reply.code(denied.code).send({ error: denied.error });
      await db.query("UPDATE patient_phone_consultations SET removed_at = now(), removed_by = $2 WHERE id = $1", [
        req.params.consultationId,
        req.user!.id,
      ]);
      await audit(db, req.user!.id, "patient.phone_remove", "patient", req.params.id, { consultationId: req.params.consultationId });
      return { ok: true };
    },
  );
}
