// Services and price list: one table for the desk, the bot and the clinic website.
import type { FastifyInstance, preHandlerAsyncHookHandler } from "fastify";
import type { Service, ServicePatch } from "./contract.js";
import { audit, type Db } from "./db.js";

const COLUMNS: Record<keyof ServicePatch, string> = {
  category: "category",
  name: "name",
  description: "description",
  durationMinutes: "duration_minutes",
  priceMin: "price_min",
  priceMax: "price_max",
  priceNote: "price_note",
  showOnline: "show_online",
  sortOrder: "sort_order",
  active: "active",
  priced: "priced",
};

const PROPS = {
  category: { type: "string", minLength: 1, maxLength: 80 },
  name: { type: "string", minLength: 1, maxLength: 160 },
  description: { type: ["string", "null"], maxLength: 2000 },
  durationMinutes: { type: "integer", minimum: 5, maximum: 480 },
  priceMin: { type: ["number", "null"], minimum: 0 },
  priceMax: { type: ["number", "null"], minimum: 0 },
  priceNote: { type: ["string", "null"], maxLength: 80 },
  showOnline: { type: "boolean" },
  sortOrder: { type: "integer" },
  active: { type: "boolean" },
  priced: { type: "boolean" },
} as const;

const PUBLIC_CACHE_SECONDS = 300;

/** The treatment stages migration 028 adds: [name, minutes]. The demo data adds the same ones. */
export const TREATMENT_STAGES: ReadonlyArray<readonly [string, number]> = [
  ["Wzorniki zwarciowe", 30],
  ["Przymiarka protezy próbnej", 30],
  ["Oddanie protezy", 30],
  ["Przymiarka podbudowy protetycznej", 30],
  ["Usunięcie szwów", 15],
  ["Odsłonięcie implantu", 30],
  ["Kontrola pozabiegowa", 15],
];
export const STAGE_CATEGORY = "Etapy leczenia";
// Reception books fillings most often, so this category opens the list in the booking dialog (asked 29.12.2026).
// The rest stays alphabetical. The website price list keeps its own order.
export const FIRST_CATEGORY = "Stomatologia zachowawcza";

/** A treatment stage has no price and is never on the website. */
const STAGE_FIELDS = { priceMin: null, priceMax: null, priceNote: null, showOnline: false } as const;

/** Rows come out of the database already in the shape of `Service`: no mapper, no casts. */
const SELECT = `SELECT id, category, name, description, duration_minutes AS "durationMinutes", price_min::float AS "priceMin",
    price_max::float AS "priceMax", price_note AS "priceNote", show_online AS "showOnline", sort_order AS "sortOrder",
    active, priced, updated_at AS "updatedAt" FROM services`;

function badRequest(message: string) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

const isColumn = (key: string): key is keyof ServicePatch => key in COLUMNS;
const columnKeys = (patch: ServicePatch) => Object.keys(patch).filter(isColumn);

/** priceMax defaults to priceMin (a single price), and may not be below it. */
function checkPrices(min: number | null | undefined, max: number | null | undefined) {
  if (min != null && max != null && max < min) throw badRequest("Cena „do” jest niższa niż „od”.");
}

export function registerServices(
  app: FastifyInstance,
  db: Db,
  guards: { read: preHandlerAsyncHookHandler; admin: preHandlerAsyncHookHandler },
  publicOrigins: string[],
) {
  app.get<{ Querystring: { all?: boolean } }>(
    "/api/services",
    { config: { access: "staff" },
      preHandler: guards.read,
      schema: { querystring: { type: "object", properties: { all: { type: "boolean" } } } },
    },
    async (req) => {
      const { rows } = await db.query<Service & { updatedAt?: Date }>(
        `${SELECT} WHERE ($1 OR active) ORDER BY category <> $2, category, sort_order, name`,
        [req.query.all === true && req.user?.role === "admin", FIRST_CATEGORY],
      );
      for (const row of rows) delete row.updatedAt;
      return rows;
    },
  );

  app.post<{ Body: ServicePatch }>(
    "/api/services",
    { config: { access: "staff", audited: true },
      preHandler: guards.admin,
      schema: {
        body: { type: "object", required: ["category", "name", "durationMinutes"], properties: PROPS },
      },
    },
    async (req, reply) => {
      const b: ServicePatch = { ...req.body };
      if (b.priced === false) Object.assign(b, STAGE_FIELDS);
      if (b.priceMax === undefined) b.priceMax = b.priceMin ?? null;
      checkPrices(b.priceMin, b.priceMax);
      const keys = columnKeys(b);
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO services (${keys.map((k) => COLUMNS[k]).join(", ")})
         VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
        keys.map((k) => b[k]),
      );
      await audit(db, req.user!.id, "service.create", "service", rows[0].id, b);
      return reply.code(201).send({ id: rows[0].id });
    },
  );

  app.patch<{ Params: { id: number }; Body: ServicePatch }>(
    "/api/services/:id",
    { config: { access: "staff", audited: true },
      preHandler: guards.admin,
      schema: {
        params: { type: "object", properties: { id: { type: "integer" } } },
        body: { type: "object", properties: PROPS, minProperties: 1 },
      },
    },
    async (req, reply) => {
      const before = (await db.query<Service>(`${SELECT} WHERE id = $1`, [req.params.id])).rows[0];
      if (!before) return reply.code(404).send({ error: "Nie ma takiej usługi." });
      const b = req.body.priced === false ? { ...req.body, ...STAGE_FIELDS } : req.body;
      // A stage stays without a price and off the website until it is put back on the price list.
      if (!before.priced && b.priced !== true && (b.priceMin != null || b.priceMax != null || b.showOnline === true)) {
        throw badRequest("Etap leczenia nie ma ceny i nie jest na stronie. Najpierw zaznacz, że jest w cenniku.");
      }
      checkPrices(b.priceMin === undefined ? before.priceMin : b.priceMin, b.priceMax === undefined ? before.priceMax : b.priceMax);
      const keys = columnKeys(b);
      if (!keys.length) throw badRequest("Brak pól do zmiany.");
      await db.query(
        `UPDATE services SET ${keys.map((k, i) => `${COLUMNS[k]} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1`,
        [req.params.id, ...keys.map((k) => b[k])],
      );
      const changes = Object.fromEntries(keys.map((k) => [k, { from: before[k], to: b[k] }]));
      await audit(db, req.user!.id, "service.update", "service", req.params.id, changes);
      return { ok: true };
    },
  );

  // Public price list for the clinic website. No login, read-only, only services marked for the website.
  // Publish just this path through the tunnel; the rest of the API stays inside the clinic network.
  app.get("/api/public/services", { config: { access: "public" } }, async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && publicOrigins.includes(origin)) {
      reply.header("access-control-allow-origin", origin);
      reply.header("vary", "Origin");
    }
    reply.header("cache-control", `public, max-age=${PUBLIC_CACHE_SECONDS}`);
    const { rows } = await db.query<Service & { updatedAt: Date }>(
      `${SELECT} WHERE active AND show_online AND priced ORDER BY category, sort_order, name`,
    );
    const grouped = new Map<string, object[]>();
    for (const { category, name, description, durationMinutes, priceMin, priceMax, priceNote } of rows) {
      const service = { name, description, durationMinutes, priceMin, priceMax, priceNote };
      grouped.set(category, [...(grouped.get(category) ?? []), service]);
    }
    const categories = [...grouped].map(([name, services]) => ({ name, services }));
    const updatedAt = rows.length ? new Date(Math.max(...rows.map((r) => r.updatedAt.getTime()))).toISOString() : null;
    return { currency: "PLN", updatedAt, categories };
  });
}
