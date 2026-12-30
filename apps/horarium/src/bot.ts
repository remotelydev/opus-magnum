// The reception bot (Recepcja AI, apps/reception-api) on the clinic server: it asks Horarium for free times
// and leaves its requests here. A booking at a free time the caller agreed to also puts a "tentative" visit in
// the calendar (dashed, "do potwierdzenia"), which reception confirms or cancels from the visit's panel. Every
// request lands on reception's "Od bota" list.
//
// The bot's routes (/api/bot/*) need BOT_API_KEY in the x-bot-key header and are refused through the
// Cloudflare Tunnel (deploy/caddy/Caddyfile.tunnel): the bot runs next to Horarium on the clinic server.
import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import { audit, visitOverlaps, type Db } from "./db.js";
import { normalizePhone } from "./phone.js";
import type { PatientTexts } from "./patient-texts.js";
import type { Push } from "./push.js";
import { cancelledText, loadSmsTexts } from "./reminders.js";
import { startCallCheck, type CallAsk } from "./call-checks.js";
import { CLINIC_TZ, deskState } from "./settings.js";
import type { SendSms } from "./sms.js";

const MINUTE = 60_000;
const STEP_MINUTES = 15;
/** How far ahead the bot looks for a free time (hygiene is booked further out). */
const HORIZON_DAYS = { wizyta: 28, higienizacja: 56, specjalistyczna: 56 } as const;
/** No time sooner than this after the call: reception has to see the request first. */
export const LEAD_MINUTES = 120;
/** Working days (Monday to Friday, not a public holiday) left free between the call and the first time offered. */
export const BUFFER_WORKDAYS = 1;
/**
 * wizyta: an ordinary visit at a dentist; higienizacja: hygiene; specjalistyczna: a visit in a doctor's field
 * (implants, orthodontics, ...), only with someone who has specialties entered on "Pracownicy". A doctor marked
 * "tylko wizyty specjalistyczne" is offered only for the last kind.
 */
export const VISIT_KINDS = ["wizyta", "higienizacja", "specjalistyczna"] as const;
export type VisitKind = (typeof VISIT_KINDS)[number];
/** Length of a visit the bot books, until a service is chosen at the desk. */
export const DEFAULT_MINUTES: Record<VisitKind, number> = { wizyta: 30, higienizacja: 60, specjalistyczna: 30 };
export const DAY_PARTS = ["rano", "poludnie", "popoludnie"] as const;
export type DayPart = (typeof DAY_PARTS)[number];
/** Start and end hour of each part of the day; the whole visit must fit in it. */
const DAY_PART_HOURS: Record<DayPart, [number, number]> = { rano: [0, 12], poludnie: [11, 15], popoludnie: [14, 24] };
export const CATEGORIES = ["book", "callback", "other"] as const;
export type Category = (typeof CATEGORIES)[number];
export const PREFERRED_MAX = 80;
export const NAME_MAX = 80;
/** Handled requests stay on the list this long. */
const HANDLED_DAYS = 30;

/** The note on a tentative visit the bot books. */
const BOT_NOTES: Record<VisitKind, string> = {
  wizyta: "Zgłoszenie od bota",
  higienizacja: "Higienizacja (zgłoszenie od bota)",
  specjalistyczna: "Konsultacja specjalistyczna (zgłoszenie od bota)",
};

export interface Window {
  staffId: number;
  start: number;
  end: number;
}

export interface Busy {
  staffId: number;
  start: number;
  end: number;
}

export interface Slot {
  staffId: number;
  start: number;
  end: number;
}

const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: CLINIC_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function clinicParts(ms: number) {
  const p = Object.fromEntries(clock.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, day: p.day, month: p.month, hour: Number(p.hour), minute: Number(p.minute) };
}

/** Easter Sunday of a year (Gregorian, anonymous algorithm), as [month, day]. */
function easter(year: number): [number, number] {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return [month, ((h + l - 7 * m + 114) % 31) + 1];
}

