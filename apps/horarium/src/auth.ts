import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Db } from "./db.js";

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
const SESSION_HOURS = 12;
/** A password-only session lives this long: time to type the code from the phone, nothing more. */
const PENDING_SESSION_MINUTES = 10;
export const MIN_PASSWORD_LENGTH = 10;

export const ROLES = ["admin", "reception", "doctor", "hygienist"] as const;
export type Role = (typeof ROLES)[number];
export interface User {
  id: number;
  login: string;
  name: string;
  role: Role;
  staffId: number | null;
  /** Features switched on for this login only, e.g. "hidden_reports". */
  features: string[];
  /** Made with a password someone else chose: the person sets their own before doing anything else. */
  mustChangePassword: boolean;
}

/** Reports the clinic does not use yet (tips, client origins, commissions, stock): one login sees them. */
export const HIDDEN_REPORTS = "hidden_reports";

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltHex, keyHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !keyHex) return false;
  const expected = Buffer.from(keyHex, "hex");
  const actual = await scryptAsync(password, Buffer.from(saltHex, "hex"), expected.length);
  return timingSafeEqual(expected, actual);
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// Checked against when the login does not exist, so a wrong login takes as long as a wrong password
// and response times do not reveal which logins exist.
let dummyHash: Promise<string> | undefined;

function toUser(row: Record<string, unknown>): User {
  return {
    id: row.id as number,
    login: row.login as string,
    name: row.name as string,
    role: row.role as Role,
    staffId: (row.staff_id as number | null) ?? null,
    features: (row.features as string[] | undefined) ?? [],
    mustChangePassword: (row.must_change_password as boolean | undefined) ?? false,
  };
}

export async function createUser(
  db: Db,
  input: {
    login: string;
    name: string;
    role: Role;
    password: string;
    staffId?: number | null;
    features?: string[];
    /** The password is a temporary one: the person must set their own at the first login. */
    mustChangePassword?: boolean;
  },
): Promise<number> {
  if (input.password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO users (login, name, role, password_hash, staff_id, features, must_change_password)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [
      input.login.toLowerCase(),
      input.name,
      input.role,
      await hashPassword(input.password),
      input.staffId ?? null,
      input.features ?? [],
      input.mustChangePassword ?? false,
    ],
  );
  return rows[0].id;
}

/** The active user with this login and password, or null. Opens no session. */
export async function checkCredentials(db: Db, loginName: string, password: string): Promise<User | null> {
  const { rows } = await db.query(
    "SELECT id, login, name, role, staff_id, features, must_change_password, password_hash FROM users WHERE login = $1 AND active",
    [loginName.toLowerCase()],
  );
  const row = rows[0];
  if (!row) {
    dummyHash ??= hashPassword(randomBytes(16).toString("hex"));
    await verifyPassword(password, await dummyHash);
    return null;
  }
  return (await verifyPassword(password, row.password_hash)) ? toUser(row) : null;
}

/** Whether the password is right for an account that was asked for and is not approved yet. */
export async function awaitingApproval(db: Db, loginName: string, password: string): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT password_hash FROM users WHERE login = $1 AND NOT active AND requested_at IS NOT NULL AND approved_at IS NULL",
    [loginName.toLowerCase()],
  );
  return !!rows[0] && (await verifyPassword(password, rows[0].password_hash));
}

/** Returns a session token, or null for an unknown login or wrong password. */
export async function login(
  db: Db,
  loginName: string,
  password: string,
): Promise<{ token: string; user: User } | null> {
  const user = await checkCredentials(db, loginName, password);
  if (!user) return null;
  return { token: await openSession(db, user.id), user };
}

/**
 * Opens a session. A pending one (password checked, second factor not yet) lasts 10 minutes and is
 * refused by every route except the second-factor ones.
 */
export async function openSession(db: Db, userId: number, opts: { pending?: boolean } = {}): Promise<string> {
  await db.query("DELETE FROM sessions WHERE expires_at < now()");
  const token = randomBytes(32).toString("base64url");
  await db.query(
    opts.pending
      ? "INSERT INTO sessions (token_hash, user_id, expires_at, pending) VALUES ($1, $2, now() + make_interval(mins => $3), true)"
      : "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))",
    [sha256(token), userId, opts.pending ? PENDING_SESSION_MINUTES : SESSION_HOURS],
  );
  if (!opts.pending) await db.query("UPDATE users SET last_login_at = now() WHERE id = $1", [userId]);
  return token;
}

/** The user of a pending session, or null. */
export async function pendingUserForToken(db: Db, token: string): Promise<User | null> {
  const { rows } = await db.query(
    `SELECT u.id, u.login, u.name, u.role, u.staff_id, u.features, u.must_change_password
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.pending AND s.expires_at > now() AND u.active`,
    [sha256(token)],
  );
  return rows[0] ? toUser(rows[0]) : null;
}

/** Turns a pending session into a full 12-hour one, once the second factor is through. */
export async function completeSession(db: Db, token: string): Promise<void> {
  await db.query(
    "UPDATE sessions SET pending = false, expires_at = now() + make_interval(hours => $2) WHERE token_hash = $1 AND pending",
    [sha256(token), SESSION_HOURS],
  );
  await db.query("UPDATE users SET last_login_at = now() WHERE id = (SELECT user_id FROM sessions WHERE token_hash = $1)", [sha256(token)]);
}

export const SESSION_MAX_AGE_SECONDS = SESSION_HOURS * 3600;
export const PENDING_MAX_AGE_SECONDS = PENDING_SESSION_MINUTES * 60;

/** Opaque random token and the hash stored for it (sessions, paired tablets). */
export function newToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: sha256(token) };
}

export { sha256 as hashToken };

export async function userForToken(db: Db, token: string): Promise<User | null> {
  const { rows } = await db.query(
    `SELECT u.id, u.login, u.name, u.role, u.staff_id, u.features, u.must_change_password
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND NOT s.pending AND s.expires_at > now() AND u.active`,
    [sha256(token)],
  );
  return rows[0] ? toUser(rows[0]) : null;
}

/**
 * Sets a new password chosen by the person themselves (clears "must change"), and ends their other
 * sessions so an old password typed elsewhere stops working there too. The session `keepToken` stays.
 */
export async function changePassword(db: Db, userId: number, newPassword: string, keepToken: string): Promise<void> {
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  await db.query("UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1", [
    userId,
    await hashPassword(newPassword),
  ]);
  await db.query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2", [userId, sha256(keepToken)]);
}

/** Whether this is the login's current password (the user is already known, e.g. from a session). */
export async function passwordMatches(db: Db, userId: number, password: string): Promise<boolean> {
  const { rows } = await db.query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = $1", [userId]);
  return !!rows[0] && (await verifyPassword(password, rows[0].password_hash));
}

export async function logout(db: Db, token: string): Promise<void> {
  await db.query("DELETE FROM sessions WHERE token_hash = $1", [sha256(token)]);
}
