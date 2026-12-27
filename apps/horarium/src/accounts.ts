// Staff accounts. Reception, doctors and hygienists ask for an account themselves on a clinic computer;
// it stays off until an admin approves it on the "Konta" screen. Admin accounts are made on the server
// (scripts/create-user.ts). Admins block accounts and reset someone's second factor here.
import type { FastifyInstance, preHandlerAsyncHookHandler } from "fastify";
import { hashPassword, MIN_PASSWORD_LENGTH, type Role } from "./auth.js";
import { audit, type Db } from "./db.js";
import type { LoginLimiter } from "./login-limit.js";
import { inTrustedNetwork } from "./totp.js";
import type { TwoFactorConfig } from "./two-factor.js";

/** Roles a person may ask for themselves. Admins are never self-made. */
export const REQUESTABLE_ROLES = ["reception", "doctor", "hygienist"] as const satisfies readonly Role[];
const PG_UNIQUE_VIOLATION = "23505";

function accountRow(r: Record<string, unknown>) {
  return {
    id: r.id as number,
    login: r.login as string,
    name: r.name as string,
    role: r.role as Role,
    staffId: (r.staff_id as number | null) ?? null,
    staffName: (r.staff_name as string | null) ?? null,
    active: r.active as boolean,
    pending: r.requested_at !== null && r.approved_at === null && !r.active,
    twoFactor: r.totp_enabled_at !== null,
    requestedAt: r.requested_at ?? null,
    lastLoginAt: r.last_login_at ?? null,
  };
}

/** Requests from outside the clinic are refused while this many wait for an admin. */
const MAX_WAITING_FROM_OUTSIDE = 20;

