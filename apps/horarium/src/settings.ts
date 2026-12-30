// Settings: staff list, opening hours per site, and work schedules generated from a weekly pattern.
// The read-only /api/public/* routes are for the reception bot and the clinic website.
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import type pg from "pg";
import { audit, type Db } from "./db.js";

export const CLINIC_TZ = "Europe/Warsaw";
const PUBLIC_CACHE_SECONDS = 60;
/** Longest range one "generate schedule" call may fill (Versum keeps schedules ~2 years ahead). */
export const MAX_GENERATE_DAYS = 800;
const MAX_PUBLIC_DAYS = 62;

/**
 * SQL condition: day `d` (from generate_series) falls in pattern range `p`'s cycle: on or after its first day,
 * and in a working week of an "every N weeks" range (weeks run Monday to Sunday, counted from the week of
 * valid_from). Seeding the demo data uses it too.
 */
export const IN_CYCLE = `(p.valid_from IS NULL OR d::date >= p.valid_from)
  AND (p.every_weeks = 1
       OR ((date_trunc('week', d::date::timestamp)::date - date_trunc('week', p.valid_from::timestamp)::date) / 7) % p.every_weeks = 0)`;

export const WEEKDAYS = ["poniedziałek", "wtorek", "środa", "czwartek", "piątek", "sobota", "niedziela"] as const;

const hhmm = { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" } as const;
const isoDate = { type: "string", format: "date" } as const;
const idParams = { type: "object", properties: { id: { type: "integer" } } } as const;

interface Guards {
  read: preHandlerAsyncHookHandler;
  write: preHandlerAsyncHookHandler;
  admin: preHandlerAsyncHookHandler;
}

function badRequest(message: string) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

/** "08:00:00" from Postgres to "08:00". */
export function shortTime(value: unknown): string | null {
  return typeof value === "string" ? value.slice(0, 5) : null;
}

const STAFF_COLUMNS = {
  name: "name",
  kind: "kind",
  title: "title",
  phone: "phone",
  email: "email",
  active: "active",
  sortOrder: "sort_order",
  color: "color",
  botOffers: "bot_offers",
  specialties: "specialties",
  botSpecialistOnly: "bot_specialist_only",
} as const;

/** Column colours for new people, in order; the same list migration 003 gave existing staff. */
export const STAFF_PALETTE = [
  "#5b9bd5", "#5fc4ad", "#3a9ea5", "#b18cd9", "#7f95e0", "#5fb88a",
  "#e89ab5", "#c08a3e", "#e57373", "#e3b341", "#8bc34a", "#9c6b8e",
] as const;
type StaffField = keyof typeof STAFF_COLUMNS;
type StaffBody = Partial<{
  name: string;
  kind: "person" | "calendar";
  title: string | null;
  phone: string | null;
  email: string | null;
  active: boolean;
  sortOrder: number;
  color: string;
  botOffers: boolean;
  specialties: string | null;
  botSpecialistOnly: boolean;
  sites: string[];
}>;

const staffProps = {
  name: { type: "string", minLength: 1, maxLength: 120 },
  kind: { enum: ["person", "calendar"] },
  title: { type: ["string", "null"], maxLength: 80 },
  phone: { type: ["string", "null"], maxLength: 40 },
  email: { type: ["string", "null"], maxLength: 120 },
  active: { type: "boolean" },
  sortOrder: { type: "integer" },
  color: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
  botOffers: { type: "boolean" },
  specialties: { type: ["string", "null"], maxLength: 200 },
  botSpecialistOnly: { type: "boolean" },
  sites: { type: "array", items: { type: "string" }, minItems: 1, uniqueItems: true },
} as const;

function cleanStaff(body: StaffBody): StaffBody {
  const out = { ...body };
  for (const key of ["title", "phone", "email", "specialties"] as const) {
    if (typeof out[key] === "string") out[key] = out[key]!.trim() || null;
  }
  if (typeof out.name === "string") {
    out.name = out.name.trim();
    if (!out.name) throw badRequest("Podaj imię i nazwisko.");
  }
  if (typeof out.color === "string") out.color = out.color.toLowerCase();
  return out;
}

const STAFF_SELECT = `
  SELECT st.id, st.name, st.kind, st.title, st.phone, st.email, st.active, st.sort_order, st.color, st.bot_offers,
         st.specialties, st.bot_specialist_only,
         COALESCE(array_agg(ss.site_id ORDER BY ss.site_id) FILTER (WHERE ss.site_id IS NOT NULL), '{}') AS sites
    FROM staff st LEFT JOIN staff_sites ss ON ss.staff_id = st.id`;

function staffRow(r: Record<string, unknown>) {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    title: r.title ?? null,
    phone: r.phone ?? null,
    email: r.email ?? null,
    active: r.active,
    sortOrder: r.sort_order,
    color: r.color ?? null,
    // The reception bot may offer this person's free times ("Bot proponuje terminy").
    botOffers: r.bot_offers ?? false,
    // What the bot tells callers this person specialises in, and whether it offers them only for specialist visits.
    specialties: r.specialties ?? null,
    botSpecialistOnly: r.bot_specialist_only ?? false,
    sites: r.sites,
  };
}