/** Polish public holidays (days off by law) of a year, as ISO dates. Wigilia is a day off since 2025. */
export function polishHolidays(year: number): Set<string> {
  const iso = (m: number, d: number) => `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const fixed: [number, number][] = [[1, 1], [1, 6], [5, 1], [5, 3], [8, 15], [11, 1], [11, 11], [12, 25], [12, 26]];
  if (year >= 2025) fixed.push([12, 24]);
  const days = new Set(fixed.map(([m, d]) => iso(m, d)));
  const [em, ed] = easter(year);
  const sunday = Date.UTC(year, em - 1, ed);
  for (const offset of [0, 1, 49, 60]) {
    const t = new Date(sunday + offset * 86_400_000);
    days.add(iso(t.getUTCMonth() + 1, t.getUTCDate()));
  }
  return days;
}

/**
 * The first day the bot may book, as an ISO date in the clinic: one working day (Monday to Friday, not a public
 * holiday) is left free after the day of the call. Monday gives Wednesday, Thursday gives Monday, Friday to
 * Sunday give Tuesday.
 */
export function firstBookableDate(now: number): string {
  const today = clinicParts(now).date;
  let t = Date.parse(`${today}T12:00:00Z`);
  let left = BUFFER_WORKDAYS + 1;
  for (;;) {
    t += 86_400_000;
    const d = new Date(t);
    const date = d.toISOString().slice(0, 10);
    const weekday = d.getUTCDay();
    if (weekday === 0 || weekday === 6 || polishHolidays(d.getUTCFullYear()).has(date)) continue;
    if (--left === 0) return date;
  }
}

const weekdayFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: CLINIC_TZ, weekday: "long" });

/** What the bot says: "wtorek 08.12 10:30". */
export function slotLabel(ms: number): string {
  const p = clinicParts(ms);
  return `${weekdayFmt.format(new Date(ms))} ${p.day}.${p.month} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

/** The name the bot says aloud: "lek. dent. Anna Nowak" becomes "Anna Nowak". */
export function spokenName(name: string): string {
  return name.replace(/^((lek\.|dr|hig\.|n\.|med\.|stom\.|dent\.)\s*)+/i, "").trim() || name;
}

function inDayPart(start: number, end: number, part: DayPart): boolean {
  const [from, to] = DAY_PART_HOURS[part];
  const s = clinicParts(start);
  const minutes = s.hour * 60 + s.minute;
  return minutes >= from * 60 && minutes + (end - start) / MINUTE <= to * 60;
}

/**
 * The first free time of each window (a person's working block on one day), on a 15-minute grid from the
 * window's start, not before `earliest`, clear of every busy period of that person, inside `part` of the day
 * when given. Earliest first, at most `limit`.
 */
export function freeSlots(
  windows: Window[],
  busy: Busy[],
  opts: { minutes: number; earliest: number; part?: DayPart; limit: number },
): Slot[] {
  const length = opts.minutes * MINUTE;
  const step = STEP_MINUTES * MINUTE;
  const found: Slot[] = [];
  for (const w of windows) {
    const taken = busy.filter((b) => b.staffId === w.staffId && b.start < w.end && b.end > w.start);
    let start = w.start < opts.earliest ? w.start + Math.ceil((opts.earliest - w.start) / step) * step : w.start;
    for (; start + length <= w.end; start += step) {
      const end = start + length;
      if (taken.some((b) => b.start < end && start < b.end)) continue;
      if (opts.part && !inDayPart(start, end, opts.part)) continue;
      found.push({ staffId: w.staffId, start, end });
      break;
    }
  }
  return found.sort((a, b) => a.start - b.start || a.staffId - b.staffId).slice(0, opts.limit);
}

export function botKeyFromEnv(env: NodeJS.ProcessEnv): string | null {
  const key = env.BOT_API_KEY?.trim();
  return key && key.length >= 16 ? key : null;
}

export function sameSecret(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

interface StaffPick {
  id: number;
  name: string;
  calendar: boolean;
  specialties: string | null;
}

/**
 * Who the bot may offer at a site for this kind of visit: ticked "bot proponuje" on "Pracownicy", active. Nobody
 * marked "tylko wizyty specjalistyczne" is proposed for an ordinary visit; only people with specialties for a
 * specialist one. `booking`: the caller already picked a time, and that split is not checked again: Horarium
 * takes the booking, only the bot must not propose such a doctor (Bartosz, 30.12).
 */
async function offeredStaff(db: Db, site: string, kind: VisitKind, staffId?: number, booking = false): Promise<StaffPick[]> {
  const { rows } = await db.query(
    `SELECT st.id, st.name, st.kind = 'calendar' AS calendar, st.specialties
       FROM staff st JOIN staff_sites ss ON ss.staff_id = st.id AND ss.site_id = $1
      WHERE st.active AND st.bot_offers AND ($3::int IS NULL OR st.id = $3)
        AND CASE WHEN $2 = 'higienizacja'
                 THEN st.kind = 'calendar' OR coalesce(st.title, '') ILIKE 'higien%' OR st.name ILIKE 'hig.%'
                 ELSE st.kind = 'person' AND coalesce(st.title, '') NOT ILIKE 'higien%' AND st.name NOT ILIKE 'hig.%'
                      AND ($4 OR CASE WHEN $2 = 'specjalistyczna' THEN coalesce(st.specialties, '') <> '' ELSE NOT st.bot_specialist_only END)
             END
      ORDER BY st.sort_order, st.name`,
    [site, kind, staffId ?? null, booking],
  );
  return rows;
}

/**
 * Working blocks of these people at the site in [from, to), minus nothing yet; a chair ("Higienizacja", a
 * calendar column) without a weekly pattern and with no working block that day works the site's opening hours. Nobody is offered on a
 * closed day: a Polish public holiday (unless hours are entered for it) or a day entered as closed.
 */
async function workWindows(db: Db, site: string, staff: StaffPick[], from: number, to: number): Promise<Window[]> {
  if (!staff.length) return [];
  const ids = staff.map((s) => s.id);
  // A chair with its own weekly pattern (Higieny) works only its schedule; one without falls back to opening hours.
  const patterned = new Set(
    (
      await db.query<{ staff_id: number }>("SELECT DISTINCT staff_id FROM work_patterns WHERE staff_id = ANY($1)", [
        staff.filter((s) => s.calendar).map((s) => s.id),
      ])
    ).rows.map((r) => r.staff_id),
  );
  const calendars = staff.filter((s) => s.calendar && !patterned.has(s.id)).map((s) => s.id);
  const [work, open] = await Promise.all([
    db.query<{ staff_id: number; starts_at: Date; ends_at: Date }>(
      `SELECT staff_id, starts_at, ends_at FROM schedules
        WHERE kind = 'work' AND site_id = $1 AND staff_id = ANY($2) AND starts_at < $4 AND ends_at > $3`,
      // From a day earlier: a chair's block that ended this morning still means it has its own hours today.
      [site, ids, new Date(from - 24 * 60 * MINUTE), new Date(to)],
    ),
    calendars.length
      ? db.query<{ starts_at: Date; ends_at: Date }>(
          `SELECT (d::date + coalesce(e.opens, h.opens)) AT TIME ZONE '${CLINIC_TZ}' AS starts_at,
                  (d::date + coalesce(e.closes, h.closes)) AT TIME ZONE '${CLINIC_TZ}' AS ends_at
             FROM generate_series(($2::timestamptz AT TIME ZONE '${CLINIC_TZ}')::date,
                                  ($3::timestamptz AT TIME ZONE '${CLINIC_TZ}')::date, interval '1 day') d
             LEFT JOIN opening_exceptions e ON e.site_id = $1 AND e.day = d::date
             LEFT JOIN opening_hours h ON h.site_id = $1 AND h.weekday = extract(isodow FROM d)
            WHERE CASE WHEN e.day IS NOT NULL THEN e.opens IS NOT NULL ELSE h.opens IS NOT NULL END`,
          [site, new Date(from), new Date(to)],
        )
      : Promise.resolve({ rows: [] as { starts_at: Date; ends_at: Date }[] }),
  ]);
  // Closed days: a public holiday, unless the site has hours entered for it, or a day entered as closed.
  // A working block left on such a day (a generated schedule) is not offered.
  const exceptions = await db.query<{ day: string; open: boolean }>(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, opens IS NOT NULL AS open FROM opening_exceptions
      WHERE site_id = $1 AND day BETWEEN ($2::timestamptz AT TIME ZONE '${CLINIC_TZ}')::date - 1
                                     AND ($3::timestamptz AT TIME ZONE '${CLINIC_TZ}')::date`,
    [site, new Date(from), new Date(to)],
  );
  const entered = new Map(exceptions.rows.map((r) => [r.day, r.open]));
  const holidays = new Map<number, Set<string>>();
  const closed = (ms: number) => {
    const date = clinicParts(ms).date;
    if (entered.has(date)) return !entered.get(date);
    const year = Number(date.slice(0, 4));
    if (!holidays.has(year)) holidays.set(year, polishHolidays(year));
    return holidays.get(year)!.has(date);
  };
  const windows: Window[] = work.rows
    .map((r) => ({ staffId: r.staff_id, start: r.starts_at.getTime(), end: r.ends_at.getTime() }))
    .filter((w) => !closed(w.start));
  for (const id of calendars) {
    const ownDays = new Set(windows.filter((w) => w.staffId === id).map((w) => clinicParts(w.start).date));
    for (const r of open.rows) {
      const start = r.starts_at.getTime();
      if (!ownDays.has(clinicParts(start).date) && !closed(start)) windows.push({ staffId: id, start, end: r.ends_at.getTime() });
    }
  }
  return windows.filter((w) => w.end > from && w.start < to).sort((a, b) => a.start - b.start);
}

/** Live visits (tentative ones too), blocks ("Blokada") and absences of these people: times the bot must not offer. */
async function busyPeriods(db: Db, site: string, ids: number[], from: number, to: number): Promise<Busy[]> {
  if (!ids.length) return [];
  // A chair (calendar column, Higieny) is busy only with visits in this clinic: the other clinic has its own.
  const { rows } = await db.query<{ staff_id: number; starts_at: Date; ends_at: Date }>(
    `SELECT a.staff_id, a.starts_at, a.ends_at FROM appointments a JOIN staff st ON st.id = a.staff_id
      WHERE a.staff_id = ANY($1) AND a.kind IN ('visit', 'block') AND a.status NOT IN ('cancelled', 'no_show', 'deleted')
        AND ${visitOverlaps("$2", "$3")} AND (st.kind <> 'calendar' OR a.site_id = $4)
     UNION ALL
     SELECT staff_id, starts_at, ends_at FROM schedules
      WHERE staff_id = ANY($1) AND kind = 'absence' AND starts_at < $3 AND ends_at > $2`,
    [ids, new Date(from), new Date(to), site],
  );
  return rows.map((r) => ({ staffId: r.staff_id, start: r.starts_at.getTime(), end: r.ends_at.getTime() }));
}

/** Midnight in the clinic at the start of an ISO date. */
async function clinicMidnight(db: Db, date: string, time = "00:00"): Promise<number> {
  const { rows } = await db.query<{ at: Date }>(`SELECT ($1::date + $2::time) AT TIME ZONE '${CLINIC_TZ}' AS at`, [date, time]);
  return rows[0].at.getTime();
}

export interface FreeSlotQuery {
  site: string;
  kind?: VisitKind;
  part?: DayPart;
  from?: string;
  /** With `from`: nothing earlier than this clock time that day, so "5 stycznia o 13" finds 13:00 even if 9:15 is free too. */
  time?: string;
  staffId?: number;
  minutes?: number;
  limit?: number;
}

export async function findFreeSlots(db: Db, q: FreeSlotQuery, now = Date.now()) {
  const kind = q.kind ?? "wizyta";
  const minutes = q.minutes ?? DEFAULT_MINUTES[kind];
  const earliest = Math.max(
    now + LEAD_MINUTES * MINUTE,
    await clinicMidnight(db, firstBookableDate(now)),
    q.from ? await clinicMidnight(db, q.from, q.time) : 0,
  );
  const until = earliest + HORIZON_DAYS[kind] * 24 * 60 * MINUTE;
  const staff = await offeredStaff(db, q.site, kind, q.staffId);
  const ids = staff.map((s) => s.id);
  const [windows, busy] = await Promise.all([workWindows(db, q.site, staff, earliest, until), busyPeriods(db, q.site, ids, earliest, until)]);
  const byId = new Map(staff.map((s) => [s.id, s]));
  return freeSlots(windows, busy, { minutes, earliest, part: q.part, limit: q.limit ?? 3 }).map((s) => ({
    start: new Date(s.start).toISOString(),
    end: new Date(s.end).toISOString(),
    label: slotLabel(s.start),
    staffId: s.staffId,
    staff: kind === "higienizacja" && byId.get(s.staffId)!.calendar ? "higienistka" : spokenName(byId.get(s.staffId)!.name),
  }));
}

/**
 * Everyone at the site with specialties entered, so the bot can say who does implants or orthodontics. staffId
 * only for those it may offer (then with kind "specjalistyczna"); for the others reception arranges the time.
 * onlySpecialist: the bot never books them for an ordinary visit.
 */
async function siteSpecialists(db: Db, site: string) {
  const { rows } = await db.query<{ id: number; name: string; specialties: string; bot_offers: boolean; bot_specialist_only: boolean }>(
    `SELECT st.id, st.name, st.specialties, st.bot_offers, st.bot_specialist_only
       FROM staff st JOIN staff_sites ss ON ss.staff_id = st.id AND ss.site_id = $1
      WHERE st.active AND st.kind = 'person' AND coalesce(st.specialties, '') <> ''
      ORDER BY st.sort_order, st.name`,
    [site],
  );
  return rows.map((r) => ({
    name: spokenName(r.name),
    specialties: r.specialties,
    ...(r.bot_offers ? { staffId: r.id } : {}),
    ...(r.bot_specialist_only ? { onlySpecialist: true } : {}),
  }));
}

/** Whether the bot may still book this person at this time: offered by the bot, at work then, nothing else there. */
async function stillFree(db: Db, site: string, kind: VisitKind, staffId: number, start: number, end: number): Promise<boolean> {
  const staff = await offeredStaff(db, site, kind, staffId, true);
  if (!staff.length) return false;
  const day = 24 * 60 * MINUTE;
  const windows = await workWindows(db, site, staff, start - day, end + day);
  if (!windows.some((w) => w.start <= start && end <= w.end)) return false;
  const busy = await busyPeriods(db, site, [staffId], start, end);
  return !busy.some((b) => b.start < end && start < b.end);
}

interface RequestBody {
  site: string;
  category: Category;
  name: string;
  phone: string;
  returning?: boolean | null;
  urgent?: boolean;
  preferred?: string | null;
  start?: string;
  staffId?: number;
  kind?: VisitKind;
  minutes?: number;
  callId?: string;
}

function oneLine(text: string | null | undefined, max: number): string | null {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, max) : null;
}

export interface BotOptions {
  key: string | null;
  desk: preHandlerAsyncHookHandler;
  /** The clinic's SMS gateway: a visit cancelled by phone is confirmed by SMS, so the number's owner knows. */
  sendSms?: SendSms;
  patientTexts?: PatientTexts;
  /** The visit's doctor gets a notification on their phone when the bot proposes a visit. */
  push?: Push;
}

export function registerBot(app: FastifyInstance, db: Db, opts: BotOptions) {
  /** The bot's own check: the shared key, and Horarium configured for it at all. */
  const botOnly = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (!opts.key) {
      reply.code(503).send({ error: "BOT_API_KEY is not set on this server." });
      return false;
    }
    if (!sameSecret(req.headers["x-bot-key"], opts.key)) {
      reply.code(401).send({ error: "invalid bot key" });
      return false;
    }
    return true;
  };

  // --- for the bot ---------------------------------------------------------------------------
  app.get<{ Querystring: { site: string; kind?: VisitKind; part?: DayPart; from?: string; time?: string; staffId?: number; minutes?: number; limit?: number } }>(
    "/api/bot/free-slots",
    {
      config: { access: "credentials" },
      schema: {
        querystring: {
          type: "object",
          required: ["site"],
          properties: {
            site: { type: "string" },
            kind: { enum: VISIT_KINDS },
            part: { enum: DAY_PARTS },
            from: { type: "string", format: "date" },
            time: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" },
            staffId: { type: "integer" },
            minutes: { type: "integer", minimum: 5, maximum: 240 },
            limit: { type: "integer", minimum: 1, maximum: 10 },
          },
        },
      },
    },
    async (req, reply) => {
      if (!botOnly(req, reply)) return reply;
      const site = (await db.query("SELECT name FROM sites WHERE id = $1", [req.query.site])).rows[0];
      if (!site) return reply.code(404).send({ error: "unknown site" });
      const kind = req.query.kind ?? "wizyta";
      const [slots, people, specialists] = await Promise.all([
        findFreeSlots(db, req.query),
        offeredStaff(db, req.query.site, kind),
        siteSpecialists(db, req.query.site),
      ]);
      // Everyone the bot may offer here, so it can ask for a named doctor instead of guessing from the slots.
      const staff = people.map((p) => ({
        staffId: p.id,
        name: kind === "higienizacja" && p.calendar ? "higienistka" : spokenName(p.name),
        ...(p.specialties ? { specialties: p.specialties } : {}),
      }));
      return { site: site.name, slots, staff, specialists, stale: false };
    },
  );

  app.post<{ Body: RequestBody }>(
    "/api/bot/requests",
    {
      config: { access: "credentials", audited: true },
      schema: {
        body: {
          type: "object",
          required: ["site", "category", "name", "phone"],
          properties: {
            site: { type: "string" },
            category: { enum: CATEGORIES },
            name: { type: "string", minLength: 1, maxLength: 200 },
            phone: { type: "string", minLength: 3, maxLength: 40 },
            returning: { type: ["boolean", "null"] },
            urgent: { type: "boolean" },
            preferred: { type: ["string", "null"], maxLength: 200 },
            start: { type: "string", format: "date-time" },
            staffId: { type: "integer" },
            kind: { enum: VISIT_KINDS },
            minutes: { type: "integer", minimum: 5, maximum: 240 },
            callId: { type: "string", maxLength: 120 },
          },
        },
      },
    },
    async (req, reply) => {
      if (!botOnly(req, reply)) return reply;
      const b = req.body;
      const phone = normalizePhone(b.phone);
      if (!phone) return reply.code(400).send({ error: "invalid_phone" });
      const name = oneLine(b.name, NAME_MAX);
      if (!name) return reply.code(400).send({ error: "invalid_name" });
      if (!(await db.query("SELECT 1 FROM sites WHERE id = $1", [b.site])).rowCount) return reply.code(404).send({ error: "unknown site" });
      // The caller's card, when exactly one card has this number (a family sharing a phone: reception picks).
      const cards = await db.query<{ id: number }>("SELECT id FROM patients WHERE phone = $1 AND merged_into_id IS NULL LIMIT 2", [phone]);
      const patientId = cards.rows.length === 1 ? cards.rows[0].id : null;

      let appointmentId: number | null = null;
      let slotTaken = false;
      if (b.category === "book" && b.start && b.staffId) {
        const kind = b.kind ?? "wizyta";
        const start = Date.parse(b.start);
        const end = start + (b.minutes ?? DEFAULT_MINUTES[kind]) * MINUTE;
        const bookable = start >= (await clinicMidnight(db, firstBookableDate(Date.now())));
        if (bookable && (await stillFree(db, b.site, kind, b.staffId, start, end))) {
          try {
            const { rows } = await db.query<{ id: number }>(
              `INSERT INTO appointments (site_id, staff_id, patient_id, title, starts_at, ends_at, status, source, notes)
               VALUES ($1, $2, $3, $4, $5, $6, 'tentative', 'bot', $7) RETURNING id`,
              [b.site, b.staffId, patientId, patientId ? null : `${name}, ${phone}`, new Date(start), new Date(end), BOT_NOTES[kind]],
            );
            appointmentId = rows[0].id;
            await audit(db, null, "appointment.create", "appointment", appointmentId, {
              siteId: b.site,
              staffId: b.staffId,
              startsAt: new Date(start).toISOString(),
              endsAt: new Date(end).toISOString(),
              source: "bot",
              status: "tentative",
            });
          } catch (error) {
            // Someone booked it a moment ago: the request still goes to the list, without a visit.
            if ((error as { code?: string }).code !== "23P01") throw error;
            slotTaken = true;
          }
        } else {
          slotTaken = true;
        }
      }
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO bot_requests (site_id, category, urgent, returning_patient, name, phone, preferred, patient_id, appointment_id, call_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [b.site, b.category, b.urgent === true, b.returning ?? null, name, phone, oneLine(b.preferred, PREFERRED_MAX), patientId, appointmentId, b.callId ?? null],
      );
      // The change log keeps no name or number: they are on the request itself.
      await audit(db, null, "bot_request.create", "bot_request", rows[0].id, {
        siteId: b.site,
        category: b.category,
        urgent: b.urgent === true,
        appointmentId,
        knownPatient: patientId !== null,
      });
      // The doctor's phone, without the caller waiting on it.
      const proposed = appointmentId;
      if (proposed !== null && opts.push) opts.push.later(() => opts.push!.visitProposed(proposed));
      return reply.code(201).send({ ok: true, number: rows[0].id, tentative: appointmentId !== null, slotTaken });
    },
  );

  // The caller's own upcoming visits, found by the number they call from (the bot passes the caller id, not a
  // number the caller says): visits on every card with that number, and the bot's own tentative visits for it.
  app.get<{ Querystring: { phone: string; name: string } }>(
    "/api/bot/visits",
    {
      config: { access: "credentials" },
      schema: {
        querystring: {
          type: "object",
          required: ["phone", "name"],
          properties: { phone: { type: "string", minLength: 3, maxLength: 40 }, name: { type: "string", minLength: 2, maxLength: 200 } },
        },
      },
    },
    async (req, reply) => {
      if (!botOnly(req, reply)) return reply;
      const phone = normalizePhone(req.query.phone);
      if (!phone) return reply.code(400).send({ error: "invalid_phone" });
      return { visits: (await callerVisits(db, phone, req.query.name)).map(visitAnswer) };
    },
  );

  // The caller asked to cancel one of those visits and said yes to the bot's question. It is cancelled at
  // once, and reception gets a note on "Od bota" that the time is free (urgent when the visit is today).
  app.post<{ Params: { id: number }; Body: { phone: string; name: string; callId?: string } }>(
    "/api/bot/visits/:id/cancel",
    {
      config: { access: "credentials", audited: true },
      schema: {
        params: { type: "object", properties: { id: { type: "integer" } } },
        body: {
          type: "object",
          required: ["phone", "name"],
          properties: {
            phone: { type: "string", minLength: 3, maxLength: 40 },
            name: { type: "string", minLength: 2, maxLength: 200 },
            callId: { type: "string", maxLength: 120 },
          },
        },
      },
    },
    async (req, reply) => {
      if (!botOnly(req, reply)) return reply;
      const phone = normalizePhone(req.body.phone);
      if (!phone) return reply.code(400).send({ error: "invalid_phone" });
      const visit = (await callerVisits(db, phone, req.body.name)).find((v) => v.id === req.params.id);
      if (!visit) return reply.code(404).send({ error: "not_callers_visit" });
      const cancelled = await db.query(
        "UPDATE appointments SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status = $2",
        [visit.id, visit.status],
      );
      if (!cancelled.rowCount) return reply.code(409).send({ error: "visit_changed" });
      await audit(db, null, "appointment.update", "appointment", visit.id, {
        fields: ["status"],
        status: "cancelled",
        before: { status: visit.status },
        after: { status: "cancelled" },
        via: "bot",
        why: "patient_call",
      });
      // A tentative visit's own request is done: nothing left for reception to confirm.
      await db.query(
        "UPDATE bot_requests SET handled_at = now(), outcome = 'dismissed' WHERE appointment_id = $1 AND handled_at IS NULL",
        [visit.id],
      );
      const label = `${slotLabel(visit.start)}, ${visit.staff}`;
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO bot_requests (site_id, category, urgent, returning_patient, name, phone, preferred, patient_id, call_id)
         VALUES ($1, 'other', $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [
          visit.siteId,
          visit.start - Date.now() < 24 * 60 * MINUTE,
          visit.patientId !== null ? true : null,
          oneLine(visit.name, NAME_MAX) ?? "Pacjent",
          phone,
          oneLine(`Odwołał(a) wizytę: ${label}`, PREFERRED_MAX),
          visit.patientId,
          req.body.callId ?? null,
        ],
      );
      await audit(db, null, "bot_request.create", "bot_request", rows[0].id, {
        siteId: visit.siteId,
        category: "other",
        cancelledAppointmentId: visit.id,
        knownPatient: visit.patientId !== null,
      });
      // The SMS goes to the number on file (the card's, which is the caller's), so the real owner hears of it
      // at once if someone else cancelled. A failed SMS does not undo the cancellation.
      // "sending": the gateway has not confirmed it yet; the caller on the phone does not wait for that.
      let sms: "sent" | "sending" | "failed" | "off" = "off";
      if (opts.patientTexts) {
        try {
          const sent = await opts.patientTexts.send({
            to: phone,
            text: cancelledText(new Date(visit.start), await loadSmsTexts(db)),
            kind: "cancelled",
            appointmentId: visit.id,
            patientId: visit.patientId,
            stillWanted: async () => {
              const { rows: now } = await db.query<{ status: string }>("SELECT status FROM appointments WHERE id = $1", [visit.id]);
              return ["cancelled", "deleted"].includes(now[0]?.status) ? null : { reason: "wizytę przywrócono przed wysłaniem SMS-a" };
            },
          });
          sms = sent.state;
        } catch {
          sms = "failed";
        }
      }
      return { ok: true, cancelled: visitAnswer(visit), sms };
    },
  );

  // A call that ended before the caller's wish to cancel or move a visit was done (reception-api reads the
  // transcript after the call): an SMS asking about the one visit on the number, else a request for reception.
  app.post<{ Body: { site: string; phone: string; ask: CallAsk; callId?: string } }>(
    "/api/bot/call-check",
    {
      config: { access: "credentials", audited: true },
      schema: {
        body: {
          type: "object",
          required: ["site", "phone", "ask"],
          properties: {
            site: { type: "string" },
            phone: { type: "string", minLength: 3, maxLength: 40 },
            ask: { enum: ["cancel", "move"] },
            callId: { type: "string", maxLength: 120 },
          },
        },
      },
    },
    async (req, reply) => {
      if (!botOnly(req, reply)) return reply;
      const phone = normalizePhone(req.body.phone);
      if (!phone) return reply.code(400).send({ error: "invalid_phone" });
      if (!(await db.query("SELECT 1 FROM sites WHERE id = $1", [req.body.site])).rowCount) return reply.code(404).send({ error: "unknown site" });
      const result = await startCallCheck(db, opts.sendSms, { siteId: req.body.site, phone, ask: req.body.ask, callId: req.body.callId ?? null });
      // The same call sent again (a retried webhook): done already, nothing written.
      if (result.action === "duplicate") return reply.code(409).send({ error: "already_handled" });
      return { ok: true, ...result };
    },
  );

  // The phone (through reception-api): is anyone at this site's reception desk now? See deskState.
  app.get<{ Querystring: { site: string } }>(
    "/api/bot/desk",
    {
      config: { access: "credentials" },
      schema: { querystring: { type: "object", required: ["site"], properties: { site: { type: "string", maxLength: 40 } } } },
    },
    async (req, reply) => {
      if (!botOnly(req, reply)) return reply;
      if (!(await db.query("SELECT 1 FROM sites WHERE id = $1", [req.query.site])).rowCount) return reply.code(404).send({ error: "unknown site" });
      return { state: await deskState(db, req.query.site) };
    },
  );

  // --- for reception -------------------------------------------------------------------------
  const REQUEST_SELECT = `
    SELECT r.*, a.status AS visit_status, a.starts_at AS visit_starts_at, a.staff_id AS visit_staff_id, a.site_id AS visit_site_id,
           st.name AS visit_staff_name, u.name AS handled_by_name,
           CASE WHEN p.id IS NULL THEN NULL ELSE p.first_name || ' ' || p.last_name END AS patient_name
      FROM bot_requests r
      LEFT JOIN appointments a ON a.id = r.appointment_id
      LEFT JOIN staff st ON st.id = a.staff_id
      LEFT JOIN users u ON u.id = r.handled_by
      LEFT JOIN patients p ON p.id = coalesce(a.patient_id, r.patient_id)`;

  const requestRow = (r: Record<string, unknown>) => ({
    id: r.id,
    siteId: r.site_id,
    category: r.category,
    urgent: r.urgent,
    returning: r.returning_patient,
    name: r.name,
    phone: r.phone,
    preferred: r.preferred,
    patientId: r.patient_id,
    patientName: r.patient_name ?? null,
    createdAt: (r.created_at as Date).toISOString(),
    handledAt: r.handled_at ? (r.handled_at as Date).toISOString() : null,
    handledBy: r.handled_by_name ?? null,
    outcome: r.outcome ?? null,
    visit: r.appointment_id
      ? {
          id: r.appointment_id,
          status: r.visit_status,
          startsAt: (r.visit_starts_at as Date).toISOString(),
          staffId: r.visit_staff_id,
          staffName: r.visit_staff_name,
          siteId: r.visit_site_id,
        }
      : null,
  });

  app.get("/api/bot-requests", { config: { access: "staff" }, preHandler: opts.desk }, async () => {
    const { rows } = await db.query(
      `${REQUEST_SELECT}
        WHERE r.handled_at IS NULL OR r.handled_at > now() - interval '${HANDLED_DAYS} days'
        ORDER BY r.handled_at IS NOT NULL, r.urgent DESC, r.created_at DESC`,
    );
    const all = rows.map(requestRow);
    return { open: all.filter((r) => !r.handledAt), handled: all.filter((r) => r.handledAt) };
  });

  app.get("/api/bot-requests/count", { config: { access: "staff" }, preHandler: opts.desk }, async () => {
    const { rows } = await db.query<{ open: number; urgent: number }>(
      "SELECT count(*)::int AS open, count(*) FILTER (WHERE urgent)::int AS urgent FROM bot_requests WHERE handled_at IS NULL",
    );
    return rows[0];
  });

  // "Załatwione" (reception called back, or booked it some other way) or "Odrzuć" (not needed). Dismissing a
  // request also cancels its visit if it is still waiting for confirmation, so the slot is free again.
  app.post<{ Params: { id: number }; Body: { outcome: "called" | "dismissed" | "open" } }>(
    "/api/bot-requests/:id/handle",
    {
      config: { access: "staff", audited: true },
      preHandler: opts.desk,
      schema: {
        params: { type: "object", properties: { id: { type: "integer" } } },
        body: { type: "object", required: ["outcome"], properties: { outcome: { enum: ["called", "dismissed", "open"] } } },
      },
    },
    async (req, reply) => {
      const current = (await db.query("SELECT * FROM bot_requests WHERE id = $1", [req.params.id])).rows[0];
      if (!current) return reply.code(404).send({ error: "Nie ma takiego zgłoszenia." });
      const userId = req.user!.id;
      if (req.body.outcome === "open") {
        await db.query("UPDATE bot_requests SET handled_at = NULL, handled_by = NULL, outcome = NULL WHERE id = $1", [req.params.id]);
        await audit(db, userId, "bot_request.reopen", "bot_request", req.params.id);
        return { ok: true };
      }
      await db.query("UPDATE bot_requests SET handled_at = now(), handled_by = $2, outcome = $3 WHERE id = $1", [req.params.id, userId, req.body.outcome]);
      await audit(db, userId, "bot_request.handle", "bot_request", req.params.id, { outcome: req.body.outcome });
      if (req.body.outcome === "dismissed" && current.appointment_id) {
        const cancelled = await db.query(
          "UPDATE appointments SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status = 'tentative'",
          [current.appointment_id],
        );
        if (cancelled.rowCount) {
          await audit(db, userId, "appointment.update", "appointment", current.appointment_id, {
            fields: ["status"],
            status: "cancelled",
            before: { status: "tentative" },
            after: { status: "cancelled" },
          });
        }
      }
      return { ok: true };
    },
  );
}

export interface CallerVisit {
  id: number;
  siteId: string;
  site: string;
  start: number;
  status: string;
  staff: string;
  name: string | null;
  firstName: string | null;
  patientId: number | null;
}

/** Lower case, no Polish letters, no punctuation: "Kawłak" and "kawlak" are the same surname. */
function plain(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/ł/g, "l")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 2);
}

/** Whether the surname the caller gave matches the visit's card (or the name on the bot's own booking). */
export function sameSurname(said: string, lastName: string | null, bookedName: string | null): boolean {
  const words = new Set(plain(said));
  // The card's surname, every part of a double one ("Nowak-Kowalska"); else the last word of the booked name.
  const surname = lastName ? plain(lastName) : plain(bookedName ?? "").slice(-1);
  return surname.length > 0 && surname.some((w) => words.has(w));
}

/**
 * Live upcoming visits of a phone number whose surname matches what the caller said: on its cards, or the
 * bot's tentative ones booked for it. Soonest first. Past visits are never shown. The surname keeps someone
 * else holding the phone (or showing its number) from hearing or cancelling the patient's visits.
 */
export async function callerVisits(db: Pick<Db, "query">, phone: string, said: string | null): Promise<CallerVisit[]> {
  const { rows } = await db.query(
    `SELECT a.id, a.site_id, si.name AS site, a.starts_at, a.status, st.name AS staff, st.kind = 'calendar' AS calendar,
            p.id AS patient_id, p.first_name, p.last_name, r.name AS booked_name, coalesce(p.first_name || ' ' || p.last_name, r.name) AS name
       FROM appointments a
       JOIN sites si ON si.id = a.site_id
       JOIN staff st ON st.id = a.staff_id
       LEFT JOIN patients p ON p.id = a.patient_id
       LEFT JOIN LATERAL (SELECT name, phone FROM bot_requests WHERE appointment_id = a.id ORDER BY id DESC LIMIT 1) r ON true
      WHERE a.kind = 'visit' AND a.status IN ('tentative', 'booked', 'confirmed') AND a.starts_at > now()
        AND (p.phone = $1 OR (a.patient_id IS NULL AND r.phone = $1))
      ORDER BY a.starts_at
      LIMIT 10`,
    [phone],
  );
  // No surname (a call that ended before the caller gave one): every visit on the number.
  return rows.filter((r) => said === null || sameSurname(said, r.last_name ?? null, r.booked_name ?? null)).map((r) => ({
    id: r.id,
    siteId: r.site_id,
    site: r.site,
    start: (r.starts_at as Date).getTime(),
    status: r.status,
    staff: r.calendar ? "higienistka" : spokenName(r.staff),
    name: r.name ?? null,
    firstName: r.first_name ?? null,
    patientId: r.patient_id ?? null,
  }));
}

/** What the bot may say about a visit: when, with whom, where, and for whom when a family shares a phone. */
function visitAnswer(v: CallerVisit) {
  return {
    visitId: v.id,
    label: slotLabel(v.start),
    start: new Date(v.start).toISOString(),
    staff: v.staff,
    site: v.site,
    patient: v.firstName,
    tentative: v.status === "tentative",
  };
}

/** A tentative visit confirmed at the desk: its request is done. Called from the visit's PATCH. */
export async function markBooked(db: Db, appointmentId: number, userId: number): Promise<void> {
  const { rows } = await db.query<{ id: number }>(
    "UPDATE bot_requests SET handled_at = now(), handled_by = $2, outcome = 'booked' WHERE appointment_id = $1 AND handled_at IS NULL RETURNING id",
    [appointmentId, userId],
  );
  for (const r of rows) await audit(db, userId, "bot_request.handle", "bot_request", r.id, { outcome: "booked", appointmentId });
}