export function registerAccounts(
  app: FastifyInstance,
  db: Db,
  deps: { admin: preHandlerAsyncHookHandler; limiter: LoginLimiter; twoFactor: TwoFactorConfig | null },
) {
  const fromClinic = (ip: string) => !!deps.twoFactor && inTrustedNetwork(ip, deps.twoFactor.trustedNetworks, deps.twoFactor.trustedExclude);

  const mayAsk = (ip: string) => fromClinic(ip) || (!!deps.twoFactor && !!deps.twoFactor.openSignup);

  app.get("/api/auth/register", { config: { access: "public" } }, async (req) => ({ allowed: mayAsk(req.ip) }));

  app.post<{ Body: { name: string; login: string; password: string; role: (typeof REQUESTABLE_ROLES)[number] } }>(
    "/api/auth/register",
    { config: { access: "public", audited: true },
      schema: {
        body: {
          type: "object",
          required: ["name", "login", "password", "role"],
          properties: {
            name: { type: "string", minLength: 3, maxLength: 80 },
            login: { type: "string", minLength: 3, maxLength: 64, pattern: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$" },
            password: { type: "string", minLength: MIN_PASSWORD_LENGTH, maxLength: 200 },
            role: { type: "string", enum: [...REQUESTABLE_ROLES] },
          },
        },
      },
    },
    async (req, reply) => {
      if (!mayAsk(req.ip)) return reply.code(403).send({ error: "Konto można założyć tylko na komputerze w klinice." });
      if (!fromClinic(req.ip)) {
        // Open to the internet: a full waiting list stops a flood of requests from many addresses.
        const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM users WHERE requested_at IS NOT NULL AND approved_at IS NULL AND NOT active");
        if (rows[0].n >= MAX_WAITING_FROM_OUTSIDE) {
          return reply.code(429).send({ error: "Za dużo wniosków czeka na zatwierdzenie. Poproś administratora o zatwierdzenie i spróbuj później." });
        }
      }
      const key = `register|${req.ip}`;
      const wait = deps.limiter.retryAfter(req.ip, key);
      if (wait) return reply.code(429).header("retry-after", String(wait)).send({ error: "Za dużo prób. Spróbuj później." });
      // Counts every request, so one computer cannot fill the list with requests.
      deps.limiter.fail(req.ip, key);
      try {
        const { rows } = await db.query<{ id: number }>(
          `INSERT INTO users (login, name, role, password_hash, active, requested_at)
           VALUES ($1, $2, $3, $4, false, now()) RETURNING id`,
          [req.body.login.trim().toLowerCase(), req.body.name.trim(), req.body.role, await hashPassword(req.body.password)],
        );
        await audit(db, null, "user.requested", "user", rows[0].id, { role: req.body.role, ip: req.ip });
        return { ok: true };
      } catch (error) {
        if ((error as { code?: string }).code === PG_UNIQUE_VIOLATION) {
          return reply.code(409).send({ error: "Konto z tym e-mailem już istnieje." });
        }
        throw error;
      }
    },
  );

  app.get("/api/users", { config: { access: "staff" }, preHandler: deps.admin }, async () => {
    const { rows } = await db.query(
      `SELECT u.id, u.login, u.name, u.role, u.staff_id, st.name AS staff_name, u.active, u.requested_at, u.approved_at,
              u.totp_enabled_at, u.last_login_at
         FROM users u LEFT JOIN staff st ON st.id = u.staff_id
        ORDER BY (u.requested_at IS NOT NULL AND u.approved_at IS NULL AND NOT u.active) DESC, u.active DESC, u.name`,
    );
    return rows.map(accountRow);
  });

  app.patch<{ Params: { id: string }; Body: { role?: Role; staffId?: number | null; active?: boolean } }>(
    "/api/users/:id",
    { config: { access: "staff", audited: true },
      preHandler: deps.admin,
      schema: {
        body: {
          type: "object",
          minProperties: 1,
          properties: {
            role: { type: "string", enum: [...REQUESTABLE_ROLES, "admin"] },
            staffId: { type: ["integer", "null"] },
            active: { type: "boolean" },
          },
        },
      },
    },
    async (req, reply) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return reply.code(404).send({ error: "Nie ma takiego konta." });
      if (id === req.user!.id) return reply.code(403).send({ error: "Własne konto zmienia inny administrator." });
      const { rows } = await db.query("SELECT id, role, active, requested_at, approved_at FROM users WHERE id = $1", [id]);
      const before = rows[0];
      if (!before) return reply.code(404).send({ error: "Nie ma takiego konta." });
      // Admin rights are given on the server only, never by a click.
      if (req.body.role === "admin" && before.role !== "admin") {
        return reply.code(403).send({ error: "Administratora zakłada się na serwerze." });
      }
      const approving = req.body.active === true && before.requested_at !== null && before.approved_at === null;
      await db.query(
        `UPDATE users SET role = COALESCE($2, role),
                          staff_id = CASE WHEN $3::boolean THEN $4::integer ELSE staff_id END,
                          active = COALESCE($5, active),
                          approved_at = CASE WHEN $6 THEN now() ELSE approved_at END,
                          approved_by = CASE WHEN $6 THEN $7 ELSE approved_by END
          WHERE id = $1`,
        [id, req.body.role ?? null, "staffId" in req.body, req.body.staffId ?? null, req.body.active ?? null, approving, req.user!.id],
      );
      if (req.body.active === false) {
        await db.query("DELETE FROM sessions WHERE user_id = $1", [id]);
        await db.query("DELETE FROM trusted_devices WHERE user_id = $1", [id]);
      }
      const action = approving ? "user.approved" : req.body.active === false ? "user.blocked" : "user.update";
      await audit(db, req.user!.id, action, "user", id, req.body);
      return { ok: true };
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/users/:id",
    { config: { access: "staff", audited: true }, preHandler: deps.admin },
    async (req, reply) => {
      // Only a request nobody approved can go: approved accounts sign the change log, so they are blocked instead.
      const { rowCount } = await db.query(
        "DELETE FROM users WHERE id = $1 AND requested_at IS NOT NULL AND approved_at IS NULL AND NOT active AND last_login_at IS NULL",
        [Number(req.params.id)],
      );
      if (!rowCount) return reply.code(409).send({ error: "Usunąć można tylko niezatwierdzoną prośbę. Konto zablokuj." });
      await audit(db, req.user!.id, "user.request_rejected", "user", req.params.id);
      return { ok: true };
    },
  );
}
