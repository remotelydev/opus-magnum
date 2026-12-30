import { join, sep } from "node:path";
import { OneLinePerRequest } from "./request-log.js";
import { policedFastify, tagGuard } from "./route-policy.js";
import fastifyStatic from "@fastify/static";
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import {
  awaitingApproval,
  changePassword,
  checkCredentials,
  HIDDEN_REPORTS,
  logout,
  MIN_PASSWORD_LENGTH,
  openSession,
  passwordMatches,
  ROLES,
  SESSION_MAX_AGE_SECONDS,
  userForToken,
  type Role,
  type User,
} from "./auth.js";
import { audit, visitOverlaps, type Db } from "./db.js";
import { visitHistory } from "./visit-history.js";
import { registerHiddenReports } from "./hidden-reports.js";
import { registerIntake } from "./intake.js";
import { markBooked, registerBot } from "./bot.js";
import { LiveCalls, registerLiveCalls } from "./live-calls.js";
import { createLoginLimiter, type LoginLimiter } from "./login-limit.js";
import { normalizePhone } from "./phone.js";
import { createPatientTexts, repeatedText } from "./patient-texts.js";
import { loadSmsTexts, registerReminders, SMS_HOLD_MINUTES, waitingTexts, type SmsGatewayStatus } from "./reminders.js";
import { movedVisitText, type SendSms } from "./sms.js";
import { SMS_TEXT_MAX } from "./sms-texts.js";
import { registerServices } from "./services.js";
import { CLINIC_TZ, registerSettings } from "./settings.js";
import { registerStatistics } from "./statistics.js";
import { afterPassword, registerTwoFactor, type TwoFactorConfig } from "./two-factor.js";
import { registerAccounts } from "./accounts.js";
import { loadDentalEntries, registerDentalChart } from "./dental.js";
import { loadPhoneConsultations, registerPhoneConsultations } from "./phone-consultations.js";
import { registerTreatmentPlans } from "./treatment-plans.js";
import { registerFeedback } from "./feedback.js";
import { Push, registerPush, type PushOptions } from "./push.js";
import { activeMerges, countDuplicatePairs, registerPatientMerge } from "./patient-merge.js";

declare module "fastify" {
  interface FastifyRequest {
    user: User | null;
  }
}

/** The front desk: patient cards, registrations from the iPads, SMS reminders, reception settings. Hygienists
 * have the same rights here as reception, as the clinic asked. */
const WRITE_ROLES: Role[] = ["admin", "reception", "hygienist"];
/**
 * Who books, edits, deletes (to the bin) and restores visits, and adds a new patient while booking:
 * everyone, as the clinic asked (reception, hygienists, doctors, admins).
 */
const BOOKING_ROLES: Role[] = [...ROLES];
const ADMIN: Role[] = ["admin"];
const ALL: Role[] = [...ROLES];

const APPOINTMENT_STATUSES = ["booked", "confirmed", "arrived", "cancelled", "no_show", "done"] as const;
const PG_EXCLUSION_VIOLATION = "23P01";

/** "29.12.2026 14:00" in the clinic's time, for messages to reception. */
const STAMP_FMT = new Intl.DateTimeFormat("pl-PL", {
  timeZone: "Europe/Warsaw", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const clinicStamp = (at: Date) => STAMP_FMT.format(at).replace(",", "");
const PG_UNIQUE_VIOLATION = "23505";
const PG_FK_VIOLATION = "23503";
const MAX_RANGE_DAYS = 42;
/** "Kosz" shows visits deleted in the last this many days (they stay in the database for good). */
const TRASH_DAYS = 90;
/** Statuses that hold a slot in the calendar (the no-overlap rule's exceptions are the others). */
const LIVE_STATUSES = new Set(["tentative", "booked", "confirmed", "arrived", "done"]);
/** `site=all` in the calendar's reads: both clinics at once ("Wszystkie" in the site switcher). */
const ALL_SITES = "all";
/** The discreet mark's reasons; the reception UI words them (web/src/lib/attention.ts). */
export const ATTENTION_CODES = ["late", "no_show", "anxious", "difficult", "demanding", "hearing", "language", "payments", "companion"];

/** Largest file reception can add to a patient card. */
export const MAX_ATTACHMENT_MB = 20;
const MAX_ATTACHMENT_BYTES = MAX_ATTACHMENT_MB * 1024 * 1024;
/** Image types the browser shows as a photo on the card (and opens inline). */
const PHOTO_TYPES = /^image\/(png|jpeg|gif|webp)$/;
/** Largest thumbnail the card may store beside a photo (web/src/lib/thumbnails.ts says the same). */
export const MAX_THUMBNAIL_BYTES = 128 * 1024;

/** Name, type and kind of an uploaded file, from what the browser said about it. */
export function attachmentUpload(q: { name: string; type?: string; description?: string }) {
  // Keep the base name only, without control characters; the name is shown and offered on download.
  const name = q.name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 255) || "plik";
  const type = (q.type ?? "").trim().toLowerCase();
  const contentType = /^[a-z0-9][\w.+-]*\/[\w.+-]+$/.test(type) ? type : "application/octet-stream";
  return {
    name,
    contentType,
    kind: PHOTO_TYPES.test(contentType) ? ("photo" as const) : ("file" as const),
    description: q.description?.trim() || null,
  };
}

const isoDateTime = { type: "string", format: "date-time" } as const;

function bearer(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) return header.slice(7);
  const cookie = req.headers.cookie?.match(/(?:^|;\s*)session=([^;]+)/);
  return cookie ? decodeURIComponent(cookie[1]) : null;
}

/** Answered by every staff route while the login still has a password someone else chose. */
export const PASSWORD_CHANGE_REQUIRED = "password_change_required";

function guard(roles: Role[], opts: { beforePasswordChange?: boolean } = {}) {
  return tagGuard("staff", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.user) return reply.code(401).send({ error: "Zaloguj się." });
    if (req.user.mustChangePassword && !opts.beforePasswordChange) {
      return reply.code(403).send({ error: "Najpierw ustaw własne hasło.", code: PASSWORD_CHANGE_REQUIRED });
    }
    if (!roles.includes(req.user.role)) return reply.code(403).send({ error: "Brak uprawnień." });
  });
}

/** A login with this feature switched on (e.g. hidden reports); any role. */
function featureGuard(feature: string) {
  return tagGuard("staff", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.user) return reply.code(401).send({ error: "Zaloguj się." });
    if (req.user.mustChangePassword) {
      return reply.code(403).send({ error: "Najpierw ustaw własne hasło.", code: PASSWORD_CHANGE_REQUIRED });
    }
    if (!req.user.features.includes(feature)) return reply.code(403).send({ error: "Brak uprawnień." });
  });
}

function pgCode(error: unknown): string | undefined {
  return (error as { code?: string })?.code;
}

function patientRow(r: Record<string, unknown>) {
  return {
    id: r.id,
    firstName: r.first_name,
    lastName: r.last_name,
    phone: r.phone,
    email: r.email,
    birthDate: r.birth_date,
    medicalFlags: r.medical_flags,
    notes: r.notes,
    smsConsent: r.sms_consent,
    noReminders: r.no_reminders ?? false,
    description: r.description ?? null,
    gender: r.gender ?? null,
    pesel: r.pesel ?? null,
    cardNumber: r.card_number ?? null,
    taxId: r.tax_id ?? null,
    street: r.street ?? null,
    houseNumber: r.house_number ?? null,
    unitNumber: r.unit_number ?? null,
    postalCode: r.postal_code ?? null,
    city: r.city ?? null,
    province: r.province ?? null,
    country: r.country ?? null,
    nameDay: r.name_day ?? null,
    groups: r.patient_groups ?? [],
    origin: r.origin ?? null,
    referredBy: r.referred_by_name ? { id: r.referred_by_patient_id, name: r.referred_by_name } : null,
    emailConsent: r.email_consent ?? false,
    marketingConsent: r.marketing_consent ?? false,
    importedFrom: r.import_data ? "versum" : null,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : null,
    medical: {
      generalDiseases: r.general_diseases ?? null,
      medications: r.medications ?? null,
      anticoagulants: r.anticoagulants ?? null,
      allergies: r.allergies ?? null,
      other: r.medical_other ?? null,
      lastCbctOn: r.last_cbct_on ?? null,
      lastOpgOn: r.last_opg_on ?? null,
    },
    attention: r.attention ?? [],
    attentionNote: r.attention_note ?? null,
    archivedAt: r.archived_at instanceof Date ? r.archived_at.toISOString() : null,
    // "Scalona z kartą …": this card was merged into that one, which opens instead.
    mergedIntoId: r.merged_into_id ?? null,
    // Numbers of cards merged into this one ("Poprzedni tel."), still found by the search.
    previousPhones: r.previous_phones ?? [],
  };
}

export const PATIENT_SUMMARY_COLUMNS = "id, first_name, last_name, phone, birth_date";

function patientSummary(r: Record<string, unknown>) {
  return {
    id: r.id,
    firstName: r.first_name,
    lastName: r.last_name,
    phone: r.phone,
    birthDate: r.birth_date,
  };
}

const NO_FIRST_NAME = `btrim(first_name, ' .,-_?*/') = ''`;
const NO_LAST_NAME = `btrim(last_name, ' .,-_?*/') IN ('', '(brak nazwiska)')`;
const NO_PHONE = `coalesce(phone, '') !~ '[0-9]'`;
const HAS_VISIT = `EXISTS (
      SELECT 1 FROM appointments a
       WHERE a.patient_id = patients.id AND a.kind IS DISTINCT FROM 'note' AND a.status <> 'deleted'
    )`;

/**
 * The "podejrzany" marks of a patient (column suspect, text[]): no first name, no surname, no phone number or not a
 * single visit. A name of only dots, dashes or question marks counts as missing (that is how a blank one is filled
 * in on the go), and so does the import's "(brak nazwiska)" for a Versum card with no name at all. A visit is any visit row of theirs, past or booked, cancelled or not, except deleted ones and
 * calendar notes. Reads the patients table as "patients".
 */
export const SUSPECT_SQL = `array_remove(ARRAY[
    CASE WHEN ${NO_FIRST_NAME} THEN 'firstName' END,
    CASE WHEN ${NO_LAST_NAME} THEN 'lastName' END,
    CASE WHEN ${NO_PHONE} THEN 'phone' END,
    CASE WHEN NOT ${HAS_VISIT} THEN 'visits' END
  ], NULL::text)`;

/** A patient with none of those marks, as a plain condition: Postgres can stop at the first page of them. */
const CLEAN_SQL = `NOT (${NO_FIRST_NAME} OR ${NO_LAST_NAME} OR ${NO_PHONE}) AND ${HAS_VISIT}`;

/**
 * WHERE clause for the patient list. Text that is only digits and phone punctuation (3+ digits)
 * matches anywhere in the phone number, the start of a PESEL or a whole card number; otherwise every word must start the first name, the
 * surname, or a part of a double-barrelled surname ("Kowal" finds "Nowak-Kowalska").
 */