type Week = Array<{ weekday: number; opens: string; closes: string }>;

/** A site's weekly hours with days that differ: when it is open, and when its reception desk is staffed. */
interface HoursKind {
  path: string;
  week: "opening_hours" | "desk_hours";
  exceptions: "opening_exceptions" | "desk_exceptions";
  audit: "opening" | "desk";
  /** Who may mark one day: the admin, or reception too ("dziś nie ma rejestracji"). */
  exceptionsBy: "admin" | "desk";
}

const HOURS_KINDS: HoursKind[] = [
  { path: "/api/opening-hours", week: "opening_hours", exceptions: "opening_exceptions", audit: "opening", exceptionsBy: "admin" },
  { path: "/api/desk-hours", week: "desk_hours", exceptions: "desk_exceptions", audit: "desk", exceptionsBy: "desk" },
];

/**
 * Whether someone is at the site's reception desk now, for the phone: "present" or "absent" by its desk hours and
 * that day's exception, "unset" when the site has no desk hours at all (the phone then goes by opening hours).
 */
export async function deskState(db: Db, siteId: string, now = new Date()): Promise<"present" | "absent" | "unset"> {
  const { rows } = await db.query(
    `WITH t AS (SELECT ($2::timestamptz AT TIME ZONE '${CLINIC_TZ}') AS local)
     SELECT e.day IS NOT NULL AS has_exception,
            coalesce(t.local::time >= e.opens AND t.local::time < e.closes, false) AS in_exception,
            EXISTS (SELECT 1 FROM desk_hours h WHERE h.site_id = $1) AS has_week,
            EXISTS (SELECT 1 FROM desk_hours h WHERE h.site_id = $1 AND h.weekday = extract(isodow FROM t.local)
                       AND t.local::time >= h.opens AND t.local::time < h.closes) AS in_week
       FROM t LEFT JOIN desk_exceptions e ON e.site_id = $1 AND e.day = t.local::date`,
    [siteId, now.toISOString()],
  );
  const r = rows[0];
  if (r.has_exception) return r.in_exception ? "present" : "absent";
  if (!r.has_week) return "unset";
  return r.in_week ? "present" : "absent";
}
/**
 * One range of the weekly pattern. `everyWeeks` 2 = every other week, counted from the week of `validFrom`
 * (which is a working week); `validFrom` is also the first day the range applies.
 */
export type PatternDay = {
  weekday: number;
  siteId: string;
  starts: string;
  ends: string;
  everyWeeks?: number;
  validFrom?: string | null;
};

function checkRanges<T extends { weekday: number }>(rows: T[], start: (r: T) => string, end: (r: T) => string) {
  for (const r of rows) {
    if (end(r) <= start(r)) throw badRequest(`${WEEKDAYS[r.weekday - 1]}: koniec przed początkiem.`);
  }
}

/**
 * Two ranges of the same person on the same weekday may not overlap. A calendar column (Higieny) is a chair in
 * each clinic, so with `perSite` only ranges in the same clinic are compared: Poddębice 9–18 and Turek 14–20 on a
 * Friday are fine.
 */
export function overlappingDay(days: PatternDay[], perSite = false): number | null {
  const sorted = [...days].sort((a, b) => a.weekday - b.weekday || a.starts.localeCompare(b.starts));
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length && sorted[j].weekday === sorted[i].weekday; j++) {
      if (perSite && sorted[j].siteId !== sorted[i].siteId) continue;
      if (sorted[j].starts < sorted[i].ends) return sorted[i].weekday;
    }
  }
  return null;
}

