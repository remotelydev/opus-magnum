// Second factor for every login. After the password, the browser holds a 10-minute pending session that
// can only do what is here: set up the authenticator app (first login) or type its code (or a backup
// code). A clinic computer can be trusted for 30 days, so reception does not type a code every morning;
// only addresses in the clinic network qualify, never the VPN.
import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import QRCode from "qrcode";
import {
  completeSession,
  newToken,
  openSession,
  PENDING_MAX_AGE_SECONDS,
  pendingUserForToken,
  SESSION_MAX_AGE_SECONDS,
  type User,
} from "./auth.js";
import { audit, type Db } from "./db.js";
import type { LoginLimiter } from "./login-limit.js";
import {
  decryptSecret,
  encryptSecret,
  inTrustedNetwork,
  matchTotp,
  newBackupCodes,
  newTotpSecret,
  normalizeBackupCode,
  otpauthUri,
  parseKey,
} from "./totp.js";

const TRUSTED_DAYS = 30;
const TRUSTED_COOKIE = "trusted";

export interface TwoFactorConfig {
  /** Encrypts the TOTP secrets (HORARIUM_TOTP_KEY); without it nobody can set up or use the second factor. */
  key: Buffer | null;
  /** Networks whose computers may be trusted for 30 days, e.g. ["192.168.1.0/24"]. Empty: none. */
  trustedNetworks: string[];
  /** Addresses inside those networks that are never trusted, e.g. the router VPN clients come through. */
  trustedExclude: string[];
  /**
   * OPEN_SIGNUP=on: anyone may ask for an account, also from outside the clinic (through the tunnel).
   * The account still stays off until an admin approves it, and needs the second factor at every
   * login from outside. Computers outside TRUSTED_NETWORKS are still never remembered.
   */
  openSignup?: boolean;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function readCookie(req: FastifyRequest, name: string): string | null {
  const m = req.headers.cookie?.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

function sessionToken(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) return header.slice(7);
  return readCookie(req, "session");
}

const sessionCookie = (token: string, maxAge: number) => `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`;

function canTrust(req: FastifyRequest, config: TwoFactorConfig): boolean {
  return inTrustedNetwork(req.ip, config.trustedNetworks, config.trustedExclude);
}

async function isTrustedDevice(db: Db, req: FastifyRequest, userId: number, config: TwoFactorConfig): Promise<boolean> {
  const token = readCookie(req, TRUSTED_COOKIE);
  if (!token || !canTrust(req, config)) return false;
  const { rowCount } = await db.query(
    "SELECT 1 FROM trusted_devices WHERE token_hash = $1 AND user_id = $2 AND expires_at > now()",
    [sha256(token), userId],
  );
  return (rowCount ?? 0) > 0;
}

/** Sets the trusted-computer cookie when asked for and allowed here. Returns whether it did. */
async function trustDevice(db: Db, req: FastifyRequest, reply: FastifyReply, userId: number, config: TwoFactorConfig): Promise<boolean> {
  if (!canTrust(req, config)) return false;
  await db.query("DELETE FROM trusted_devices WHERE expires_at < now()");
  const { token, hash } = newToken();
  await db.query(
    "INSERT INTO trusted_devices (token_hash, user_id, ip, expires_at) VALUES ($1, $2, $3, now() + make_interval(days => $4))",
    [hash, userId, req.ip, TRUSTED_DAYS],
  );
  reply.header(
    "set-cookie",
    `${TRUSTED_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/api/auth; Max-Age=${TRUSTED_DAYS * 86400}`,
  );
  return true;
}

async function totpState(db: Db, userId: number) {
  const { rows } = await db.query<{ totp_secret: string | null; totp_pending_secret: string | null; totp_last_step: string | null }>(
    "SELECT totp_secret, totp_pending_secret, totp_last_step FROM users WHERE id = $1",
    [userId],
  );
  return rows[0];
}

/**
 * What the login route answers once the password is right: a full session on a trusted clinic computer,
 * otherwise a pending one and whether the person sets up the app ("setup") or types a code ("verify").
 */
export async function afterPassword(db: Db, req: FastifyRequest, reply: FastifyReply, user: User, config: TwoFactorConfig) {
  const state = await totpState(db, user.id);
  const enrolled = !!state?.totp_secret;
  if (enrolled && (await isTrustedDevice(db, req, user.id, config))) {
    const token = await openSession(db, user.id);
    await audit(db, user.id, "auth.login", "user", user.id, { secondFactor: "trusted_device", ip: req.ip });
    reply.header("set-cookie", sessionCookie(token, SESSION_MAX_AGE_SECONDS));
    return { token, user };
  }
  const token = await openSession(db, user.id, { pending: true });
  await audit(db, user.id, "auth.password_ok", "user", user.id, { ip: req.ip });
  reply.header("set-cookie", sessionCookie(token, PENDING_MAX_AGE_SECONDS));
  return { token, user, twoFactor: enrolled ? "verify" : "setup", canTrustDevice: canTrust(req, config) };
}

export function registerTwoFactor(
  app: FastifyInstance,
  db: Db,
  deps: { limiter: LoginLimiter; config: TwoFactorConfig; admin: preHandlerAsyncHookHandler },
) {
  const { limiter, config } = deps;

  async function pending(req: FastifyRequest, reply: FastifyReply): Promise<{ user: User; token: string } | null> {
    const token = sessionToken(req);
    const user = token ? await pendingUserForToken(db, token) : null;
    if (!token || !user) {
      reply.code(401).send({ error: "Sesja logowania wygasła. Zaloguj się ponownie." });
      return null;
    }
    if (!config.key) {
      reply.code(503).send({ error: "Na serwerze brakuje klucza HORARIUM_TOTP_KEY. Daj znać administratorowi." });
      return null;
    }
    return { user, token };
  }

  async function finish(req: FastifyRequest, reply: FastifyReply, user: User, token: string, wantsTrust: boolean | undefined) {
    await completeSession(db, token);
    const trusted = wantsTrust ? await trustDevice(db, req, reply, user.id, config) : false;
    reply.header("set-cookie", sessionCookie(token, SESSION_MAX_AGE_SECONDS));
    return trusted;
  }

  const codeBody = {
    body: {
      type: "object",
      required: ["code"],
      properties: { code: { type: "string", minLength: 1, maxLength: 32 }, trustDevice: { type: "boolean" } },
    },
  } as const;

  app.post(
    "/api/auth/2fa/setup",
    { config: { access: "credentials", audited: "stores a secret not in use yet; turning it on is logged" } },
    async (req, reply) => {
      const p = await pending(req, reply);
      if (!p) return;
      const state = await totpState(db, p.user.id);
      if (state?.totp_secret) return reply.code(409).send({ error: "Aplikacja jest już skonfigurowana. Wpisz kod z niej." });
      const secret = newTotpSecret();
      await db.query("UPDATE users SET totp_pending_secret = $2 WHERE id = $1", [p.user.id, encryptSecret(config.key!, secret)]);
      const uri = otpauthUri(secret, p.user.login);
      return { secret, uri, qrSvg: await QRCode.toString(uri, { type: "svg", margin: 1, errorCorrectionLevel: "M" }) };
    },
  );

  app.post<{ Body: { code: string; trustDevice?: boolean } }>(
    "/api/auth/2fa/enable",
    { config: { access: "credentials", audited: true }, schema: codeBody },
    async (req, reply) => {
      const p = await pending(req, reply);
      if (!p) return;
      const state = await totpState(db, p.user.id);
      if (state?.totp_secret) return reply.code(409).send({ error: "Aplikacja jest już skonfigurowana. Wpisz kod z niej." });
      if (!state?.totp_pending_secret) return reply.code(409).send({ error: "Zacznij od zeskanowania kodu QR." });
      const key = `2fa|${p.user.login}`;
      const wait = limiter.retryAfter(req.ip, key);
      if (wait) return reply.code(429).header("retry-after", String(wait)).send({ error: `Za dużo prób. Spróbuj za ${Math.ceil(wait / 60)} min.` });
      const secret = decryptSecret(config.key!, state.totp_pending_secret);
      const step = matchTotp(secret, req.body.code);
      if (step === null) {
        limiter.fail(req.ip, key);
        await audit(db, p.user.id, "auth.2fa_failed", "user", p.user.id, { ip: req.ip, during: "setup" });
        return reply.code(400).send({ error: "Kod się nie zgadza. Sprawdź, czy telefon ma dobrą godzinę, i wpisz nowy kod." });
      }
      limiter.succeed(req.ip, key);
      // Only admins get backup codes. Reception and doctors who lose their phone ask an admin to reset
      // the second factor on "Konta" (Bartosz, 30.11), so they never see or have to keep a list of codes.
      const backupCodes = p.user.role === "admin" ? newBackupCodes() : [];
      await db.query(
        `UPDATE users SET totp_secret = totp_pending_secret, totp_pending_secret = NULL, totp_enabled_at = now(), totp_last_step = $2
          WHERE id = $1`,
        [p.user.id, step],
      );
      await db.query("DELETE FROM backup_codes WHERE user_id = $1", [p.user.id]);
      for (const code of backupCodes) {
        await db.query("INSERT INTO backup_codes (user_id, code_hash) VALUES ($1, $2)", [p.user.id, sha256(normalizeBackupCode(code))]);
      }
      const trusted = await finish(req, reply, p.user, p.token, req.body.trustDevice);
      await audit(db, p.user.id, "auth.2fa_enabled", "user", p.user.id, { ip: req.ip, trustedDevice: trusted });
      return { token: p.token, user: p.user, backupCodes, trustedDevice: trusted };
    },
  );

  app.post<{ Body: { code: string; trustDevice?: boolean } }>(
    "/api/auth/2fa/verify",
    { config: { access: "credentials", audited: true }, schema: codeBody },
    async (req, reply) => {
      const p = await pending(req, reply);
      if (!p) return;
      const state = await totpState(db, p.user.id);
      if (!state?.totp_secret) return reply.code(409).send({ error: "Najpierw skonfiguruj aplikację z kodami." });
      const key = `2fa|${p.user.login}`;
      const wait = limiter.retryAfter(req.ip, key);
      if (wait) return reply.code(429).header("retry-after", String(wait)).send({ error: `Za dużo prób. Spróbuj za ${Math.ceil(wait / 60)} min.` });

      let method: "totp" | "backup_code" | null = null;
      const step = matchTotp(decryptSecret(config.key!, state.totp_secret), req.body.code, {
        lastStep: state.totp_last_step === null ? null : Number(state.totp_last_step),
      });
      if (step !== null) {
        // Only one login per code: the step must still be newer than the stored one when we write it.
        const { rowCount } = await db.query(
          "UPDATE users SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)",
          [p.user.id, step],
        );
        if (rowCount) method = "totp";
      } else {
        const normalized = normalizeBackupCode(req.body.code);
        if (normalized.length === 8) {
          const { rowCount } = await db.query(
            "UPDATE backup_codes SET used_at = now() WHERE id = (SELECT id FROM backup_codes WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL LIMIT 1)",
            [p.user.id, sha256(normalized)],
          );
          if (rowCount) method = "backup_code";
        }
      }
      if (!method) {
        limiter.fail(req.ip, key);
        await audit(db, p.user.id, "auth.2fa_failed", "user", p.user.id, { ip: req.ip });
        return reply.code(400).send({ error: "Kod się nie zgadza albo był już użyty. Wpisz nowy kod z aplikacji." });
      }
      limiter.succeed(req.ip, key);
      const trusted = await finish(req, reply, p.user, p.token, req.body.trustDevice);
      const { rows } = await db.query<{ left: number }>(
        "SELECT count(*)::int AS left FROM backup_codes WHERE user_id = $1 AND used_at IS NULL",
        [p.user.id],
      );
      await audit(db, p.user.id, "auth.login", "user", p.user.id, { secondFactor: method, ip: req.ip, trustedDevice: trusted });
      return { token: p.token, user: p.user, trustedDevice: trusted, backupCodesLeft: rows[0].left };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/users/:id/2fa/reset",
    { config: { access: "staff", audited: true }, preHandler: deps.admin },
    async (req, reply) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return reply.code(404).send({ error: "Nie ma takiego konta." });
      if (id === req.user!.id) {
        return reply.code(403).send({ error: "Własne 2FA resetuje drugi administrator albo polecenie na serwerze." });
      }
      const changed = await resetTwoFactor(db, id);
      if (!changed) return reply.code(404).send({ error: "Nie ma takiego konta." });
      await audit(db, req.user!.id, "user.2fa_reset", "user", id);
      return { ok: true };
    },
  );
}

/**
 * Clears a login's second factor: secret, backup codes, trusted computers and sessions. The person sets
 * up the app again at the next login. Returns false when there is no such login.
 */
export async function resetTwoFactor(db: Db, userId: number): Promise<boolean> {
  const { rowCount } = await db.query(
    "UPDATE users SET totp_secret = NULL, totp_pending_secret = NULL, totp_enabled_at = NULL, totp_last_step = NULL WHERE id = $1",
    [userId],
  );
  if (!rowCount) return false;
  await db.query("DELETE FROM backup_codes WHERE user_id = $1", [userId]);
  await db.query("DELETE FROM trusted_devices WHERE user_id = $1", [userId]);
  await db.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
  return true;
}

export function twoFactorFromEnv(env: NodeJS.ProcessEnv): TwoFactorConfig {
  const list = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return {
    key: parseKey(env.HORARIUM_TOTP_KEY),
    trustedNetworks: list(env.TRUSTED_NETWORKS),
    trustedExclude: list(env.TRUSTED_EXCLUDE),
    openSignup: ["on", "1", "true", "yes"].includes((env.OPEN_SIGNUP ?? "").trim().toLowerCase()),
  };
}