export function patientFilter(q: string): { where: string; params: string[] } {
  const text = q.trim();
  if (!text) return { where: "", params: [] };
  const digits = text.replace(/[\s\-+().]/g, "");
  if (/^\d{3,}$/.test(digits)) {
    // Also a PESEL (from its start) or a Versum card number (exactly), both kept on imported cards.
    return {
      where: `WHERE regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') LIKE $1 OR pesel LIKE $2 OR card_number = $3
                 OR (previous_phones <> '{}' AND regexp_replace(array_to_string(previous_phones, ' '), '[^0-9 ]', '', 'g') LIKE $1)`,
      params: [`%${digits}%`, `${digits}%`, digits],
    };
  }
  const params: string[] = [];
  const clauses = text
    .toLowerCase()
    .split(/\s+/)
    .slice(0, 5)
    .map((word) => {
      params.push(`${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      const n = `$${params.length}`;
      // The test for any "-" changes nothing in the result; it lets the small index on double surnames serve.
      return `(lower(last_name) LIKE ${n} OR lower(first_name) LIKE ${n} OR (last_name LIKE '%-%' AND lower(last_name) LIKE '%-' || ${n}))`;
    });
  return { where: `WHERE ${clauses.join(" AND ")}`, params };
}

function noFields(): never {
  throw Object.assign(new Error("Brak pól do zmiany."), { statusCode: 400 });
}

function appointmentRow(r: Record<string, unknown>) {
  return {
    id: r.id,
    siteId: r.site_id,
    staffId: r.staff_id,
    patientId: r.patient_id,
    patientName: r.patient_name ?? null,
    // For the hover card: reception sees at once whom to call.
    patientPhone: r.patient_phone ?? null,
    serviceId: r.service_id,
    serviceName: r.service_name ?? null,
    title: r.title,
    startsAt: (r.starts_at as Date).toISOString(),
    endsAt: (r.ends_at as Date).toISOString(),
    status: r.status,
    source: r.source,
    notes: r.notes,
    treatmentNotes: r.treatment_notes ?? null,
    tags: (r.tags as string[] | undefined) ?? [],
    smsReminder: r.sms_reminder ?? null,
    // The patient's note ("nie umawiać do…") and "brak przypomnienia", so the calendar can show them.
    patientNote: r.patient_note ?? null,
    patientNoReminders: r.patient_no_reminders ?? false,
    // The discreet staff-only mark, so the calendar block can carry its small symbol.
    patientAttention: (r.patient_attention as string[] | null | undefined) ?? [],
    patientAttentionNote: r.patient_attention_note ?? null,
    // "Pacjent pierwszorazowy": no visit of theirs before this one actually took place (see APPOINTMENT_SELECT).
    firstVisit: r.first_visit ?? false,
    // A double booking: booked on purpose next to another visit of the same person (or imported so from Versum).
    overlapAllowed: r.overlap_allowed ?? false,
    // "Notatka w grafiku": a note in a doctor's column, with no patient (so no SMS) and no slot held.
    kind: r.kind ?? "visit",
    // A note about a patient (e.g. a remote check-up): shown on their card, yet never a visit (patientId stays null).
    notePatientId: r.note_patient_id ?? null,
    notePatientName: r.note_patient_name ?? null,
    // "Bez SMS" on this visit: no SMS reminder goes out for it (e.g. confirmed by phone).
    noSms: r.no_sms ?? false,
    // A visit the reception bot put in ("do potwierdzenia"): who called, as they said it.
    botRequest: r.bot_request ?? null,
  };
}

const APPOINTMENT_SELECT = `
  SELECT a.*, s.name AS service_name,
         CASE WHEN p.id IS NULL THEN NULL ELSE p.first_name || ' ' || p.last_name END AS patient_name,
         p.phone AS patient_phone, p.description AS patient_note, p.no_reminders AS patient_no_reminders,
         p.attention AS patient_attention, p.attention_note AS patient_attention_note,
         (SELECT r.status FROM sms_reminders r WHERE r.appointment_id = a.id AND r.starts_at = a.starts_at) AS sms_reminder,
         -- First-time patient: no earlier visit that took place (closed, or "Obecny"), the Versum history included,
         -- since imported visits are ordinary rows here. Same "done" rule as "nowi" in the statistics.
         (a.patient_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM appointments e
             WHERE e.patient_id = a.patient_id AND e.id <> a.id AND e.starts_at < a.starts_at
               AND e.status IN ('done', 'arrived'))) AS first_visit,
         (SELECT json_build_object('id', b.id, 'name', b.name, 'phone', b.phone, 'urgent', b.urgent, 'returning', b.returning_patient,
                                   'preferred', b.preferred, 'createdAt', b.created_at)
            FROM bot_requests b WHERE b.appointment_id = a.id ORDER BY b.id DESC LIMIT 1) AS bot_request,
         np.first_name || ' ' || np.last_name AS note_patient_name
    FROM appointments a
    LEFT JOIN services s ON s.id = a.service_id
    LEFT JOIN patients p ON p.id = a.patient_id
    LEFT JOIN patients np ON np.id = a.note_patient_id`;

export interface AppOptions {
  logger?: boolean;
  logStream?: NodeJS.WritableStream;
  /** Built reception UI to serve, if any. */
  webRoot?: string;
  /** Origins allowed to read the public price list from a browser (the clinic website). */
  publicOrigins?: string[];
  /** Failed-login limiter; tests pass their own. */
  loginLimiter?: LoginLimiter;
  /** Texts patients (the clinic's TG200 gateway); without it "Powiadom pacjenta" says SMS is off. */
  sendSms?: SendSms;
  /** SMS_BACKGROUND=on: requests that text a patient wait for the gateway about a second. Otherwise until it confirms, however long. */
  smsBackground?: boolean;
  /** How long a request and a shutdown wait for the gateway (SMS_BACKGROUND=on); only tests shorten them. */
  smsWait?: { answer: number; close: number };
  /** Changes this close together reach the open screens as one (MERGE_MS); only tests shorten it. */
  visitMergeMs?: number;
  /** Whether the SMS gateway can send and is listening for answers, for the reminders page. */
  smsGateway?: () => SmsGatewayStatus;
  /** Shared key the reception bot sends to /api/bot/* (BOT_API_KEY); without it the bot is refused. */
  botKey?: string | null;
  /**
   * Second factor after the password (authenticator app, backup codes, trusted clinic computers).
   * Always on in the clinic; `false` only in tests that are not about logging in.
   */
  twoFactor?: TwoFactorConfig | false;
  /**
   * Address of the HTTPS proxy in front (Caddy on the clinic server). Only requests coming from it may
   * name the real client in X-Forwarded-For; everyone else is judged by their own address.
   */
  trustProxy?: string;
  /** Calls ringing at reception ("Kto dzwoni"); tests pass their own. */
  liveCalls?: LiveCalls;
  /** Open calendars and reception's lists learn at once of a change; false (LIVE_CALENDAR=off): only every 20-30 s. */
  liveCalendar?: boolean;
  /** The Mac preview: a button plays a made-up call (PHONE_DEMO=on). */
  callDemo?: boolean;
  /** Notifications on staff phones (Web Push); tests pass their own sender. */
  push?: PushOptions;
}

// Request logs keep the path only: search queries (?q=surname or phone) must not land in log files.
const LOG_SERIALIZERS = {
  req: (req: { method: string; url: string; ip?: string }) => ({
    method: req.method,
    url: req.url.split("?")[0],
    remoteAddress: req.ip,
  }),
};

export function buildApp(db: Db, opts: AppOptions = {}): FastifyInstance {
  const app = policedFastify({
    logger: opts.logger ? { serializers: LOG_SERIALIZERS, stream: opts.logStream } : false,
    logController: new OneLinePerRequest(),
    ...(opts.trustProxy ? { trustProxy: opts.trustProxy } : {}),
  });
  const limiter = opts.loginLimiter ?? createLoginLimiter();
  // Sign-ups count apart from logins: a clinic shares one internet address, and a morning of
  // colleagues asking for accounts must not lock everyone there out of logging in.
  const signupLimiter = opts.loginLimiter ?? createLoginLimiter({ maxPerLogin: 10 });
  const twoFactor = opts.twoFactor === false ? null : (opts.twoFactor ?? { key: null, trustedNetworks: [], trustedExclude: [] });

  // The reception UI is a static build served by this same process: one service to run and watch.
  if (opts.webRoot) {
    // Vite puts a hash of the content in every name under assets/, so those never change and a browser may keep
    // them. index.html names the current ones and is asked for every time.
    const assets = join(opts.webRoot, "assets") + sep;
    app.register(fastifyStatic, {
      root: opts.webRoot,
      serve: false,
      preCompressed: true,
      cacheControl: false,
      setHeaders: (reply, path) => {
        reply.header("cache-control", path.startsWith(assets) ? "public, max-age=31536000, immutable" : "no-cache");
      },
    });
    // The app's own addresses (/, /pacjenci, /kalendarz: no dot, not the API, not assets/) get the page at once.
    // Asking for a file that isn't there and falling back makes Node warn about leaked listeners on every load.
    const pagePath = /^(?!api\/|assets(\/|$))[^.]*$/;
    app.get<{ Params: { "*": string } }>("/*", { config: { access: "public" } }, (req, reply) =>
      reply.sendFile(pagePath.test(req.params["*"]) ? "index.html" : req.params["*"]),
    );
    app.setNotFoundHandler((req, reply) => {
      const asset = req.url.startsWith("/assets/");
      if (req.method === "GET" && !asset && !req.url.startsWith("/api/")) return reply.sendFile("index.html");
      // A file from another build: never the page in its place, and never remembered as missing.
      if (asset) reply.header("cache-control", "no-store");
      return reply.code(404).send({ error: "Nie znaleziono." });
    });
  }

  app.decorateRequest("user", null);
  app.addHook("onRequest", async (req) => {
    const token = bearer(req);
    req.user = token ? await userForToken(db, token) : null;
  });

  app.setErrorHandler((error, _req, reply) => {
    const code = pgCode(error);
    if (code === PG_EXCLUSION_VIOLATION) {
      // `code` lets the calendar offer "Zapisz jako podwójną wizytę" instead of a dead end.
      return reply.code(409).send({ error: "Ten lekarz ma już wizytę w tym czasie.", code: "overlap" });
    }
    if (code === PG_UNIQUE_VIOLATION) return reply.code(409).send({ error: "Taki wpis już istnieje." });
    if (code === PG_FK_VIOLATION) return reply.code(400).send({ error: "Nieznany pacjent, lekarz, usługa lub placówka." });
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status === 413) return reply.code(413).send({ error: `Plik jest za duży (najwyżej ${MAX_ATTACHMENT_MB} MB).` });
    if (status >= 500) app.log.error(error);
    return reply.code(status).send({ error: status >= 500 ? "Błąd serwera." : (error as Error).message });
  });

  app.get("/health", { config: { access: "public" } }, async () => ({ ok: true, service: "horarium" }));

  // --- auth -------------------------------------------------------------------------------
  app.post<{ Body: { login: string; password: string } }>(
    "/api/auth/login",
    { config: { access: "credentials", audited: true },
      schema: {
        body: {
          type: "object",
          required: ["login", "password"],
          properties: { login: { type: "string", minLength: 1 }, password: { type: "string", minLength: 1 } },
        },
      },
    },
    async (req, reply) => {
      const wait = limiter.retryAfter(req.ip, req.body.login);
      if (wait) {
        reply.header("retry-after", String(wait));
        return reply
          .code(429)
          .send({ error: `Za dużo nieudanych prób. Spróbuj za ${Math.ceil(wait / 60)} min.` });
      }
      const user = await checkCredentials(db, req.body.login, req.body.password);
      if (!user) {
        if (await awaitingApproval(db, req.body.login, req.body.password)) {
          return reply.code(403).send({ error: "Konto czeka na zatwierdzenie przez administratora." });
        }
        limiter.fail(req.ip, req.body.login);
        await audit(db, null, "auth.failed", "login", req.body.login.toLowerCase().slice(0, 64), { ip: req.ip });
        return reply.code(401).send({ error: "Zły login lub hasło." });
      }
      limiter.succeed(req.ip, req.body.login);
      if (twoFactor) return afterPassword(db, req, reply, user, twoFactor);
      const token = await openSession(db, user.id);
      await audit(db, user.id, "auth.login", "user", user.id);
      reply.header("set-cookie", `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}`);
      return { token, user };
    },
  );

  app.post("/api/auth/logout", { config: { access: "public", audited: "ends a session, nothing to record" } }, async (req, reply) => {
    const token = bearer(req);
    if (token) await logout(db, token);
    reply.header("set-cookie", "session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
    return { ok: true };
  });

  app.get("/api/me", { config: { access: "staff" }, preHandler: guard(ALL, { beforePasswordChange: true }) }, async (req) => req.user);

  // The person's own new password. Required right after the first login for logins made on the server
  // (temporary password); works any time after that too.
  app.post<{ Body: { currentPassword: string; newPassword: string } }>(
    "/api/auth/password",
    {
      config: { access: "staff", audited: true },
      preHandler: guard(ALL, { beforePasswordChange: true }),
      schema: {
        body: {
          type: "object",
          required: ["currentPassword", "newPassword"],
          properties: {
            currentPassword: { type: "string", minLength: 1, maxLength: 200 },
            newPassword: { type: "string", minLength: 1, maxLength: 200 },
          },
        },
      },
    },
    async (req, reply) => {
      const user = req.user!;
      const key = `password|${user.login}`;
      const wait = limiter.retryAfter(req.ip, key);
      if (wait) {
        reply.header("retry-after", String(wait));
        return reply.code(429).send({ error: `Za dużo nieudanych prób. Spróbuj za ${Math.ceil(wait / 60)} min.` });
      }
      if (!(await passwordMatches(db, user.id, req.body.currentPassword))) {
        limiter.fail(req.ip, key);
        await audit(db, user.id, "user.password_change_failed", "user", user.id, { ip: req.ip });
        return reply.code(400).send({ error: "Obecne hasło się nie zgadza." });
      }
      limiter.succeed(req.ip, key);
      if (req.body.newPassword.length < MIN_PASSWORD_LENGTH) {
        return reply.code(400).send({ error: `Nowe hasło musi mieć co najmniej ${MIN_PASSWORD_LENGTH} znaków.` });
      }
      if (req.body.newPassword === req.body.currentPassword) {
        return reply.code(400).send({ error: "Nowe hasło musi być inne niż obecne." });
      }
      await changePassword(db, user.id, req.body.newPassword, bearer(req)!);
      await audit(db, user.id, "user.password_changed", "user", user.id, { ip: req.ip, required: user.mustChangePassword });
      return { user: { ...user, mustChangePassword: false } };
    },
  );

  // --- reference data ---------------------------------------------------------------------
  app.get("/api/sites", { config: { access: "staff" }, preHandler: guard(ALL) }, async () => (await db.query("SELECT * FROM sites ORDER BY name")).rows);

  registerSettings(app, db, { read: guard(ALL), write: guard(WRITE_ROLES), admin: guard(ADMIN) }, opts.publicOrigins ?? []);
  registerServices(app, db, { read: guard(ALL), admin: guard(ADMIN) }, opts.publicOrigins ?? []);
  registerIntake(app, db, { desk: guard(WRITE_ROLES) }, limiter);
  registerStatistics(app, db, { stats: guard(["admin", "doctor"]), admin: guard(ADMIN), checkout: guard(["admin", "reception", "doctor", "hygienist"]) });
  registerHiddenReports(app, db, { hidden: featureGuard(HIDDEN_REPORTS) });
  registerDentalChart(app, db, { chart: guard(["admin", "doctor", "hygienist"]) });
  registerPhoneConsultations(app, db, { write: guard(ALL) });
  registerReminders(app, db, { desk: guard(WRITE_ROLES), admin: guard(ADMIN), all: guard(ALL) }, opts.smsGateway ?? (() => ({ sending: Boolean(opts.sendSms), receiving: false })));
  if (twoFactor) registerTwoFactor(app, db, { limiter, config: twoFactor, admin: guard(ADMIN) });
  registerAccounts(app, db, { admin: guard(ADMIN), limiter: signupLimiter, twoFactor });
  // Texts someone asked for just now: with SMS_BACKGROUND=on the request does not wait for the gateway to the end.
  const patientTexts = opts.sendSms && (opts.smsBackground
    ? createPatientTexts(db, opts.sendSms, (err) => app.log.error({ err }, "sms in the background failed"), opts.smsWait)
    : waitingTexts(db, opts.sendSms));
  app.addHook("onClose", async () => patientTexts?.close());
  // Notifications on staff phones ("Powiadomienia" in the menu): a doctor hears of a visit the bot proposed.
  const push = new Push(db, { log: app.log, ...opts.push });
  app.addHook("onClose", async () => push.close());
  registerPush(app, db, push, { all: guard(ALL) });
  registerBot(app, db, { key: opts.botKey ?? null, desk: guard(WRITE_ROLES), sendSms: opts.sendSms, patientTexts, push });
  // Plans are written and ticked off by doctors and hygienists; everyone reads them and records contacts.
  registerTreatmentPlans(app, db, { read: guard(ALL), plan: guard(["admin", "doctor", "hygienist"]), contact: guard(ALL) }, patientTexts);
  // "Pomysły i uwagi": everyone writes and reads; an admin answers.
  registerFeedback(app, db, { all: guard(ALL), admin: guard(ADMIN) });
  registerPatientMerge(app, db, { desk: guard(WRITE_ROLES) });
  // "Kto dzwoni": reception (and admins) see who is calling in the corner of the screen.
  registerLiveCalls(app, db, opts.liveCalls ?? new LiveCalls(), {
    key: opts.botKey ?? null,
    desk: guard(["reception"]),
    staff: guard(ALL),
    seesRequests: (req) => WRITE_ROLES.includes(req.user!.role),
    demo: opts.callDemo,
    liveCalendar: opts.liveCalendar,
    mergeMs: opts.visitMergeMs,
  });

  // --- patients ---------------------------------------------------------------------------
  app.get<{ Querystring: { q?: string; limit?: number } }>(
    "/api/patients",
    { config: { access: "staff" },
      preHandler: guard(ALL),
      schema: {
        querystring: {
          type: "object",
          properties: { q: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 100 } },
        },
      },
    },
    async (req) => {
      const q = (req.query.q ?? "").trim();
      const limit = req.query.limit ?? 30;
      if (!q) return [];
      const phone = normalizePhone(q);
      const { rows } = await db.query(
        `SELECT ${PATIENT_SUMMARY_COLUMNS} FROM patients
          WHERE (($1::text IS NOT NULL AND phone = $1)
             OR lower(last_name || ' ' || first_name) LIKE $2
             OR lower(first_name || ' ' || last_name) LIKE $2)
            AND merged_into_id IS NULL
          ORDER BY last_name, first_name LIMIT $3`,
        [phone, `${q.toLowerCase()}%`, limit],
      );
      return rows.map(patientSummary);
    },
  );

  // Paged list for the Patients view: everyone, or narrowed by name or phone digits. Three views: the list itself
  // (archived patients left out, suspicious cards last, each with its reasons), "Do archiwizacji" (only the
  // suspicious ones) and "Zarchiwizowani". The counts of the last two, without the search, label their tabs. They
  // look at every patient, so the UI asks for them on their own (and for the list with counts=false). A browser tab
  // left open from before that sends no counts=false and still gets them with the list.
  const tabCounts = async () => {
    const [{ rows }, duplicates] = await Promise.all([
      db.query<{ suspect: number; archived: number }>(
        `SELECT ((SELECT count(*) FROM patients WHERE archived_at IS NULL)
                 - (SELECT count(*) FROM patients WHERE archived_at IS NULL AND ${CLEAN_SQL}))::int AS suspect,
                (SELECT count(*) FROM patients WHERE archived_at IS NOT NULL AND merged_into_id IS NULL)::int AS archived`,
      ),
      countDuplicatePairs(db),
    ]);
    return { ...rows[0]!, duplicates };
  };
  app.get("/api/patients/list/counts", { config: { access: "staff" }, preHandler: guard(ALL) }, tabCounts);

  app.get<{
    Querystring: { q?: string; page?: number; pageSize?: number; view?: "all" | "suspect" | "archived"; counts?: boolean };
  }>(
    "/api/patients/list",
    { config: { access: "staff" },
      preHandler: guard(ALL),
      schema: {
        querystring: {
          type: "object",
          properties: {
            q: { type: "string", maxLength: 100 },
            page: { type: "integer", minimum: 1, default: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 100, default: 25 },
            view: { type: "string", enum: ["all", "suspect", "archived"], default: "all" },
            counts: { type: "boolean", default: true },
          },
        },
      },
    },
    async (req) => {
      const page = req.query.page ?? 1;
      const pageSize = req.query.pageSize ?? 25;
      const view = req.query.view ?? "all";
      const { where, params } = patientFilter(req.query.q ?? "");
      // The search runs first and on its own (OFFSET 0): otherwise Postgres walks the name index hoping for a match.
      const patients = where ? `(SELECT * FROM patients ${where} OFFSET 0) patients` : "patients";
      const from = `(SELECT ${PATIENT_SUMMARY_COLUMNS}, archived_at, merged_into_id, ${SUSPECT_SQL} AS suspect FROM ${patients}) p`;
      const inView = {
        all: "archived_at IS NULL",
        suspect: "archived_at IS NULL AND cardinality(suspect) > 0",
        // A card merged into another is not a patient of its own any more: it opens the card kept.
        archived: "archived_at IS NOT NULL AND merged_into_id IS NULL",
      }[view];
      const order = view === "all" ? "cardinality(suspect) > 0, " : view === "archived" ? "archived_at DESC, " : "";
      const pageOf = async (select: string, first = "") => {
        const { rows } = await db.query(
          `${select} ORDER BY ${first}lower(last_name), lower(first_name), id
            LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, pageSize, (page - 1) * pageSize],
        );
        return rows;
      };
      const items = async () => {
        // The whole list starts with the clean cards by name: a page full of them needs no look at everyone else.
        if (view === "all" && !where) {
          const clean = await pageOf(
            `SELECT ${PATIENT_SUMMARY_COLUMNS}, archived_at, '{}'::text[] AS suspect
               FROM patients WHERE archived_at IS NULL AND ${CLEAN_SQL}`,
          );
          if (clean.length === pageSize) return clean;
        }
        return pageOf(`SELECT * FROM ${from} WHERE ${inView}`, order);
      };
      const [rows, count, counts] = await Promise.all([
        items(),
        db.query(`SELECT count(*)::int AS n FROM ${from} WHERE ${inView}`, params),
        req.query.counts === false ? undefined : tabCounts(),
      ]);
      return {
        items: rows.map((r) => ({
          ...patientSummary(r),
          suspect: r.suspect as string[],
          archivedAt: r.archived_at instanceof Date ? r.archived_at.toISOString() : null,
        })),
        total: count.rows[0].n,
        page,
        pageSize,
        counts,
      };
    },
  );

  // "Archiwizuj" / "Przywróć" (admins): takes a patient off the list, or puts them back. Nothing is deleted: the
  // card, visits and history stay, and the card still opens from a visit or its address.
  const archiveRoute = {
    config: { access: "staff", audited: true },
    preHandler: guard(ADMIN),
    schema: { params: { type: "object", properties: { id: { type: "integer" } } } },
  } as const;
  app.post<{ Params: { id: number } }>("/api/patients/:id/archive", archiveRoute, async (req, reply) => {
    const { rowCount } = await db.query(
      "UPDATE patients SET archived_at = coalesce(archived_at, now()), archived_by = coalesce(archived_by, $2) WHERE id = $1",
      [req.params.id, req.user!.id],
    );
    if (!rowCount) return reply.code(404).send({ error: "Nie ma takiego pacjenta." });
    await audit(db, req.user!.id, "patient.archive", "patient", req.params.id);
    return { ok: true };
  });
  app.delete<{ Params: { id: number } }>("/api/patients/:id/archive", archiveRoute, async (req, reply) => {
    const { rowCount } = await db.query("UPDATE patients SET archived_at = NULL, archived_by = NULL WHERE id = $1", [
      req.params.id,
    ]);
    if (!rowCount) return reply.code(404).send({ error: "Nie ma takiego pacjenta." });
    await audit(db, req.user!.id, "patient.restore", "patient", req.params.id);
    return { ok: true };
  });

  // The search box in the calendar bar ("who is calling?"): a few patients by name or phone digits,
  // each with their next visits (from today on, not cancelled) and the date of their last visit.
  app.get<{ Querystring: { q: string } }>(
    "/api/patients/lookup",
    { config: { access: "staff" },
      preHandler: guard(ALL),
      schema: {
        querystring: { type: "object", required: ["q"], properties: { q: { type: "string", maxLength: 100 } } },
      },
    },
    async (req) => {
      const q = req.query.q.trim();
      if (q.length < 2) return [];
      const { where, params } = patientFilter(q);
      const found = await db.query(
        // A card merged into another is left out: its visits and data are on the card kept.
        `SELECT ${PATIENT_SUMMARY_COLUMNS} FROM (SELECT * FROM patients ${where} OFFSET 0) patients
          WHERE merged_into_id IS NULL
          ORDER BY lower(last_name), lower(first_name), id LIMIT 8`,
        params,
      );
      if (!found.rows.length) return [];
      const ids = found.rows.map((r) => r.id as number);
      const [upcoming, last] = await Promise.all([
        db.query(
          `SELECT * FROM (
             SELECT a.id, a.patient_id, a.starts_at, a.site_id, a.staff_id, a.status,
                    coalesce(s.name, a.title) AS service_name, st.name AS staff_name,
                    row_number() OVER (PARTITION BY a.patient_id ORDER BY a.starts_at) AS n
               FROM appointments a
               LEFT JOIN services s ON s.id = a.service_id
               JOIN staff st ON st.id = a.staff_id
              WHERE a.patient_id = ANY($1::int[]) AND a.kind IS DISTINCT FROM 'note'
                AND a.status IN ('booked', 'confirmed', 'arrived')
                AND a.starts_at >= (date_trunc('day', now() AT TIME ZONE '${CLINIC_TZ}') AT TIME ZONE '${CLINIC_TZ}')
           ) x WHERE n <= 3 ORDER BY starts_at`,
          [ids],
        ),
        db.query<{ patient_id: number; at: Date }>(
          `SELECT patient_id, max(starts_at) AS at FROM appointments
            WHERE patient_id = ANY($1::int[]) AND status = 'done' GROUP BY patient_id`,
          [ids],
        ),
      ]);
      const lastAt = new Map(last.rows.map((r) => [r.patient_id, r.at.toISOString()]));
      return found.rows.map((r) => ({
        ...patientSummary(r),
        lastVisit: lastAt.get(r.id as number) ?? null,
        upcoming: upcoming.rows
          .filter((u) => u.patient_id === r.id)
          .map((u) => ({
            id: u.id,
            startsAt: (u.starts_at as Date).toISOString(),
            siteId: u.site_id,
            staffId: u.staff_id,
            staffName: u.staff_name,
            serviceName: u.service_name ?? null,
            status: u.status,
          })),
      }));
    },
  );

  // The full card: details, visits with what was done, money for admins and doctors, Versum's diagram
  // and the list of attachments. The card view and its printout read the same thing; each logs its own action.
  const patientCard = (action: "patient.view" | "patient.print") =>
    async (req: FastifyRequest<{ Params: { id: number } }>, reply: FastifyReply) => {
      const { rows } = await db.query(
        `SELECT p.*, r.first_name || ' ' || r.last_name AS referred_by_name
           FROM patients p LEFT JOIN patients r ON r.id = p.referred_by_patient_id
          WHERE p.id = $1`,
        [req.params.id],
      );
      if (!rows[0]) return reply.code(404).send({ error: "Nie ma takiego pacjenta." });
      // Opening or printing a card is logged too: who looked at which patient's data, and when.
      await audit(db, req.user!.id, action, "patient", req.params.id);
      const visits = await db.query(`${APPOINTMENT_SELECT} WHERE a.patient_id = $1 ORDER BY a.starts_at DESC`, [
        req.params.id,
      ]);
      const appointments: Record<string, unknown>[] = visits.rows.map(appointmentRow);
      // What was done at each closed visit, by name (prices stay with the payments, for admins only).
      if (appointments.length) {
        const done = await db.query(
          "SELECT appointment_id, name FROM appointment_services WHERE appointment_id = ANY($1) ORDER BY appointment_id, position, id",
          [appointments.map((a) => a.id)],
        );
        const byVisit = new Map<number, string[]>();
        for (const r of done.rows) byVisit.set(r.appointment_id, [...(byVisit.get(r.appointment_id) ?? []), r.name]);
        for (const a of appointments) a.services = byVisit.get(a.id as number) ?? [];
      }
      // Payments (amount and how it was paid): everyone enters them when closing a visit, so everyone sees them.
      if (appointments.length) {
        const paid = await db.query(
          `SELECT appointment_id, method, method_label, amount::float AS amount
             FROM appointment_payments WHERE appointment_id = ANY($1) ORDER BY id`,
          [appointments.map((a) => a.id)],
        );
        const byVisit = new Map<number, unknown[]>();
        for (const p of paid.rows) {
          if (!byVisit.has(p.appointment_id)) byVisit.set(p.appointment_id, []);
          byVisit.get(p.appointment_id)!.push({ method: p.method, methodLabel: p.method_label, amount: p.amount });
        }
        for (const a of appointments) a.payments = byVisit.get(a.id as number) ?? [];
      }
      const [dentalEntries, phoneConsultations, files, merges, calendarNotes] = await Promise.all([
        loadDentalEntries(db, req.params.id),
        loadPhoneConsultations(db, req.params.id),
        db.query(
          `SELECT f.id, f.kind, f.name, f.content_type, f.size, f.description, f.added_at, f.added_by, u.name AS added_by_name,
                  f.thumbnail IS NOT NULL AS has_thumbnail
             FROM patient_attachments f LEFT JOIN users u ON u.id = f.added_by
            WHERE f.patient_id = $1 ORDER BY f.added_at DESC, f.id DESC`,
          [req.params.id],
        ),
        activeMerges(db, req.params.id),
        // Calendar notes about the patient (a remote check-up), shown among the visits in the note's colour.
        db.query(`${APPOINTMENT_SELECT} WHERE a.note_patient_id = $1 AND a.status <> 'deleted' ORDER BY a.starts_at DESC`, [
          req.params.id,
        ]),
      ]);
      return {
        ...patientRow(rows[0]),
        merges,
        appointments,
        calendarNotes: calendarNotes.rows.map(appointmentRow),
        dentalEntries,
        phoneConsultations,
        attachments: files.rows.map((f) => ({
          id: f.id,
          kind: f.kind,
          name: f.name,
          contentType: f.content_type,
          size: f.size,
          description: f.description,
          addedAt: (f.added_at as Date).toISOString(),
          addedById: f.added_by ?? null,
          addedByName: f.added_by_name ?? null,
          hasThumbnail: f.has_thumbnail,
        })),
      };
    };
  const cardRoute = {
    config: { access: "staff", audited: true },
    preHandler: guard(ALL),
    schema: { params: { type: "object", properties: { id: { type: "integer" } } } },
  } as const;
  app.get<{ Params: { id: number } }>("/api/patients/:id", cardRoute, patientCard("patient.view"));
  // The same card for the printout ("Drukuj"), logged as a print: a paper copy leaves the system.
  app.get<{ Params: { id: number } }>("/api/patients/:id/print", cardRoute, patientCard("patient.print"));

  // A photo or file from the card. Opening one is logged like opening the card. `?thumbnail` answers with the
  // small picture for the card's tile, logged the same way; a photo without one answers with the original.
  app.get<{ Params: { id: number; attachmentId: number }; Querystring: { download?: string; thumbnail?: string } }>(
    "/api/patients/:id/attachments/:attachmentId",
    {
      config: { access: "staff", audited: true },
      preHandler: guard(ALL),
      schema: { params: { type: "object", properties: { id: { type: "integer" }, attachmentId: { type: "integer" } } } },
    },
    async (req, reply) => {
      const { rows } = await db.query(
        `SELECT name, content_type, CASE WHEN $3 THEN thumbnail END AS thumbnail,
                CASE WHEN $3 AND thumbnail IS NOT NULL THEN NULL ELSE data END AS data
           FROM patient_attachments WHERE id = $1 AND patient_id = $2`,
        [req.params.attachmentId, req.params.id, req.query.thumbnail !== undefined && req.query.download === undefined],
      );
      if (!rows[0]) return reply.code(404).send({ error: "Nie ma takiego pliku." });
      // Named as what it is, so a tile saved from the browser is not mistaken for the photo.
      const file = rows[0].thumbnail
        ? { name: `miniatura ${rows[0].name}.jpg`, content_type: "image/jpeg", data: rows[0].thumbnail }
        : rows[0];
      await audit(db, req.user!.id, "patient.attachment_view", "patient", req.params.id, { attachmentId: req.params.attachmentId });
      // Only images and PDFs open in the browser; anything else is downloaded, never rendered.
      const inline = req.query.download === undefined && /^(image\/(png|jpeg|gif|webp)|application\/pdf)$/.test(file.content_type);
      return reply
        .header("content-type", file.content_type)
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "private, no-store")
        .header(
          "content-disposition",
          `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        )
        .send(file.data);
    },
  );

  // Adding a file to the card: the raw bytes as the body (application/octet-stream), the file's name, type
  // and an optional description in the query. Any staff login may add one; up to MAX_ATTACHMENT_BYTES.
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAX_ATTACHMENT_BYTES }, (_req, body, done) =>
    done(null, body),
  );
  app.post<{ Params: { id: number }; Querystring: { name: string; type?: string; description?: string }; Body: Buffer }>(
    "/api/patients/:id/attachments",
    {
      config: { access: "staff", audited: true },
      preHandler: guard(ALL),
      bodyLimit: MAX_ATTACHMENT_BYTES,
      schema: {
        params: { type: "object", properties: { id: { type: "integer" } } },
        querystring: {
          type: "object",
          required: ["name"],
          properties: {
            name: { type: "string", minLength: 1, maxLength: 255 },
            type: { type: "string", maxLength: 255 },
            description: { type: "string", maxLength: 500 },
          },
        },
      },
    },
    async (req, reply) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) return reply.code(400).send({ error: "Plik jest pusty." });
      const upload = attachmentUpload(req.query);
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO patient_attachments (patient_id, kind, name, content_type, size, data, description, added_by)
         SELECT id, $2, $3, $4, $5, $6, $7, $8 FROM patients WHERE id = $1 RETURNING id`,
        [req.params.id, upload.kind, upload.name, upload.contentType, req.body.length, req.body, upload.description, req.user!.id],
      );
      if (!rows[0]) return reply.code(404).send({ error: "Nie ma takiego pacjenta." });
      // No file name in the change log: it can say what the patient is treated for.
      await audit(db, req.user!.id, "patient.attachment_add", "patient", req.params.id, {
        attachmentId: rows[0].id,
        kind: upload.kind,
        size: req.body.length,
      });
      return reply.code(201).send({ id: rows[0].id });
    },
  );

  // The thumbnail of a photo, made by the browser that has just uploaded it (raw JPEG bytes as the body). Only the
  // person who added the photo sends it, once; it is kept beside the original and never replaces it.
  app.put<{ Params: { id: number; attachmentId: number }; Body: Buffer }>(
    "/api/patients/:id/attachments/:attachmentId/thumbnail",
    {
      config: { access: "staff", audited: true },
      preHandler: guard(ALL),
      bodyLimit: MAX_THUMBNAIL_BYTES,
      schema: { params: { type: "object", properties: { id: { type: "integer" }, attachmentId: { type: "integer" } } } },
    },
    async (req, reply) => {
      const isJpeg = Buffer.isBuffer(req.body) && req.body.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
      if (!isJpeg) return reply.code(400).send({ error: "Miniatura musi być plikiem JPEG." });
      const { rowCount } = await db.query(
        `UPDATE patient_attachments SET thumbnail = $3
          WHERE id = $1 AND patient_id = $2 AND added_by = $4 AND kind = 'photo' AND thumbnail IS NULL`,
        [req.params.attachmentId, req.params.id, req.body, req.user!.id],
      );
      if (!rowCount) return reply.code(404).send({ error: "Nie ma takiego zdjęcia bez miniatury." });
      // Logged under the photo, not the patient: it happens by itself, so the card's change history leaves it out.
      await audit(db, req.user!.id, "patient.attachment_thumbnail", "patient_attachment", req.params.attachmentId, { patientId: req.params.id });
      return { ok: true };
    },
  );

  // Removing a file added by mistake: the person who added it, or an admin. Files from Versum stay.
  app.delete<{ Params: { id: number; attachmentId: number } }>(
    "/api/patients/:id/attachments/:attachmentId",
    {
      config: { access: "staff", audited: true },
      preHandler: guard(ALL),
      schema: { params: { type: "object", properties: { id: { type: "integer" }, attachmentId: { type: "integer" } } } },
    },
    async (req, reply) => {
      const { rows } = await db.query<{ added_by: number | null }>(
        "SELECT added_by FROM patient_attachments WHERE id = $1 AND patient_id = $2",
        [req.params.attachmentId, req.params.id],
      );
      if (!rows[0]) return reply.code(404).send({ error: "Nie ma takiego pliku." });
      if (rows[0].added_by === null) return reply.code(403).send({ error: "Plików z Versum nie można usuwać." });
      if (rows[0].added_by !== req.user!.id && req.user!.role !== "admin") {
        return reply.code(403).send({ error: "Plik może usunąć tylko osoba, która go dodała, albo administrator." });
      }
      await db.query("DELETE FROM patient_attachments WHERE id = $1", [req.params.attachmentId]);
      await audit(db, req.user!.id, "patient.attachment_delete", "patient", req.params.id, { attachmentId: req.params.attachmentId });
      return { ok: true };
    },
  );

  const patientProps = {
    firstName: { type: "string", minLength: 1 },
    lastName: { type: "string", minLength: 1 },
    phone: { type: ["string", "null"] },
    email: { type: ["string", "null"] },
    birthDate: { type: ["string", "null"], format: "date" },
    medicalFlags: { type: "array", items: { type: "string" } },
    notes: { type: ["string", "null"] },
    smsConsent: { type: "boolean" },
    noReminders: { type: "boolean" },
    description: { type: ["string", "null"] },
    gender: { type: ["string", "null"], enum: ["female", "male", null] },
    pesel: { type: ["string", "null"], pattern: "^[0-9]{11}$" },
    cardNumber: { type: ["string", "null"] },
    taxId: { type: ["string", "null"] },
    street: { type: ["string", "null"] },
    houseNumber: { type: ["string", "null"] },
    unitNumber: { type: ["string", "null"] },
    postalCode: { type: ["string", "null"] },
    city: { type: ["string", "null"] },
    emailConsent: { type: "boolean" },
    marketingConsent: { type: "boolean" },
  } as const;
  const patientColumns: Record<string, string> = {
    firstName: "first_name",
    lastName: "last_name",
    phone: "phone",
    email: "email",
    birthDate: "birth_date",
    medicalFlags: "medical_flags",
    notes: "notes",
    smsConsent: "sms_consent",
    noReminders: "no_reminders",
    description: "description",
    gender: "gender",
    pesel: "pesel",
    cardNumber: "card_number",
    taxId: "tax_id",
    street: "street",
    houseNumber: "house_number",
    unitNumber: "unit_number",
    postalCode: "postal_code",
    city: "city",
    emailConsent: "email_consent",
    marketingConsent: "marketing_consent",
  };
  type PatientBody = Partial<{
    firstName: string;
    lastName: string;
    phone: string | null;
    email: string | null;
    birthDate: string | null;
    medicalFlags: string[];
    notes: string | null;
    smsConsent: boolean;
    noReminders: boolean;
    description: string | null;
    gender: "female" | "male" | null;
    pesel: string | null;
    cardNumber: string | null;
    taxId: string | null;
    street: string | null;
    houseNumber: string | null;
    unitNumber: string | null;
    postalCode: string | null;
    city: string | null;
    emailConsent: boolean;
    marketingConsent: boolean;
  }>;

  function cleanPatient(body: PatientBody): PatientBody {
    const out = { ...body };
    if (typeof out.phone === "string") {
      const phone = normalizePhone(out.phone);
      if (!phone) throw Object.assign(new Error("Nieprawidłowy numer telefonu."), { statusCode: 400 });
      out.phone = phone;
    }
    return out;
  }

  app.post<{ Body: PatientBody }>(
    "/api/patients",
    { config: { access: "staff", audited: true },
      preHandler: guard(BOOKING_ROLES),
      schema: { body: { type: "object", required: ["firstName", "lastName"], properties: patientProps } },
    },
    async (req, reply) => {
      const body = cleanPatient(req.body);
      const keys = Object.keys(body).filter((k) => k in patientColumns) as (keyof PatientBody)[];
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO patients (${keys.map((k) => patientColumns[k]).join(", ")})
         VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
        keys.map((k) => body[k]),
      );
      await audit(db, req.user!.id, "patient.create", "patient", rows[0].id);
      return reply.code(201).send({ id: rows[0].id });
    },
  );

  app.patch<{ Params: { id: number }; Body: PatientBody }>(
    "/api/patients/:id",
    { config: { access: "staff", audited: true },
      preHandler: guard(WRITE_ROLES),
      schema: {
        params: { type: "object", properties: { id: { type: "integer" } } },
        body: { type: "object", properties: patientProps, minProperties: 1 },
      },
    },
    async (req, reply) => {
      const body = cleanPatient(req.body);
      const keys = Object.keys(body).filter((k) => k in patientColumns) as (keyof PatientBody)[];
      if (!keys.length) noFields();
      const { rowCount } = await db.query(
        `UPDATE patients SET ${keys.map((k, i) => `${patientColumns[k]} = $${i + 2}`).join(", ")}, updated_at = now()
          WHERE id = $1`,
        [req.params.id, ...keys.map((k) => body[k])],
      );
      if (!rowCount) return reply.code(404).send({ error: "Nie ma takiego pacjenta." });
      // Field names only: the change log must not copy medical content around.
      await audit(db, req.user!.id, "patient.update", "patient", req.params.id, { fields: keys });
      return { ok: true };
    },
  );

  // The doctor's panel on the card: diseases, medicines (anticoagulants apart), allergies, other history and the
  // dates of the last CBCT and OPG. Everyone who treats or registers the patient keeps it up to date; the change
  // log names the fields only, never the medical text.
  const medicalColumns: Record<string, string> = {
    generalDiseases: "general_diseases",
    medications: "medications",
    anticoagulants: "anticoagulants",
    allergies: "allergies",
    other: "medical_other",
    lastCbctOn: "last_cbct_on",
    lastOpgOn: "last_opg_on",
  };
  const medicalText = { type: ["string", "null"], maxLength: 5000 } as const;
  const medicalDate = { type: ["string", "null"], pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const;
  app.put<{ Params: { id: number }; Body: Record<string, string | null> }>(
    "/api/patients/:id/medical",
    { config: { access: "staff", audited: true },
      preHandler: guard(ALL),
      schema: {
        params: { type: "object", properties: { id: { type: "integer" } } },
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            generalDiseases: medicalText,
            medications: medicalText,
            anticoagulants: medicalText,
            allergies: medicalText,
            other: medicalText,
            lastCbctOn: medicalDate,
            lastOpgOn: medicalDate,
          },
        },
      },
    },
    async (req, reply) => {
      const keys = Object.keys(req.body).filter((k) => k in medicalColumns);
      if (!keys.length) noFields();
      const values = keys.map((k) => (typeof req.body[k] === "string" ? req.body[k]!.trim() || null : null));
      for (const k of ["lastCbctOn", "lastOpgOn"]) {
        const v = req.body[k];
        const t = v ? Date.parse(`${v}T12:00:00Z`) : NaN;
        if (v && (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== v)) {
          return reply.code(400).send({ error: "Nieprawidłowa data zdjęcia." });
        }
      }
      const { rowCount } = await db.query(
        `UPDATE patients SET ${keys.map((k, i) => `${medicalColumns[k]} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1`,
        [req.params.id, ...values],
      );
      if (!rowCount) return reply.code(404).send({ error: "Nie ma takiego pacjenta." });
      await audit(db, req.user!.id, "patient.medical", "patient", req.params.id, { fields: keys });
      return { ok: true };
    },
  );

  // The discreet mark: a small symbol by the name wherever staff see the patient; what it means only on hover.
  app.put<{ Params: { id: number }; Body: { codes: string[]; note: string | null } }>(
    "/api/patients/:id/attention",
    { config: { access: "staff", audited: true },
      preHandler: guard(ALL),
      schema: {
        params: { type: "object", properties: { id: { type: "integer" } } },
        body: {
          type: "object",
          additionalProperties: false,
          required: ["codes", "note"],
          properties: {
            codes: { type: "array", maxItems: 20, uniqueItems: true, items: { enum: ATTENTION_CODES } },
            note: { type: ["string", "null"], maxLength: 500 },
          },
        },
      },
    },
    async (req, reply) => {
      const note = req.body.note?.trim() || null;
      const { rowCount } = await db.query(
        "UPDATE patients SET attention = $2, attention_note = $3, updated_at = now() WHERE id = $1",
        [req.params.id, req.body.codes, note],
      );
      if (!rowCount) return reply.code(404).send({ error: "Nie ma takiego pacjenta." });
      await audit(db, req.user!.id, "patient.attention", "patient", req.params.id, { set: req.body.codes.length > 0 || note !== null });
      return { ok: true };
    },
  );

  // A text of reception's own wording to one patient, kept in "Łączność" with who sent it.
  app.post<{ Params: { id: number }; Body: { text: string; siteId?: string } }>(
    "/api/patients/:id/sms",
    { config: { access: "staff", audited: true },
      preHandler: guard(ALL),
      schema: {
        params: { type: "object", properties: { id: { type: "integer" } } },
        body: {
          type: "object",
          additionalProperties: false,
          required: ["text"],
          // The clinic whose SIM card it goes out of ("Wyślij z"); without it, the patient's next or last visit's.
          properties: { text: { type: "string", minLength: 1, maxLength: SMS_TEXT_MAX }, siteId: { type: "string", maxLength: 40 } },
        },
      },
    },
    async (req, reply) => {
      const text = req.body.text.replace(/\r\n/g, "\n").trim();
      if (!text) return reply.code(400).send({ error: "Wpisz treść SMS-a." });
      if (!patientTexts) return reply.code(503).send({ error: "Wysyłka SMS nie jest skonfigurowana." });
      const { rows } = await db.query<{ phone: string | null }>("SELECT phone FROM patients WHERE id = $1", [req.params.id]);
      if (!rows[0]) return reply.code(404).send({ error: "Nie ma takiego pacjenta." });
      const phone = rows[0].phone ? normalizePhone(rows[0].phone) : null;
      if (!phone) return reply.code(400).send({ error: "Pacjent nie ma prawidłowego numeru telefonu." });
      const siteId = req.body.siteId ?? null;
      if (siteId && !(await db.query("SELECT 1 FROM sites WHERE id = $1", [siteId])).rowCount) return reply.code(400).send({ error: "Nie ma takiej placówki." });
      // No message text in the change log: it is kept in "Łączność".
      const log = (changes: object) => audit(db, req.user!.id, "patient.sms", "patient", req.params.id, changes);
      const sms = await patientTexts.send({
        to: phone,
        text,
        kind: "custom",
        patientId: req.params.id,
        userId: req.user!.id,
        siteId,
        onResult: (result) => log({ sent: result.sent, reason: result.reason }),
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

  // Change log of one patient: edits and views of the card, plus changes to their visits. Admin only.
  // One list of (entity, entity_id) pairs, not an OR: with an OR Postgres reads the whole audit_log.
  app.get<{ Params: { id: number } }>(
    "/api/patients/:id/history",
    { config: { access: "staff" }, preHandler: guard(ADMIN), schema: { params: { type: "object", properties: { id: { type: "integer" } } } } },
    async (req) => {
      const { rows } = await db.query(
        `SELECT l.id, l.at, l.action, l.entity, l.entity_id, l.changes, u.name AS user_name
           FROM audit_log l LEFT JOIN users u ON u.id = l.user_id
          WHERE (l.entity, l.entity_id) IN (
                SELECT 'patient', $1::text
                UNION ALL
                SELECT 'appointment', id::text FROM appointments WHERE patient_id = $2)
          ORDER BY l.at DESC, l.id DESC
          LIMIT 200`,
        [String(req.params.id), req.params.id],
      );
      return rows.map((r) => ({
        id: Number(r.id),
        at: (r.at as Date).toISOString(),
        action: r.action,
        entity: r.entity,
        entityId: r.entity_id,
        changes: r.changes,
        userName: r.user_name,
      }));
    },
  );

  // The story of one visit: booked when and by whom, then every move, change of doctor or clinic and status.
  app.get<{ Params: { id: number } }>(
    "/api/appointments/:id/history",
    { config: { access: "staff" }, preHandler: guard(ALL), schema: { params: { type: "object", properties: { id: { type: "integer" } } } } },
    async (req, reply) => {
      const history = await visitHistory(db, req.params.id);
      if (!history) return reply.code(404).send({ error: "Nie ma takiej wizyty." });
      return history;
    },
  );

  // --- schedules --------------------------------------------------------------------------
  app.get<{ Querystring: { site: string; from: string; to: string } }>(
    "/api/schedules",
    { config: { access: "staff" },
      preHandler: guard(ALL),
      schema: {
        querystring: {
          type: "object",
          required: ["site", "from", "to"],
          properties: { site: { type: "string" }, from: isoDateTime, to: isoDateTime },
        },
      },
    },
    async (req) => {
      const { rows } = await db.query(
        `SELECT * FROM schedules WHERE ($1 = '${ALL_SITES}' OR site_id = $1) AND starts_at < $3 AND ends_at > $2
          ORDER BY starts_at`,
        [req.query.site, req.query.from, req.query.to],
      );
      return rows.map((r) => ({
        id: r.id,
        staffId: r.staff_id,
        siteId: r.site_id,
        startsAt: r.starts_at.toISOString(),
        endsAt: r.ends_at.toISOString(),
        kind: r.kind,
      }));
    },
  );

  app.post<{ Body: { staffId: number; siteId: string; startsAt: string; endsAt: string; kind?: "work" | "absence" } }>(
    "/api/schedules",
    { config: { access: "staff", audited: true },
      preHandler: guard(ADMIN),
      schema: {
        body: {
          type: "object",
          required: ["staffId", "siteId", "startsAt", "endsAt"],
          properties: {
            staffId: { type: "integer" },
            siteId: { type: "string" },
            startsAt: isoDateTime,
            endsAt: isoDateTime,
            kind: { enum: ["work", "absence"] },
          },
        },
      },
    },
    async (req, reply) => {
      const b = req.body;
      if (new Date(b.endsAt) <= new Date(b.startsAt)) return reply.code(400).send({ error: "Koniec przed początkiem." });
      // A person works at one clinic a day: hours at the other clinic on the same day are refused.
      if ((b.kind ?? "work") === "work") {
        const other = await db.query<{ name: string }>(
          `SELECT si.name FROM schedules sc
             JOIN staff st ON st.id = sc.staff_id AND st.kind = 'person'
             JOIN sites si ON si.id = sc.site_id
            WHERE sc.staff_id = $1 AND sc.kind = 'work' AND sc.site_id <> $2
              AND (sc.starts_at AT TIME ZONE '${CLINIC_TZ}')::date <= ($4::timestamptz AT TIME ZONE '${CLINIC_TZ}')::date
              AND (sc.ends_at AT TIME ZONE '${CLINIC_TZ}')::date >= ($3::timestamptz AT TIME ZONE '${CLINIC_TZ}')::date
            LIMIT 1`,
          [b.staffId, b.siteId, b.startsAt, b.endsAt],
        );
        if (other.rows[0]) {
          return reply.code(409).send({ error: `Tego dnia ta osoba pracuje już w klinice ${other.rows[0].name}.` });
        }
      }
      const { rows } = await db.query<{ id: number }>(
        "INSERT INTO schedules (staff_id, site_id, starts_at, ends_at, kind) VALUES ($1, $2, $3, $4, $5) RETURNING id",
        [b.staffId, b.siteId, b.startsAt, b.endsAt, b.kind ?? "work"],
      );
      await audit(db, req.user!.id, "schedule.create", "schedule", rows[0].id, b);
      return reply.code(201).send({ id: rows[0].id });
    },
  );

  app.delete<{ Params: { id: number } }>(
    "/api/schedules/:id",
    { config: { access: "staff", audited: true }, preHandler: guard(ADMIN), schema: { params: { type: "object", properties: { id: { type: "integer" } } } } },
    async (req, reply) => {
      const { rowCount } = await db.query("DELETE FROM schedules WHERE id = $1", [req.params.id]);
      if (!rowCount) return reply.code(404).send({ error: "Nie ma takiego wpisu." });
      await audit(db, req.user!.id, "schedule.delete", "schedule", req.params.id);
      return { ok: true };
    },
  );

  // --- appointments -----------------------------------------------------------------------
  app.get<{ Querystring: { site: string; from: string; to: string; staffId?: number } }>(
    "/api/appointments",
    { config: { access: "staff" },
      preHandler: guard(ALL),
      schema: {
        querystring: {
          type: "object",
          required: ["site", "from", "to"],
          properties: { site: { type: "string" }, from: isoDateTime, to: isoDateTime, staffId: { type: "integer" } },
        },
      },
    },
    async (req, reply) => {
      const { site, from, to, staffId } = req.query;
      if ((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000 > MAX_RANGE_DAYS) {
        return reply.code(400).send({ error: `Zakres najwyżej ${MAX_RANGE_DAYS} dni.` });
      }
      const { rows } = await db.query(
        `${APPOINTMENT_SELECT}
          WHERE ($1 = '${ALL_SITES}' OR a.site_id = $1) AND ${visitOverlaps("$2", "$3")} AND ($4::int IS NULL OR a.staff_id = $4)
            AND a.status <> 'deleted'
          ORDER BY a.starts_at, a.id`,
        [site, from, to, staffId ?? null],
      );
      const appointments: Record<string, unknown>[] = rows.map(appointmentRow);
      // How a closed visit was paid, for the visit's "dymek" in the calendar (amount and method).
      const paid = appointments.length
        ? await db.query(
            `SELECT appointment_id, method, method_label, amount::float AS amount
               FROM appointment_payments WHERE appointment_id = ANY($1) ORDER BY id`,
            [appointments.map((a) => a.id)],
          )
        : { rows: [] };
      const byVisit = new Map<number, unknown[]>();
      for (const p of paid.rows) {
        byVisit.set(p.appointment_id, [...(byVisit.get(p.appointment_id) ?? []), { method: p.method, methodLabel: p.method_label, amount: p.amount }]);
      }
      for (const a of appointments) if (byVisit.has(a.id as number)) a.payments = byVisit.get(a.id as number);
      return appointments;
    },
  );

  async function scheduleWarnings(staffId: number, siteId: string, startsAt: string, endsAt: string) {
    const warnings: string[] = [];
    const { rows } = await db.query(
      `SELECT
         EXISTS (SELECT 1 FROM staff_sites WHERE staff_id = $1 AND site_id = $2) AS at_site,
         EXISTS (SELECT 1 FROM schedules WHERE staff_id = $1 AND site_id = $2 AND kind = 'work'
                  AND starts_at <= $3 AND ends_at >= $4) AS in_hours,
         EXISTS (SELECT 1 FROM schedules WHERE staff_id = $1 AND kind = 'absence'
                  AND starts_at < $4 AND ends_at > $3) AS absent`,
      [staffId, siteId, startsAt, endsAt],
    );
    const r = rows[0];
    if (!r.at_site) warnings.push("Ten lekarz nie pracuje w tej placówce.");
    if (!r.in_hours) warnings.push("Poza godzinami pracy z grafiku.");
    if (r.absent) warnings.push("Lekarz ma w tym czasie nieobecność.");
    return warnings;
  }

  /**
   * Texts the patient the new time of a moved visit, when reception ticked "Powiadom pacjenta".
   * Sent whatever the SMS consent: it is information about their visit, not marketing. Returns the
   * line reception sees; the change log records whether it went, never the text or the number.
   * With several texts waiting, one whose visit has a newer time by its turn does not go out: the patient
   * gets the newest time only, and never a time that is no longer true.
   */
  async function notifyMoved(
    userId: number,
    appointmentId: number,
    patientId: number | null,
    next: { startsAt: string; siteId: string },
  ): Promise<string> {
    const log = (sent: boolean, reason?: string, unknown?: true) =>
      audit(db, userId, "appointment.notify", "appointment", appointmentId, { channel: "sms", sent, unknown, reason });
    const fail = async (reason: string) => {
      await log(false, reason);
      return `SMS nie został wysłany: ${reason}.`;
    };
    if (!patientTexts) return fail("wysyłka SMS nie jest skonfigurowana");
    if (!patientId) return fail("to nie jest wizyta pacjenta");
    const { rows } = await db.query(
      "SELECT p.phone, s.name AS site_name, s.phone AS site_phone FROM patients p, sites s WHERE p.id = $1 AND s.id = $2",
      [patientId, next.siteId],
    );
    if (!rows[0]?.phone) return fail("pacjent nie ma numeru telefonu");
    const text = movedVisitText(new Date(next.startsAt), rows[0].site_name, (await loadSmsTexts(db)).moved, rows[0].site_phone ?? "");
    const sms = await patientTexts.send({
      to: rows[0].phone,
      text,
      kind: "moved",
      appointmentId,
      patientId,
      userId,
      stillWanted: async (outboxId) => {
        const { rows: now } = await db.query<{ same: boolean; newer: boolean }>(
          `SELECT starts_at = $2 AND site_id = $3 AND patient_id = $4 AND status NOT IN ('cancelled', 'deleted', 'no_show') AS same,
                  EXISTS (SELECT 1 FROM sms_outbox WHERE appointment_id = $1 AND kind = 'moved' AND id > $5) AS newer
             FROM appointments WHERE id = $1`,
          [appointmentId, next.startsAt, next.siteId, patientId, outboxId],
        );
        if (now[0]?.same) return null;
        return now[0]?.newer
          ? { reason: "zastąpił go nowszy SMS o tej wizycie", handled: true }
          : { reason: "wizytę zmieniono lub odwołano przed wysłaniem SMS-a" };
      },
      onResult: (result) => log(result.sent, result.sent ? undefined : (result.reason ?? "nieznany błąd bramki"), result.unknown),
    });
    if (sms.state === "failed") return `${sms.unknown ? "Nie wiadomo, czy SMS wyszedł" : "SMS nie został wysłany"}: ${sms.reason ?? "nieznany błąd bramki"}.`;
    if (sms.repeated) return repeatedText(sms.state, rows[0].phone);
    if (sms.state === "sending") return `SMS do pacjenta (${rows[0].phone}) jest wysyłany. Jeśli nie wyjdzie, pojawi się w „Przypomnienia SMS”.`;
    return `Wysłano SMS do pacjenta (${rows[0].phone}).`;
  }

  /**
   * "Wyślij SMS" when confirming a visit from the bot: the confirmation waits SMS_HOLD_MINUTES (heldSmsTick in
   * the SMS loop sends it), so a visit confirmed by mistake and deleted or cancelled at once costs no text.
   * What can be told now (no gateway, no number) is told now. Returns the line reception sees.
   */
  async function holdBookedSms(userId: number, appointmentId: number, patientId: number | null): Promise<string> {
    const fail = async (reason: string) => {
      await audit(db, userId, "appointment.notify", "appointment", appointmentId, { channel: "sms", sent: false, reason });
      return `SMS nie został wysłany: ${reason}.`;
    };
    if (!opts.sendSms) return fail("wysyłka SMS nie jest skonfigurowana");
    if (!patientId) return fail("to nie jest wizyta pacjenta");
    const { rows } = await db.query("SELECT phone FROM patients WHERE id = $1", [patientId]);
    if (!rows[0]?.phone) return fail("pacjent nie ma numeru telefonu");
    await db.query("UPDATE appointments SET booked_sms_by = $2 WHERE id = $1", [appointmentId, userId]);
    return `SMS do pacjenta (${rows[0].phone}) wyjdzie za ${SMS_HOLD_MINUTES} minut. Jeśli wizyta zostanie w tym czasie usunięta lub odwołana, SMS nie zostanie wysłany.`;
  }

  /**
   * Refuses a visit that would sit on another live visit of the same person. The database rule does the same,
   * but skips double bookings (overlap_allowed), so without this a third visit could slip in beside a pair.
   */
  async function assertFree(staffId: number, siteId: string, startsAt: string, endsAt: string, exceptId: number | null = null) {
    // A person is one person in both clinics; a calendar column (Higieny) is a chair in each, so its visits
    // clash only with visits in the same clinic.
    const { rowCount } = await db.query(
      `SELECT 1 FROM appointments a
        WHERE a.staff_id = $1 AND ${visitOverlaps("$2", "$3")} AND ($4::int IS NULL OR a.id <> $4) AND a.kind = 'visit'
          AND a.status NOT IN ('cancelled', 'no_show', 'deleted')
          AND (a.site_id = $5 OR NOT EXISTS (SELECT 1 FROM staff st WHERE st.id = $1 AND st.kind = 'calendar'))
        LIMIT 1`,
      [staffId, startsAt, endsAt, exceptId, siteId],
    );
    if (rowCount) throw Object.assign(new Error("overlap"), { code: PG_EXCLUSION_VIOLATION });
  }

  /** "Blokada": the doctor's time is closed then, so no visit goes in, not even as a double visit. */
  async function assertNotBlocked(staffId: number, siteId: string, startsAt: string, endsAt: string) {
    const { rows } = await db.query<{ notes: string | null; starts_at: Date; ends_at: Date }>(
      `SELECT a.notes, a.starts_at, a.ends_at FROM appointments a
        WHERE a.staff_id = $1 AND ${visitOverlaps("$2", "$3")} AND a.kind = 'block' AND a.status <> 'deleted'
          AND (a.site_id = $4 OR NOT EXISTS (SELECT 1 FROM staff st WHERE st.id = $1 AND st.kind = 'calendar'))
        ORDER BY a.starts_at LIMIT 1`,
      [staffId, startsAt, endsAt, siteId],
    );
    if (!rows[0]) return;
    const r = rows[0];
    const why = r.notes?.trim() ? ` (${r.notes.trim()})` : "";
    throw Object.assign(
      new Error(`Ten termin jest zablokowany${why}: ${clinicStamp(r.starts_at)}–${clinicStamp(r.ends_at)}. Żeby umówić wizytę, zmień lub usuń blokadę.`),
      { statusCode: 409 },
    );
  }

  /** Visits already in a block's period: they stay, and reception is told how many there are. */
  async function visitsInBlock(staffId: number, siteId: string, startsAt: string, endsAt: string): Promise<string[]> {
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM appointments a
        WHERE a.staff_id = $1 AND ${visitOverlaps("$2", "$3")} AND a.kind = 'visit'
          AND a.status NOT IN ('cancelled', 'no_show', 'deleted')
          AND (a.site_id = $4 OR NOT EXISTS (SELECT 1 FROM staff st WHERE st.id = $1 AND st.kind = 'calendar'))`,
      [staffId, startsAt, endsAt, siteId],
    );
    const n = rows[0].n;
    if (!n) return [];
    return [`W tym czasie ${n === 1 ? "jest już 1 wizyta" : `są już wizyty (${n})`}. Blokada ich nie odwołuje.`];
  }

  async function serviceDuration(serviceId: number | null | undefined): Promise<number | null> {
    if (!serviceId) return null;
    const { rows } = await db.query("SELECT duration_minutes FROM services WHERE id = $1", [serviceId]);
    if (!rows[0]) throw Object.assign(new Error("Nieznana usługa."), { statusCode: 400 });
    return rows[0].duration_minutes;
  }

  type AppointmentBody = {
    siteId: string;
    staffId: number;
    patientId?: number | null;
    serviceId?: number | null;
    title?: string | null;
    startsAt: string;
    endsAt?: string;
    notes?: string | null;
    source?: "desk" | "bot";
    /** "Podwójna wizyta": reception books it next to another visit of the same person, on purpose. */
    allowOverlap?: boolean;
    /** "note": a note in the calendar, its text in `notes`; no patient, no service, no SMS, no slot held.
     *  "block" ("Blokada"): the time is closed for visits, the note in `notes` is optional; may span days. */
    kind?: "visit" | "note" | "block";
    /** A note only: the patient it is about (a remote check-up). Shown on their card; still no visit, no SMS. */
    notePatientId?: number | null;
    /** "Bez SMS": no SMS reminder for this visit (confirmed by phone, or the patient asked). */
    noSms?: boolean;
  };

  /** A note's patient must exist; a card merged into another one gives the card kept. */
  const notePatient = async (id: number | null | undefined): Promise<number | null> => {
    if (!id) return null;
    const { rows } = await db.query<{ id: number }>("SELECT coalesce(merged_into_id, id) AS id FROM patients WHERE id = $1", [id]);
    if (!rows[0]) throw Object.assign(new Error("Nie ma takiego pacjenta."), { statusCode: 400 });
    return rows[0].id;
  };

  app.post<{ Body: AppointmentBody }>(
    "/api/appointments",
    { config: { access: "staff", audited: true },
      preHandler: guard(BOOKING_ROLES),
      schema: {
        body: {
          type: "object",
          required: ["siteId", "staffId", "startsAt"],
          properties: {
            siteId: { type: "string" },
            staffId: { type: "integer" },
            patientId: { type: ["integer", "null"] },
            serviceId: { type: ["integer", "null"] },
            title: { type: ["string", "null"] },
            startsAt: isoDateTime,
            endsAt: isoDateTime,
            notes: { type: ["string", "null"] },
            source: { enum: ["desk", "bot"] },
            allowOverlap: { type: "boolean" },
            kind: { enum: ["visit", "note", "block"] },
            notePatientId: { type: ["integer", "null"] },
            noSms: { type: "boolean" },
          },
        },
      },
    },
    async (req, reply) => {
      const b = req.body;
      const block = b.kind === "block";
      // A note and a block share what they lack: no patient, no service, no SMS.
      const note = b.kind === "note" || block;
      if (block) {
        if (b.patientId || b.serviceId) return reply.code(400).send({ error: "Blokada nie ma pacjenta ani usługi." });
        if (!b.endsAt) return reply.code(400).send({ error: "Podaj koniec blokady." });
      } else if (note) {
        if (b.patientId || b.serviceId) return reply.code(400).send({ error: "Notatka w grafiku nie ma pacjenta ani usługi." });
        if (!b.notes?.trim()) return reply.code(400).send({ error: "Wpisz treść notatki." });
        if (!b.endsAt) return reply.code(400).send({ error: "Podaj koniec notatki." });
      }
      if (b.notePatientId && b.kind !== "note") {
        return reply.code(400).send({ error: "Pacjenta przy notatce można wskazać tylko w notatce w grafiku." });
      }
      const notePatientId = b.kind === "note" ? await notePatient(b.notePatientId) : null;
      let endsAt = b.endsAt;
      if (!endsAt) {
        const minutes = await serviceDuration(b.serviceId);
        if (!minutes) return reply.code(400).send({ error: "Podaj koniec wizyty albo usługę z cennika." });
        endsAt = new Date(new Date(b.startsAt).getTime() + minutes * 60_000).toISOString();
      }
      if (new Date(endsAt) <= new Date(b.startsAt)) return reply.code(400).send({ error: "Koniec przed początkiem." });
      const warnings = block
        ? await visitsInBlock(b.staffId, b.siteId, b.startsAt, endsAt)
        : await scheduleWarnings(b.staffId, b.siteId, b.startsAt, endsAt);
      // A note never holds the slot, so it is not checked against the doctor's visits.
      if (!note) await assertNotBlocked(b.staffId, b.siteId, b.startsAt, endsAt);
      if (!b.allowOverlap && !note) await assertFree(b.staffId, b.siteId, b.startsAt, endsAt);
      const { rows } = await db.query<{ id: number }>(
        // No SMS about it for the first SMS_HOLD_MINUTES: a visit booked by mistake can still be deleted quietly.
        `INSERT INTO appointments (site_id, staff_id, patient_id, service_id, title, starts_at, ends_at, notes, source, created_by, overlap_allowed, kind, no_sms,
                                   sms_hold_until, note_patient_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now() + make_interval(mins => ${SMS_HOLD_MINUTES}), $14) RETURNING id`,
        [
          b.siteId,
          b.staffId,
          note ? null : (b.patientId ?? null),
          note ? null : (b.serviceId ?? null),
          note ? null : (b.title ?? null),
          b.startsAt,
          endsAt,
          block ? b.notes?.trim() || null : note ? b.notes!.trim() : (b.notes ?? null),
          b.source ?? "desk",
          req.user!.id,
          !note && b.allowOverlap === true,
          block ? "block" : note ? "note" : "visit",
          !note && b.noSms === true,
          notePatientId,
        ],
      );
      // The note's text is never copied into the change log, as with a visit's notes.
      await audit(db, req.user!.id, "appointment.create", "appointment", rows[0].id, {
        siteId: b.siteId,
        staffId: b.staffId,
        startsAt: b.startsAt,
        endsAt,
        source: b.source ?? "desk",
        ...(note ? { kind: block ? "block" : "note" } : {}),
        ...(notePatientId ? { notePatientId } : {}),
        ...(b.allowOverlap && !note ? { allowOverlap: true } : {}),
        ...(b.noSms && !note ? { noSms: true } : {}),
      });
      return reply.code(201).send({ id: rows[0].id, endsAt, warnings });
    },
  );

  app.patch<{
    Params: { id: number };
    Body: Partial<{ staffId: number; siteId: string; startsAt: string; endsAt: string; status: string; notes: string | null; serviceId: number | null; title: string | null; patientId: number; notifyPatient: boolean; allowOverlap: boolean; noSms: boolean; notePatientId: number | null }>;
  }>(
    "/api/appointments/:id",
    { config: { access: "staff", audited: true },
      preHandler: guard(BOOKING_ROLES),
      schema: {
        params: { type: "object", properties: { id: { type: "integer" } } },
        body: {
          type: "object",
          minProperties: 1,
          properties: {
            staffId: { type: "integer" },
            siteId: { type: "string" },
            startsAt: isoDateTime,
            endsAt: isoDateTime,
            status: { enum: APPOINTMENT_STATUSES },
            notes: { type: ["string", "null"] },
            serviceId: { type: ["integer", "null"] },
            title: { type: ["string", "null"] },
            patientId: { type: "integer" },
            notifyPatient: { type: "boolean" },
            allowOverlap: { type: "boolean" },
            noSms: { type: "boolean" },
            notePatientId: { type: ["integer", "null"] },
          },
        },
      },
    },
    async (req, reply) => {
      const current = (await db.query("SELECT * FROM appointments WHERE id = $1", [req.params.id])).rows[0];
      if (!current) return reply.code(404).send({ error: "Nie ma takiej wizyty." });
      const { notifyPatient, allowOverlap, noSms, notePatientId, ...b } = req.body;
      if ((notifyPatient !== undefined || allowOverlap !== undefined) && noSms === undefined && notePatientId === undefined && !Object.keys(b).length) noFields();
      if (current.status === "deleted") return reply.code(400).send({ error: "Ta wizyta jest w koszu. Najpierw ją przywróć." });
      const block = current.kind === "block";
      const note = current.kind === "note" || block;
      if (notePatientId !== undefined) {
        // The patient a note is about (a remote check-up): picked, changed or taken off. The note stays a note.
        if (current.kind !== "note") return reply.code(400).send({ error: "Pacjenta przy notatce można wskazać tylko w notatce w grafiku." });
        const id = await notePatient(notePatientId);
        if (id !== current.note_patient_id) {
          await db.query("UPDATE appointments SET note_patient_id = $2, updated_at = now() WHERE id = $1", [req.params.id, id]);
          await audit(db, req.user!.id, "appointment.update", "appointment", req.params.id, { fields: ["notePatientId"], notePatientId: id });
        }
        if (noSms === undefined && !Object.keys(b).length) {
          return { ok: true, endsAt: current.ends_at.toISOString(), siteId: current.site_id, warnings: [] };
        }
      }
      if (noSms !== undefined) {
        // "Bez SMS" (confirmed by phone): only a patient's visit has SMS to switch off. Settable at any time.
        if (note || !current.patient_id) return reply.code(400).send({ error: "Ta pozycja nie ma pacjenta, więc nie ma SMS-ów do wyłączenia." });
        if (noSms !== current.no_sms) {
          await db.query("UPDATE appointments SET no_sms = $2, updated_at = now() WHERE id = $1", [req.params.id, noSms]);
          await audit(db, req.user!.id, "appointment.update", "appointment", req.params.id, { fields: ["noSms"], noSms });
        }
        if (!Object.keys(b).length) {
          return { ok: true, endsAt: current.ends_at.toISOString(), siteId: current.site_id, warnings: [] };
        }
      }
      if (note && (b.serviceId || b.title)) return reply.code(400).send({ error: block ? "Blokada nie ma usługi." : "Notatka w grafiku nie ma usługi." });
      // Another patient in the same slot ("zamień pacjenta"): only for a visit that has not been closed yet,
      // since a closed one carries the services and the payment of the patient who came.
      const newPatient = b.patientId !== undefined && b.patientId !== current.patient_id;
      if (b.patientId !== undefined) {
        // A visit from the bot may have no card yet: reception picks or creates it while confirming.
        if (note || (!current.patient_id && current.status !== "tentative")) return reply.code(400).send({ error: "Tu nie ma pacjenta do zamiany." });
        if (newPatient && current.status === "done") {
          return reply.code(400).send({ error: "Wizyta jest zakończona (usługi i płatność są zapisane na tego pacjenta). Pacjenta nie można już zamienić." });
        }
        if (newPatient && !(await db.query("SELECT 1 FROM patients WHERE id = $1", [b.patientId])).rowCount) {
          return reply.code(400).send({ error: "Nie ma takiego pacjenta." });
        }
      }
      if (note && !block && b.notes !== undefined && !b.notes?.trim()) return reply.code(400).send({ error: "Notatka nie może być pusta. Usuń ją, jeśli jest zbędna." });
      // A block's note is optional: emptied, it is simply gone.
      if (block && b.notes !== undefined) b.notes = b.notes?.trim() || null;
      const next = {
        staffId: b.staffId ?? current.staff_id,
        siteId: b.siteId ?? current.site_id,
        startsAt: b.startsAt ?? current.starts_at.toISOString(),
        endsAt: b.endsAt ?? current.ends_at.toISOString(),
        status: b.status ?? current.status,
        notes: b.notes === undefined ? current.notes : b.notes,
        serviceId: b.serviceId === undefined ? current.service_id : b.serviceId,
        title: b.title === undefined ? current.title : b.title,
        patientId: (b.patientId ?? current.patient_id) as number | null,
      };
      // Confirming a visit the bot put in: it needs a patient's card, and the caller's name in the title goes.
      const confirming = current.status === "tentative" && next.status !== "tentative" && LIVE_STATUSES.has(next.status);
      if (confirming && !next.patientId) {
        return reply.code(400).send({ error: "Najpierw wybierz albo załóż kartę pacjenta, potem potwierdź wizytę." });
      }
      if (confirming && b.title === undefined && current.source === "bot" && !current.patient_id) next.title = null;
      // Moving keeps the visit length unless a new end is given.
      if (b.startsAt && !b.endsAt) {
        const length = current.ends_at.getTime() - current.starts_at.getTime();
        next.endsAt = new Date(new Date(b.startsAt).getTime() + length).toISOString();
      }
      if (new Date(next.endsAt) <= new Date(next.startsAt)) return reply.code(400).send({ error: "Koniec przed początkiem." });
      const moved = b.startsAt || b.endsAt || b.staffId || b.siteId;
      // Moved to a time when the doctor works in the other clinic (Turek -> Poddębice): the visit goes with
      // them, unless the clinic was chosen on purpose. Outside the hours it stays where it was, and so it does
      // when the schedule names both clinics then (Higieny on a Friday afternoon).
      if ((b.startsAt || b.staffId) && b.siteId === undefined) {
        const worksAt = await db.query<{ site_id: string }>(
          `SELECT DISTINCT site_id FROM schedules
            WHERE staff_id = $1 AND kind = 'work' AND starts_at <= $2 AND ends_at > $2`,
          [next.staffId, next.startsAt],
        );
        if (worksAt.rows.length === 1) next.siteId = worksAt.rows[0].site_id;
      }
      const warnings = !moved ? []
        : block ? await visitsInBlock(next.staffId, next.siteId, next.startsAt, next.endsAt)
        : await scheduleWarnings(next.staffId, next.siteId, next.startsAt, next.endsAt);
      // A new place (or a cancelled visit brought back) is checked again; moved on purpose onto another visit
      // ("Przenieś jako podwójną") it becomes a double booking. Left where it is, it keeps what it was.
      const revived = !LIVE_STATUSES.has(current.status) && LIVE_STATUSES.has(next.status);
      let overlapAllowed: boolean = current.overlap_allowed;
      if ((moved || revived) && !note) {
        if (LIVE_STATUSES.has(next.status)) await assertNotBlocked(next.staffId, next.siteId, next.startsAt, next.endsAt);
        overlapAllowed = allowOverlap === true;
        if (!overlapAllowed && LIVE_STATUSES.has(next.status)) await assertFree(next.staffId, next.siteId, next.startsAt, next.endsAt, current.id);
      }
      await db.query(
        `UPDATE appointments SET staff_id = $2, site_id = $3, starts_at = $4, ends_at = $5, status = $6, notes = $7,
                service_id = $8, title = $9, overlap_allowed = $10, patient_id = $11, updated_at = now() WHERE id = $1`,
        [req.params.id, next.staffId, next.siteId, next.startsAt, next.endsAt, next.status, next.notes, next.serviceId, next.title, overlapAllowed, next.patientId],
      );
      // The reminder and its answer belonged to the previous patient: the new one gets their own, after the
      // same SMS_HOLD_MINUTES as a new visit (and so does a visit from the bot that reception just confirmed).
      if (newPatient) await db.query("DELETE FROM sms_reminders WHERE appointment_id = $1", [req.params.id]);
      if (newPatient || confirming) {
        await db.query(
          `UPDATE appointments SET sms_hold_until = greatest(sms_hold_until, now() + make_interval(mins => ${SMS_HOLD_MINUTES})) WHERE id = $1`,
          [req.params.id],
        );
      }
      // Old and new value of what really changed, for the visit's history. Notes are only named, never copied.
      const was: typeof next = {
        staffId: current.staff_id,
        siteId: current.site_id,
        startsAt: current.starts_at.toISOString(),
        endsAt: current.ends_at.toISOString(),
        status: current.status,
        notes: current.notes,
        serviceId: current.service_id,
        title: current.title,
        patientId: current.patient_id,
      };
      const changed = (Object.keys(next) as (keyof typeof next)[]).filter(
        (k) => (k === "startsAt" || k === "endsAt" ? new Date(next[k]).getTime() !== new Date(was[k]).getTime() : next[k] !== was[k]),
      );
      // A new time is always logged as the whole term, start and end together.
      if (changed.includes("startsAt") !== changed.includes("endsAt")) changed.push(changed.includes("startsAt") ? "endsAt" : "startsAt");
      const kept = changed.filter((k) => k !== "notes");
      await audit(db, req.user!.id, "appointment.update", "appointment", req.params.id, {
        fields: Object.keys(b),
        status: b.status,
        startsAt: b.startsAt ? next.startsAt : undefined,
        before: Object.fromEntries(kept.map((k) => [k, was[k]])),
        after: Object.fromEntries(kept.map((k) => [k, k === "startsAt" || k === "endsAt" ? new Date(next[k]).toISOString() : next[k]])),
        ...(changed.includes("notes") ? { notesChanged: true } : {}),
        ...(allowOverlap && !current.overlap_allowed ? { allowOverlap: true } : {}),
      });
      if (confirming) await markBooked(db, req.params.id, req.user!.id);
      const sms = !notifyPatient || note ? undefined
        : confirming ? await holdBookedSms(req.user!.id, req.params.id, next.patientId)
        : await notifyMoved(req.user!.id, req.params.id, next.patientId, next);
      return { ok: true, endsAt: next.endsAt, siteId: next.siteId, warnings, ...(sms ? { sms } : {}) };
    },
  );

  // "Usuń": a visit or a note in the calendar goes away. Kept as "deleted" (hidden everywhere, like a visit
  // removed in Versum) so its history stays. A patient's visit goes to "Kosz", where anyone can bring it back.
  // Nothing is ever removed from the database.
  app.delete<{ Params: { id: number } }>(
    "/api/appointments/:id",
    { config: { access: "staff", audited: true },
      preHandler: guard(BOOKING_ROLES),
      schema: { params: { type: "object", properties: { id: { type: "integer" } } } },
    },
    async (req, reply) => {
      const current = (await db.query("SELECT kind, status FROM appointments WHERE id = $1", [req.params.id])).rows[0];
      const missing = current?.kind === "note" ? "Nie ma takiej notatki." : current?.kind === "block" ? "Nie ma takiej blokady." : "Nie ma takiej wizyty.";
      if (!current || current.status === "deleted") return reply.code(404).send({ error: missing });
      await db.query(
        `UPDATE appointments SET status = 'deleted', deleted_at = now(), deleted_by = $2, deleted_from_status = status, updated_at = now()
          WHERE id = $1`,
        [req.params.id, req.user!.id],
      );
      await audit(db, req.user!.id, "appointment.update", "appointment", req.params.id, {
        fields: ["status"],
        status: "deleted",
        before: { status: current.status },
        after: { status: "deleted" },
      });
      return { ok: true };
    },
  );

  // "Kosz": patient visits deleted in Horarium, newest deletion first, for "Przywróć". Visits removed in Versum
  // before the move (no deleted_at) are history, not the bin.
  app.get<{ Querystring: { site?: string } }>(
    "/api/appointments/trash",
    { config: { access: "staff" },
      preHandler: guard(ALL),
      schema: { querystring: { type: "object", properties: { site: { type: "string" } } } },
    },
    async (req) => {
      const site = req.query.site ?? ALL_SITES;
      const { rows } = await db.query(
        `${APPOINTMENT_SELECT.replace("FROM appointments a", "FROM appointments a LEFT JOIN users du ON du.id = a.deleted_by")
          .replace("SELECT a.*,", "SELECT a.*, du.name AS deleted_by_name,")}
          WHERE a.status = 'deleted' AND a.deleted_at IS NOT NULL AND a.kind = 'visit'
            AND ($1 = '${ALL_SITES}' OR a.site_id = $1) AND a.deleted_at > now() - interval '${TRASH_DAYS} days'
          ORDER BY a.deleted_at DESC
          LIMIT 300`,
        [site],
      );
      return rows.map((r) => ({
        ...appointmentRow(r),
        deletedAt: r.deleted_at.toISOString(),
        deletedBy: r.deleted_by_name ?? null,
        deletedFromStatus: r.deleted_from_status ?? "booked",
      }));
    },
  );

  // "Przywróć": back as it was before deletion. The slot is checked again; on a clash the visit can come back
  // as a double booking (allowOverlap), as when moving one.
  app.post<{ Params: { id: number }; Body: { allowOverlap?: boolean } }>(
    "/api/appointments/:id/restore",
    { config: { access: "staff", audited: true },
      preHandler: guard(BOOKING_ROLES),
      schema: {
        params: { type: "object", properties: { id: { type: "integer" } } },
        body: { type: ["object", "null"], properties: { allowOverlap: { type: "boolean" } } },
      },
    },
    async (req, reply) => {
      const current = (await db.query("SELECT * FROM appointments WHERE id = $1", [req.params.id])).rows[0];
      if (!current || current.status !== "deleted" || !current.deleted_at) return reply.code(404).send({ error: "Tej wizyty nie ma w koszu." });
      const status: string = [...APPOINTMENT_STATUSES, "tentative"].includes(current.deleted_from_status) ? current.deleted_from_status : "booked";
      const allowOverlap = req.body?.allowOverlap === true;
      if (LIVE_STATUSES.has(status) && current.kind === "visit") await assertNotBlocked(current.staff_id, current.site_id, current.starts_at.toISOString(), current.ends_at.toISOString());
      if (LIVE_STATUSES.has(status) && current.kind === "visit" && !allowOverlap) {
        await assertFree(current.staff_id, current.site_id, current.starts_at.toISOString(), current.ends_at.toISOString(), current.id);
      }
      await db.query(
        `UPDATE appointments SET status = $2, overlap_allowed = overlap_allowed OR $3,
                deleted_at = NULL, deleted_by = NULL, deleted_from_status = NULL, updated_at = now()
          WHERE id = $1`,
        [req.params.id, status, allowOverlap],
      );
      await audit(db, req.user!.id, "appointment.update", "appointment", req.params.id, {
        fields: ["status"],
        status,
        before: { status: "deleted" },
        after: { status },
        restored: true,
        ...(allowOverlap ? { allowOverlap: true } : {}),
      });
      return { ok: true, status };
    },
  );

  // The description of the visit ("opis"): written by anyone, as the clinic asked.
  // The change log keeps only that it changed, never the medical text.
  app.put<{ Params: { id: number }; Body: { text: string | null } }>(
    "/api/appointments/:id/treatment",
    { config: { access: "staff", audited: true },
      preHandler: guard(ALL),
      schema: {
        params: { type: "object", properties: { id: { type: "integer" } } },
        body: { type: "object", required: ["text"], properties: { text: { type: ["string", "null"], maxLength: 20000 } } },
      },
    },
    async (req, reply) => {
      const text = req.body.text?.trim() || null;
      const { rowCount } = await db.query(
        "UPDATE appointments SET treatment_notes = $2, updated_at = now() WHERE id = $1",
        [req.params.id, text],
      );
      if (!rowCount) return reply.code(404).send({ error: "Nie ma takiej wizyty." });
      await audit(db, req.user!.id, "appointment.update", "appointment", req.params.id, { fields: ["treatmentNotes"] });
      return { ok: true };
    },
  );

  return app;
}