/**
 * A person works at one clinic a day: Turek and Poddębice on different days are fine, both on one day
 * are not. Returns the first weekday that names two clinics. ("calendar" columns such as Higienizacja
 * are chairs, not people, and are not checked.)
 */
export function twoSitesOneDay(days: Pick<PatternDay, "weekday" | "siteId">[]): number | null {
  const site = new Map<number, string>();
  for (const d of [...days].sort((a, b) => a.weekday - b.weekday)) {
    const seen = site.get(d.weekday);
    if (seen && seen !== d.siteId) return d.weekday;
    site.set(d.weekday, d.siteId);
  }
  return null;
}

/**
 * Writes a person's saved weekly pattern into `schedules` for every day from..to (both included). Work hours
 * already in that range are replaced; absences stay; days the site is closed (opening exceptions) are skipped.
 */
export async function layOutSchedule(client: Db | pg.PoolClient, staffId: number, from: string, to: string) {
  const removed = await client.query(
    `DELETE FROM schedules
      WHERE staff_id = $1 AND kind = 'work'
        AND starts_at >= ($2::date)::timestamp AT TIME ZONE '${CLINIC_TZ}'
        AND starts_at < ($3::date + 1)::timestamp AT TIME ZONE '${CLINIC_TZ}'`,
    [staffId, from, to],
  );
  const created = await client.query(
    `INSERT INTO schedules (staff_id, site_id, starts_at, ends_at, kind)
     SELECT p.staff_id, p.site_id,
            (d::date + p.starts) AT TIME ZONE '${CLINIC_TZ}',
            (d::date + p.ends) AT TIME ZONE '${CLINIC_TZ}', 'work'
       FROM generate_series($2::date, $3::date, interval '1 day') d
       JOIN work_patterns p ON p.staff_id = $1 AND p.weekday = extract(isodow FROM d) AND ${IN_CYCLE}
      WHERE NOT EXISTS (SELECT 1 FROM opening_exceptions e
                         WHERE e.site_id = p.site_id AND e.day = d::date AND e.opens IS NULL)`,
    [staffId, from, to],
  );
  const skipped = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM generate_series($2::date, $3::date, interval '1 day') d
       JOIN work_patterns p ON p.staff_id = $1 AND p.weekday = extract(isodow FROM d) AND ${IN_CYCLE}
       JOIN opening_exceptions e ON e.site_id = p.site_id AND e.day = d::date AND e.opens IS NULL`,
    [staffId, from, to],
  );
  return { created: created.rowCount ?? 0, removed: removed.rowCount ?? 0, skippedClosed: skipped.rows[0].n };
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function allowPublic(req: FastifyRequest, reply: FastifyReply, origins: string[]) {
  const origin = req.headers.origin;
  if (origin && origins.includes(origin)) {
    reply.header("access-control-allow-origin", origin);
    reply.header("vary", "Origin");
  }
  reply.header("cache-control", `public, max-age=${PUBLIC_CACHE_SECONDS}`);
}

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

export function registerSettings(app: FastifyInstance, db: Db, guards: Guards, publicOrigins: string[]) {
  // --- staff ------------------------------------------------------------------------------
  app.get("/api/staff", { config: { access: "staff" }, preHandler: guards.read }, async () => {
    const { rows } = await db.query(`${STAFF_SELECT} GROUP BY st.id ORDER BY st.sort_order, st.name`);
    return rows.map(staffRow);
  });

  app.post<{ Body: StaffBody }>(
    "/api/staff",
    { config: { access: "staff", audited: true },
      preHandler: guards.admin,
      schema: { body: { type: "object", required: ["name", "sites"], properties: staffProps } },
    },
    async (req, reply) => {
      const body = cleanStaff(req.body);
      const id = await inTransaction(db, async (client) => {
        if (!body.color) {
          const { rows: count } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM staff");
          body.color = STAFF_PALETTE[count[0].n % STAFF_PALETTE.length];
        }
        const keys = (Object.keys(body) as StaffField[]).filter((k) => k in STAFF_COLUMNS);
        const { rows } = await client.query<{ id: number }>(
          `INSERT INTO staff (${keys.map((k) => STAFF_COLUMNS[k]).join(", ")})
           VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
          keys.map((k) => body[k]),
        );
        for (const site of body.sites!) {
          await client.query("INSERT INTO staff_sites (staff_id, site_id) VALUES ($1, $2)", [rows[0].id, site]);
        }
        await audit(client, req.user!.id, "staff.create", "staff", rows[0].id, body);
        return rows[0].id;
      });
      return reply.code(201).send({ id });
    },
  );

  app.patch<{ Params: { id: number }; Body: StaffBody }>(
    "/api/staff/:id",
    { config: { access: "staff", audited: true },
      preHandler: guards.admin,
      schema: { params: idParams, body: { type: "object", properties: staffProps, minProperties: 1 } },
    },
    async (req, reply) => {
      const body = cleanStaff(req.body);
      const keys = (Object.keys(body) as StaffField[]).filter((k) => k in STAFF_COLUMNS);
      const found = await inTransaction(db, async (client) => {
        const exists = await client.query("SELECT 1 FROM staff WHERE id = $1 FOR UPDATE", [req.params.id]);
        if (!exists.rowCount) return false;
        if (keys.length) {
          await client.query(
            `UPDATE staff SET ${keys.map((k, i) => `${STAFF_COLUMNS[k]} = $${i + 2}`).join(", ")} WHERE id = $1`,
            [req.params.id, ...keys.map((k) => body[k])],
          );
        }
        if (body.sites) {
          await client.query("DELETE FROM staff_sites WHERE staff_id = $1", [req.params.id]);
          for (const site of body.sites) {
            await client.query("INSERT INTO staff_sites (staff_id, site_id) VALUES ($1, $2)", [req.params.id, site]);
          }
        }
        await audit(client, req.user!.id, "staff.update", "staff", req.params.id, body);
        return true;
      });
      if (!found) return reply.code(404).send({ error: "Nie ma takiego pracownika." });
      return { ok: true };
    },
  );

  async function siteHours(kind: HoursKind) {
    const [sites, week, exceptions] = await Promise.all([
      db.query("SELECT id, name FROM sites ORDER BY name"),
      db.query(`SELECT * FROM ${kind.week} ORDER BY site_id, weekday`),
      db.query(
        `SELECT * FROM ${kind.exceptions}
          WHERE day >= (now() AT TIME ZONE '${CLINIC_TZ}')::date - 7 ORDER BY site_id, day`,
      ),
    ]);
    return sites.rows.map((s) => ({
      id: s.id as string,
      name: s.name as string,
      week: week.rows
        .filter((r) => r.site_id === s.id)
        .map((r) => ({ weekday: r.weekday, opens: shortTime(r.opens)!, closes: shortTime(r.closes)! })),
      exceptions: exceptions.rows
        .filter((r) => r.site_id === s.id)
        .map((r) => ({
          date: r.day as string,
          opens: shortTime(r.opens),
          closes: shortTime(r.closes),
          closed: r.opens === null,
          note: r.note ?? null,
        })),
    }));
  }

  const openingHours = () => siteHours(HOURS_KINDS[0]);

  // --- opening hours, and the hours reception's desk is staffed ----------------------------
  // The same shape twice: the site's opening hours (the bot, the website, the schedule) and its desk hours (the
  // phone rings at the site only then). Reception may mark a day without a desk itself; the week is the admin's.
  for (const kind of HOURS_KINDS) registerHours(kind, kind.exceptionsBy === "desk" ? guards.write : guards.admin);
  function registerHours(kind: HoursKind, exceptionGuard: preHandlerAsyncHookHandler) {
    app.get(kind.path, { config: { access: "staff" }, preHandler: guards.read }, async () => ({ timezone: CLINIC_TZ, sites: await siteHours(kind) }));

    app.put<{ Params: { site: string }; Body: { week: Week } }>(
      `${kind.path}/:site`,
      { config: { access: "staff", audited: true },
        preHandler: guards.admin,
        schema: {
          body: {
            type: "object",
            required: ["week"],
            properties: {
              week: {
                type: "array",
                maxItems: 7,
                items: {
                  type: "object",
                  required: ["weekday", "opens", "closes"],
                  properties: { weekday: { type: "integer", minimum: 1, maximum: 7 }, opens: hhmm, closes: hhmm },
                },
              },
            },
          },
        },
      },
      async (req, reply) => {
        const { week } = req.body;
        if (new Set(week.map((d) => d.weekday)).size !== week.length) throw badRequest("Każdy dzień tygodnia tylko raz.");
        checkRanges(week, (d) => d.opens, (d) => d.closes);
        const site = await db.query("SELECT 1 FROM sites WHERE id = $1", [req.params.site]);
        if (!site.rowCount) return reply.code(404).send({ error: "Nie ma takiej placówki." });
        await inTransaction(db, async (client) => {
          await client.query(`DELETE FROM ${kind.week} WHERE site_id = $1`, [req.params.site]);
          for (const d of week) {
            await client.query(`INSERT INTO ${kind.week} (site_id, weekday, opens, closes) VALUES ($1, $2, $3, $4)`, [
              req.params.site,
              d.weekday,
              d.opens,
              d.closes,
            ]);
          }
          await audit(client, req.user!.id, `${kind.audit}_hours.update`, "site", req.params.site, { week });
        });
        return { ok: true };
      },
    );

    app.put<{ Params: { site: string; day: string }; Body: { opens?: string | null; closes?: string | null; note?: string | null } }>(
      `${kind.path}/:site/exceptions/:day`,
      { config: { access: "staff", audited: true },
        preHandler: exceptionGuard,
        schema: {
          params: { type: "object", properties: { site: { type: "string" }, day: isoDate } },
          body: {
            type: "object",
            properties: {
              opens: { anyOf: [hhmm, { type: "null" }] },
              closes: { anyOf: [hhmm, { type: "null" }] },
              note: { type: ["string", "null"], maxLength: 120 },
            },
          },
        },
      },
      async (req) => {
        const opens = req.body.opens ?? null;
        const closes = req.body.closes ?? null;
        if ((opens === null) !== (closes === null)) throw badRequest("Podaj obie godziny albo żadnej (zamknięte).");
        if (opens && closes && closes <= opens) throw badRequest("Koniec przed początkiem.");
        const note = req.body.note?.trim() || null;
        await db.query(
          `INSERT INTO ${kind.exceptions} (site_id, day, opens, closes, note) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (site_id, day) DO UPDATE SET opens = $3, closes = $4, note = $5`,
          [req.params.site, req.params.day, opens, closes, note],
        );
        await audit(db, req.user!.id, `${kind.audit}_exception.set`, "site", req.params.site, { day: req.params.day, opens, closes, note });
        return { ok: true };
      },
    );

    app.delete<{ Params: { site: string; day: string } }>(
      `${kind.path}/:site/exceptions/:day`,
      { config: { access: "staff", audited: true },
        preHandler: exceptionGuard,
        schema: { params: { type: "object", properties: { site: { type: "string" }, day: isoDate } } },
      },
      async (req, reply) => {
        const { rowCount } = await db.query(`DELETE FROM ${kind.exceptions} WHERE site_id = $1 AND day = $2`, [
          req.params.site,
          req.params.day,
        ]);
        if (!rowCount) return reply.code(404).send({ error: "Nie ma takiego wpisu." });
        await audit(db, req.user!.id, `${kind.audit}_exception.delete`, "site", req.params.site, { day: req.params.day });
        return { ok: true };
      },
    );
  }

  // --- work pattern and schedule -----------------------------------------------------------
  // Everyone reads the schedule; only an admin changes it (the clinic's decision of 3.12.2026).
  async function pattern(staffId: number): Promise<PatternDay[]> {
    const { rows } = await db.query(`SELECT *, to_char(valid_from, 'YYYY-MM-DD') AS valid_from_day FROM work_patterns
        WHERE staff_id = $1 ORDER BY weekday, starts, site_id`, [staffId]);
    return rows.map((r) => ({
      weekday: r.weekday,
      siteId: r.site_id,
      starts: shortTime(r.starts)!,
      ends: shortTime(r.ends)!,
      everyWeeks: r.every_weeks,
      validFrom: r.valid_from_day ?? null,
    }));
  }

  app.get<{ Params: { id: number } }>(
    "/api/staff/:id/pattern",
    { config: { access: "staff" }, preHandler: guards.read, schema: { params: idParams } },
    async (req) => pattern(req.params.id),
  );

  app.put<{ Params: { id: number }; Body: { days: PatternDay[] } }>(
    "/api/staff/:id/pattern",
    { config: { access: "staff", audited: true },
      preHandler: guards.admin,
      schema: {
        params: idParams,
        body: {
          type: "object",
          required: ["days"],
          properties: {
            days: {
              type: "array",
              maxItems: 28,
              items: {
                type: "object",
                required: ["weekday", "siteId", "starts", "ends"],
                properties: {
                  weekday: { type: "integer", minimum: 1, maximum: 7 },
                  siteId: { type: "string" },
                  starts: hhmm,
                  ends: hhmm,
                  everyWeeks: { type: "integer", minimum: 1, maximum: 2 },
                  validFrom: { anyOf: [isoDate, { type: "null" }] },
                },
              },
            },
          },
        },
      },
    },
    async (req, reply) => {
      const { days } = req.body;
      checkRanges(days, (d) => d.starts, (d) => d.ends);
      const cycle = days.find((d) => (d.everyWeeks ?? 1) > 1 && !d.validFrom);
      if (cycle) throw badRequest(`${WEEKDAYS[cycle.weekday - 1]}: przy „co 2 tygodnie” podaj, od którego dnia.`);
      const staff = await db.query<{ kind: string }>("SELECT kind FROM staff WHERE id = $1", [req.params.id]);
      if (!staff.rowCount) return reply.code(404).send({ error: "Nie ma takiego pracownika." });
      const clash = overlappingDay(days, staff.rows[0].kind === "calendar");
      if (clash) throw badRequest(`${WEEKDAYS[clash - 1]}: godziny nachodzą na siebie.`);
      const split = staff.rows[0].kind === "person" ? twoSitesOneDay(days) : null;
      if (split) throw badRequest(`${WEEKDAYS[split - 1]}: jednego dnia można pracować tylko w jednej klinice.`);
      await inTransaction(db, async (client) => {
        await client.query("DELETE FROM work_patterns WHERE staff_id = $1", [req.params.id]);
        for (const d of days) {
          await client.query(
            `INSERT INTO work_patterns (staff_id, weekday, site_id, starts, ends, every_weeks, valid_from)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [req.params.id, d.weekday, d.siteId, d.starts, d.ends, d.everyWeeks ?? 1, d.validFrom ?? null],
          );
        }
        await audit(client, req.user!.id, "work_pattern.update", "staff", req.params.id, { days });
      });
      return { ok: true };
    },
  );

  // Writes the saved weekly pattern into `schedules` for every day from..to (both included).
  // Work hours already in that range are replaced; absences stay. Days the site is closed
  // (holiday in opening exceptions) are skipped.
  app.post<{ Params: { id: number }; Body: { from: string; to: string } }>(
    "/api/staff/:id/schedule/generate",
    { config: { access: "staff", audited: true },
      preHandler: guards.admin,
      schema: {
        params: idParams,
        body: { type: "object", required: ["from", "to"], properties: { from: isoDate, to: isoDate } },
      },
    },
    async (req, reply) => {
      const { from, to } = req.body;
      const span = daysBetween(from, to);
      if (span < 0) throw badRequest("Data „do” jest przed „od”.");
      if (span >= MAX_GENERATE_DAYS) throw badRequest(`Najwyżej ${MAX_GENERATE_DAYS} dni naraz.`);
      const staff = await db.query("SELECT 1 FROM staff WHERE id = $1", [req.params.id]);
      if (!staff.rowCount) return reply.code(404).send({ error: "Nie ma takiego pracownika." });
      const result = await inTransaction(db, async (client) => {
        const counts = await layOutSchedule(client, req.params.id, from, to);
        await audit(client, req.user!.id, "schedule.generate", "staff", req.params.id, { from, to, ...counts });
        return counts;
      });
      return result;
    },
  );

  // How far ahead each active person's working hours go (the last day with hours, clinic time), and
  // whether they have a weekly pattern to lay out. Without hours on a day nobody gets a column in the
  // calendar, so a schedule that runs out (e.g. at the new year) looks like "nobody can book".
  app.get(
    "/api/schedules/coverage",
    { config: { access: "staff" }, preHandler: guards.read },
    async () => {
      const { rows } = await db.query<{ id: number; last_day: string | null; has_pattern: boolean }>(
        `SELECT st.id,
                to_char(max(sc.ends_at - interval '1 second') AT TIME ZONE '${CLINIC_TZ}', 'YYYY-MM-DD') AS last_day,
                EXISTS (SELECT 1 FROM work_patterns p WHERE p.staff_id = st.id) AS has_pattern
           FROM staff st
           LEFT JOIN schedules sc ON sc.staff_id = st.id AND sc.kind = 'work'
          WHERE st.active
          GROUP BY st.id
          ORDER BY st.id`,
      );
      return rows.map((r) => ({ staffId: r.id, lastDay: r.last_day, hasPattern: r.has_pattern }));
    },
  );

  app.get<{ Params: { id: number }; Querystring: { from: string; to: string } }>(
    "/api/staff/:id/schedules",
    { config: { access: "staff" },
      preHandler: guards.read,
      schema: {
        params: idParams,
        querystring: { type: "object", required: ["from", "to"], properties: { from: isoDate, to: isoDate } },
      },
    },
    async (req) => {
      const { rows } = await db.query(
        `SELECT * FROM schedules
          WHERE staff_id = $1
            AND ends_at > ($2::date)::timestamp AT TIME ZONE '${CLINIC_TZ}'
            AND starts_at < ($3::date + 1)::timestamp AT TIME ZONE '${CLINIC_TZ}'
          ORDER BY starts_at`,
        [req.params.id, req.query.from, req.query.to],
      );
      return rows.map((r) => ({
        id: r.id,
        staffId: r.staff_id,
        siteId: r.site_id,
        startsAt: (r.starts_at as Date).toISOString(),
        endsAt: (r.ends_at as Date).toISOString(),
        kind: r.kind,
      }));
    },
  );

  // --- public: for the reception bot and the website ---------------------------------------
  const publicRange = {
    type: "object",
    properties: { from: isoDate, days: { type: "integer", minimum: 1, maximum: MAX_PUBLIC_DAYS } },
  } as const;

  // Opening hours of every site: the regular week plus the effective hours day by day
  // (holidays and changed days applied), from `from` (default: today in the clinic) for `days` days.
  app.get<{ Querystring: { from?: string; days?: number } }>(
    "/api/public/opening-hours",
    { config: { access: "public" }, schema: { querystring: publicRange } },
    async (req, reply) => {
      allowPublic(req, reply, publicOrigins);
      const days = req.query.days ?? 14;
      const [{ rows }, now, sites] = await Promise.all([
        db.query(
          `WITH range AS (
             SELECT d::date AS day
               FROM generate_series(COALESCE($1::date, (now() AT TIME ZONE '${CLINIC_TZ}')::date),
                                    COALESCE($1::date, (now() AT TIME ZONE '${CLINIC_TZ}')::date) + ($2::int - 1),
                                    interval '1 day') d)
           SELECT s.id AS site_id, r.day, extract(isodow FROM r.day)::int AS weekday,
                  e.day IS NOT NULL AS changed, e.opens AS e_opens, e.closes AS e_closes, e.note,
                  h.opens, h.closes
             FROM sites s CROSS JOIN range r
             LEFT JOIN opening_exceptions e ON e.site_id = s.id AND e.day = r.day
             LEFT JOIN opening_hours h ON h.site_id = s.id AND h.weekday = extract(isodow FROM r.day)
            ORDER BY s.id, r.day`,
          [req.query.from ?? null, days],
        ),
        db.query<{ day: string; time: string }>(
          `SELECT to_char(now() AT TIME ZONE '${CLINIC_TZ}', 'YYYY-MM-DD') AS day,
                  to_char(now() AT TIME ZONE '${CLINIC_TZ}', 'HH24:MI') AS time`,
        ),
        openingHours(),
      ]);
      const { day: today, time } = now.rows[0];
      return {
        timezone: CLINIC_TZ,
        generatedAt: new Date().toISOString(),
        sites: sites.map((s) => {
          const calendar = rows
            .filter((r) => r.site_id === s.id)
            .map((r) => {
              const opens = shortTime(r.changed ? r.e_opens : r.opens);
              const closes = shortTime(r.changed ? r.e_closes : r.closes);
              return {
                date: r.day as string,
                weekday: WEEKDAYS[r.weekday - 1],
                open: opens !== null,
                opens,
                closes,
                note: r.note ?? null,
              };
            });
          const todayRow = calendar.find((d) => d.date === today);
          return {
            id: s.id,
            name: s.name,
            week: WEEKDAYS.map((name, i) => {
              const d = s.week.find((w) => w.weekday === i + 1);
              return { weekday: name, open: !!d, opens: d?.opens ?? null, closes: d?.closes ?? null };
            }),
            openNow: todayRow ? todayRow.open && todayRow.opens! <= time && time < todayRow.closes! : null,
            days: calendar,
          };
        }),
      };
    },
  );
}
