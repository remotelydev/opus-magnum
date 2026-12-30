// Fills the database with made-up demo data (no real patients) for development, screenshots and the preview.
//   DATABASE_URL=... pnpm --filter horarium seed:demo
//
// The scale follows the clinic's Versum account (counts only, read in Nov 2026): 26 935 patient cards,
// 24 people on the staff list (22 at Turek, 17 at Poddębice, 15 of them at both) plus the "Higiena"
// calendar, 35 services in 7 categories (15 to 120 min) and about 45 visits a day. Every name, phone
// number and note below is invented; nothing is copied from Versum.
//
// Runs on an empty database. A database this script filled earlier (it has the demo admin) that is still
// smaller than this scale is emptied and filled again. Any other database with patients is left alone.
import { createUser, hashPassword, HIDDEN_REPORTS, type Role } from "../src/auth.js";
import { createPool, migrate, type Db } from "../src/db.js";
import { findFreeSlots } from "../src/bot.js";
import { HYGIENE_PATTERN } from "../src/hygiene-schedule.js";
import { IN_CYCLE, STAFF_PALETTE } from "../src/settings.js";
import { STAGE_CATEGORY, TREATMENT_STAGES } from "../src/services.js";
import { renderSmsText, SMS_TEXT_DEFAULTS, type SmsTextKey } from "../src/sms-texts.js";
import { importVersumExtras } from "../src/versum-extras.js";
import { importVersumPatients } from "../src/versum-patients.js";
import { demoVersumAssets, demoVersumExtras, demoVersumPatients } from "./versum/demo-patients.js";

const DEMO_PASSWORD = process.env.CLINIC_PASSWORD ?? "demo-demo-demo";
const DEMO_ADMIN_NAME = "Administrator (demo)";
const TZ = "Europe/Warsaw";

const SCALE = {
  patients: 26_935,
  visitsPerWeekday: 45, // both sites together, a fully booked week
  visitsPerSaturday: 8,
  daysBack: 90,
  daysAhead: 60,
};

type Site = "turek" | "poddebice";

// Deterministic randomness: the same demo data on every run.
let seed = 20261111;
function rand(): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)];
const chance = (p: number) => rand() < p;
function shuffle<T>(list: T[]): T[] {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// --- staff ---------------------------------------------------------------------------------------------
type Specialty = "general" | "endo" | "ortho" | "surgery" | "prosth" | "perio" | "kids" | "hygiene";
const STAFF: Array<{ name: string; title: string; sites: Site[]; specialty: Specialty; kind?: "calendar" }> = [
  // Turek only
  { name: "lek. dent. Anna Wróblewska", title: "lekarz dentysta", sites: ["turek"], specialty: "general" },
  { name: "lek. dent. Tomasz Gajewski", title: "lekarz dentysta, endodonta", sites: ["turek"], specialty: "endo" },
  { name: "lek. dent. Ewa Kalinowska", title: "lekarz dentysta, ortodonta", sites: ["turek"], specialty: "ortho" },
  { name: "lek. dent. Marcin Sobczak", title: "lekarz dentysta, chirurg", sites: ["turek"], specialty: "surgery" },
  { name: "lek. dent. Julia Pawlak", title: "lekarz dentysta", sites: ["turek"], specialty: "general" },
  { name: "hig. stom. Natalia Michalak", title: "higienistka stomatologiczna", sites: ["turek"], specialty: "hygiene" },
  { name: "lek. dent. Karol Urban", title: "lekarz dentysta, protetyk", sites: ["turek"], specialty: "prosth" },
  // Poddębice only
  { name: "lek. dent. Barbara Jasińska", title: "lekarz dentysta", sites: ["poddebice"], specialty: "general" },
  { name: "hig. stom. Weronika Szulc", title: "higienistka stomatologiczna", sites: ["poddebice"], specialty: "hygiene" },
  // Both sites
  { name: "lek. dent. Piotr Baran", title: "lekarz dentysta, endodonta", sites: ["turek", "poddebice"], specialty: "endo" },
  { name: "lek. dent. Magdalena Czarnecka", title: "lekarz dentysta", sites: ["turek", "poddebice"], specialty: "general" },
  { name: "lek. dent. Łukasz Wysocki", title: "lekarz dentysta, chirurg", sites: ["turek", "poddebice"], specialty: "surgery" },
  { name: "lek. dent. Aleksandra Sikora", title: "lekarz dentysta, ortodonta", sites: ["turek", "poddebice"], specialty: "ortho" },
  { name: "lek. dent. Rafał Kubiak", title: "lekarz dentysta", sites: ["turek", "poddebice"], specialty: "general" },
  { name: "lek. dent. Monika Laskowska", title: "lekarz dentysta, periodontolog", sites: ["turek", "poddebice"], specialty: "perio" },
  { name: "lek. dent. Grzegorz Ostrowski", title: "lekarz dentysta, protetyk", sites: ["turek", "poddebice"], specialty: "prosth" },
  { name: "lek. dent. Karolina Witkowska", title: "lekarz dentysta, stomatologia dziecięca", sites: ["turek", "poddebice"], specialty: "kids" },
  { name: "lek. dent. Adam Walczak", title: "lekarz dentysta", sites: ["turek", "poddebice"], specialty: "general" },
  { name: "lek. dent. Paulina Górecka", title: "lekarz dentysta", sites: ["turek", "poddebice"], specialty: "general" },
  { name: "lek. dent. Daniel Krajewski", title: "lekarz dentysta, implantolog", sites: ["turek", "poddebice"], specialty: "surgery" },
  { name: "hig. stom. Patrycja Kozłowska", title: "higienistka stomatologiczna", sites: ["turek", "poddebice"], specialty: "hygiene" },
  { name: "lek. dent. Izabela Mazurek", title: "lekarz dentysta", sites: ["turek", "poddebice"], specialty: "general" },
  { name: "lek. dent. Sebastian Wieczorek", title: "lekarz dentysta", sites: ["turek", "poddebice"], specialty: "general" },
  { name: "lek. dent. Oliwia Adamczyk", title: "lekarz dentysta, ortodonta", sites: ["turek", "poddebice"], specialty: "ortho" },
  // Shared chair used like a calendar, as "Higiena" is in Versum.
  { name: "Higienizacja", title: "", sites: ["turek", "poddebice"], specialty: "hygiene", kind: "calendar" },
];

const SHIFTS: Record<Site, Array<[string, string]>> = {
  turek: [["08:00", "14:00"], ["14:00", "20:00"], ["08:00", "16:00"], ["12:00", "20:00"]],
  poddebice: [["09:00", "14:00"], ["13:00", "18:00"], ["09:00", "18:00"]],
};

/** Weekly patterns: most people work 1 to 3 days a week, hygienists more; two dentists cover Saturdays in Turek. */
/** 52 weeks before an ISO date: the same weekday, the same week of an every-other-week cycle. */
const yearEarlier = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) - 364 * 86_400_000).toISOString().slice(0, 10);
type PatternRow = { staff: number; weekday: number; site: Site; starts: string; ends: string; everyWeeks?: number; validFrom?: string | null };
function workPatterns(): PatternRow[] {
  const rows: PatternRow[] = [];
  STAFF.forEach((s, i) => {
    if (s.kind === "calendar") {
      // The clinic's real Higieny schedule (December 2026), see scripts/set-hygiene-schedule.ts. The every-other-week
      // ranges start a year earlier, in the same working weeks, so the demo's past has them too.
      for (const r of HYGIENE_PATTERN) rows.push({ staff: i, ...r, validFrom: r.validFrom && yearEarlier(r.validFrom) });
      return;
    }
    const days = s.specialty === "hygiene" ? 4 : 1 + Math.floor(rand() * 3);
    for (const weekday of shuffle([1, 2, 3, 4, 5]).slice(0, days).sort()) {
      const site: Site = s.sites.length === 1 ? s.sites[0] : chance(0.6) ? "turek" : "poddebice";
      const [starts, ends] = pick(SHIFTS[site]);
      rows.push({ staff: i, weekday, site, starts, ends });
    }
  });
  rows.push({ staff: 0, weekday: 6, site: "turek", starts: "09:00", ends: "13:00" });
  rows.push({ staff: 10, weekday: 6, site: "turek", starts: "09:00", ends: "13:00" });
  return rows;
}

// --- services ------------------------------------------------------------------------------------------
type Category = "Diagnostyka" | "Zachowawcza" | "Endodoncja" | "Higienizacja" | "Chirurgia" | "Protetyka" | "Ortodoncja";
// [category, name, minutes, price min, price max, note]
const SERVICES: Array<[Category, string, number, number, number, string | null]> = [
  ["Diagnostyka", "Przegląd i konsultacja", 30, 150, 150, null],
  ["Diagnostyka", "Konsultacja specjalistyczna", 30, 200, 250, null],
  ["Diagnostyka", "Zdjęcie RTG punktowe", 15, 40, 40, "za zdjęcie"],
  ["Diagnostyka", "Zdjęcie pantomograficzne", 15, 120, 120, null],
  ["Diagnostyka", "Plan leczenia kompleksowego", 45, 250, 300, null],
  ["Zachowawcza", "Wypełnienie małe", 30, 250, 300, "za ząb"],
  ["Zachowawcza", "Wypełnienie średnie", 45, 300, 400, "za ząb"],
  ["Zachowawcza", "Wypełnienie duże", 60, 400, 550, "za ząb"],
  ["Zachowawcza", "Odbudowa zęba na wkładzie", 60, 450, 650, "za ząb"],
  ["Zachowawcza", "Lakowanie bruzd", 15, 100, 120, "za ząb"],
  ["Zachowawcza", "Wizyta adaptacyjna dziecka", 30, 100, 100, null],
  ["Endodoncja", "Leczenie kanałowe zęba jednokanałowego", 60, 700, 900, null],
  ["Endodoncja", "Leczenie kanałowe zęba dwukanałowego", 90, 900, 1200, null],
  ["Endodoncja", "Leczenie kanałowe zęba wielokanałowego", 120, 1200, 1800, null],
  ["Endodoncja", "Powtórne leczenie kanałowe", 120, 1400, 2000, null],
  ["Endodoncja", "Opatrunek leczniczy", 30, 150, 200, null],
  ["Higienizacja", "Skaling", 30, 200, 200, null],
  ["Higienizacja", "Piaskowanie", 30, 150, 150, null],
  ["Higienizacja", "Higienizacja pełna", 60, 300, 350, null],
  ["Higienizacja", "Fluoryzacja", 15, 80, 80, null],
  ["Higienizacja", "Wybielanie nakładkowe", 45, 900, 1200, null],
  ["Chirurgia", "Ekstrakcja zęba", 30, 250, 400, null],
  ["Chirurgia", "Ekstrakcja zęba mądrości", 60, 500, 900, null],
  ["Chirurgia", "Wszczepienie implantu", 120, 3500, 4500, null],
  ["Chirurgia", "Nacięcie ropnia", 30, 200, 250, null],
  ["Chirurgia", "Zdjęcie szwów", 15, 50, 50, null],
  ["Protetyka", "Wycisk", 30, 200, 200, null],
  ["Protetyka", "Korona pełnoceramiczna", 60, 1800, 2400, "za ząb"],
  ["Protetyka", "Proteza częściowa", 45, 1500, 2200, null],
  ["Protetyka", "Naprawa protezy", 30, 200, 350, null],
  ["Protetyka", "Licówka porcelanowa", 60, 1600, 2200, "za ząb"],
  ["Ortodoncja", "Konsultacja ortodontyczna", 30, 200, 200, null],
  ["Ortodoncja", "Założenie aparatu stałego", 120, 3000, 4000, "za łuk"],
  ["Ortodoncja", "Wizyta kontrolna z aparatem", 30, 200, 250, null],
  ["Ortodoncja", "Zdjęcie aparatu i retencja", 60, 400, 600, null],
];

const SPECIALTY_CATEGORY: Record<Specialty, Category | null> = {
  general: null,
  endo: "Endodoncja",
  ortho: "Ortodoncja",
  surgery: "Chirurgia",
  prosth: "Protetyka",
  perio: "Higienizacja",
  kids: "Zachowawcza",
  hygiene: "Higienizacja",
};
const GENERAL_MIX: Array<[Category, number]> = [
  ["Diagnostyka", 0.3],
  ["Zachowawcza", 0.5],
  ["Endodoncja", 0.1],
  ["Chirurgia", 0.05],
  ["Protetyka", 0.05],
];

/** Index into SERVICES for a visit with this person, or -1 for "usługa spoza cennika". */
function pickService(specialty: Specialty): number {
  if (specialty !== "hygiene" && chance(0.05)) return -1;
  let category = SPECIALTY_CATEGORY[specialty];
  if (specialty !== "hygiene" && (!category || chance(0.45))) {
    let r = rand();
    category = GENERAL_MIX.find(([, w]) => (r -= w) < 0)?.[0] ?? "Zachowawcza";
  }
  const options = SERVICES.flatMap((s, i) => (s[0] === category ? [i] : []));
  // The first services of a category are the everyday ones: make them more likely.
  return options[Math.floor(rand() * rand() * options.length)];
}

// --- patients ------------------------------------------------------------------------------------------
const FEMALE = ["Anna", "Maria", "Katarzyna", "Małgorzata", "Agnieszka", "Barbara", "Ewa", "Krystyna", "Elżbieta",
  "Zofia", "Joanna", "Magdalena", "Monika", "Teresa", "Danuta", "Natalia", "Aleksandra", "Karolina", "Marta", "Beata",
  "Julia", "Zuzanna", "Hanna", "Lena", "Maja", "Alicja", "Oliwia", "Weronika", "Dorota", "Renata", "Halina", "Iwona"];
const MALE = ["Jan", "Piotr", "Krzysztof", "Andrzej", "Tomasz", "Paweł", "Marcin", "Michał", "Marek", "Grzegorz",
  "Józef", "Łukasz", "Adam", "Zbigniew", "Jerzy", "Tadeusz", "Mateusz", "Dariusz", "Mariusz", "Wojciech", "Ryszard",
  "Jakub", "Kacper", "Szymon", "Antoni", "Filip", "Franciszek", "Stanisław", "Kamil", "Dawid", "Bartłomiej", "Henryk"];
// Surnames ending in -ski/-cki/-dzki change in the feminine; the rest stay the same.
const LAST = ["Nowak", "Kowalski", "Wiśniewski", "Wójcik", "Kowalczyk", "Kamiński", "Lewandowski", "Zieliński",
  "Szymański", "Woźniak", "Dąbrowski", "Kozłowski", "Jankowski", "Mazur", "Kwiatkowski", "Krawczyk", "Piotrowski",
  "Grabowski", "Nowakowski", "Pawłowski", "Michalski", "Nowicki", "Adamczyk", "Dudek", "Zając", "Wieczorek",
  "Jabłoński", "Król", "Majewski", "Olszewski", "Jaworski", "Wróbel", "Malinowski", "Pawlak", "Witkowski", "Walczak",
  "Stępień", "Górski", "Rutkowski", "Michalak", "Sikora", "Ostrowski", "Baran", "Duda", "Szewczyk", "Tomaszewski",
  "Pietrzak", "Marciniak", "Wróblewski", "Zalewski", "Jakubowski", "Jasiński", "Zawadzki", "Sadowski", "Bąk",
  "Chmielewski", "Włodarczyk", "Borkowski", "Czarnecki", "Sawicki", "Sokołowski", "Urbański", "Kubiak", "Maciejewski",
  "Szczepański", "Kucharski", "Wilk", "Kalinowski", "Lis", "Mazurek", "Wysocki", "Adamski", "Kaźmierczak", "Wasilewski",
  "Sobczak", "Czerwiński", "Andrzejewski", "Cieślak", "Głowacki", "Zakrzewski", "Kołodziej", "Sikorski", "Krajewski",
  "Gajewski", "Szymczak", "Szulc", "Baranowski", "Laskowski", "Brzeziński", "Makowski", "Ziółkowski", "Przybylski"];
const feminine = (name: string) => name.replace(/(ski|cki|dzki)$/, (m) => `${m.slice(0, -1)}a`);
const FLAGS = ["cukrzyca", "nadciśnienie", "choroby serca", "alergia na penicylinę", "leki przeciwzakrzepowe", "astma", "padaczka"];
const NOTES = ["Preferuje wizyty po 15:00.", "Boi się zabiegów, spokojnie tłumaczyć każdy krok.", "Kontakt przez córkę.",
  "Prosi o SMS zamiast telefonu.", "Przychodzi z dwójką dzieci, umawiać kolejno.", "Pracuje na zmiany, termin potwierdzać dzień wcześniej.",
  "Słabo słyszy, mówić wyraźnie.", "Faktura na firmę."];
// Mobile prefixes; with the multiplier below every patient gets a different number.
const MOBILE = ["50", "51", "53", "57", "60", "66", "69", "72", "78", "79", "88"];
const ascii = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/ł/g, "l");

function patients(today: Date) {
  const cols = {
    first: [] as string[], last: [] as string[], phone: [] as (string | null)[], email: [] as (string | null)[],
    birth: [] as string[], flags: [] as string[], notes: [] as (string | null)[], sms: [] as boolean[], created: [] as string[],
  };
  for (let i = 0; i < SCALE.patients; i++) {
    const female = chance(0.54);
    const first = pick(female ? FEMALE : MALE);
    const lastBase = pick(LAST);
    const last = female ? feminine(lastBase) : lastBase;
    // Ages 3 to 90, most adults between 25 and 65.
    const age = Math.min(90, Math.max(3, Math.round(45 + (rand() + rand() + rand() - 1.5) * 34)));
    const birth = new Date(Date.UTC(today.getUTCFullYear() - age, Math.floor(rand() * 12), 1 + Math.floor(rand() * 28)));
    const flags: string[] = [];
    if (chance(0.12)) flags.push(pick(FLAGS));
    if (chance(0.02)) flags.push(pick(FLAGS));
    if (female && age >= 20 && age <= 42 && chance(0.03)) flags.push("ciąża");
    cols.first.push(first);
    cols.last.push(last);
    cols.phone.push(chance(0.97) ? `+48${MOBILE[i % MOBILE.length]}${String((i * 104_729) % 10_000_000).padStart(7, "0")}` : null);
    cols.email.push(age >= 18 && chance(0.35) ? `${ascii(first)}.${ascii(last)}${i % 100}@example.com` : null);
    cols.birth.push(birth.toISOString().slice(0, 10));
    cols.flags.push([...new Set(flags)].join("|"));
    cols.notes.push(chance(0.03) ? pick(NOTES) : null);
    cols.sms.push(chance(0.88));
    cols.created.push(new Date(today.getTime() - rand() * 12 * 365 * 86_400_000).toISOString());
  }
  return cols;
}

// --- appointments --------------------------------------------------------------------------------------
type Block = { staff: number; site: Site; offset: number; day: string; start: number; end: number };
type Visit = { staff: number; site: Site; day: string; start: number; length: number; service: number; offset: number };

/** Share of a fully booked day that is already booked, by days from today. */
function booked(offset: number): number {
  if (offset <= 7) return 0.97;
  if (offset <= 21) return 0.7;
  if (offset <= 42) return 0.4;
  return 0.15;
}

/** Packs every work block with back-to-back visits, then keeps about as many as the clinic sees in a day. */
function visitsForDay(blocks: Block[], staffIdx: Map<number, number>, weekday: number): Visit[] {
  const candidates: Visit[] = [];
  for (const b of blocks) {
    const specialty = STAFF[staffIdx.get(b.staff)!].specialty;
    let minute = b.start;
    while (true) {
      const service = pickService(specialty);
      const length = service < 0 ? 30 : SERVICES[service][2];
      if (minute + length > b.end) break;
      candidates.push({ staff: b.staff, site: b.site, day: b.day, start: minute, length, service, offset: b.offset });
      minute += length;
    }
  }
  const full = weekday === 6 ? SCALE.visitsPerSaturday : SCALE.visitsPerWeekday;
  const wanted = Math.round(full * booked(blocks[0].offset) * (0.85 + rand() * 0.3));
  return shuffle(candidates).slice(0, wanted);
}

function status(v: Visit, nowMinute: number): string {
  const past = v.offset < 0 || (v.offset === 0 && v.start + v.length <= nowMinute);
  const r = rand();
  if (past) return r < 0.86 ? "done" : r < 0.93 ? "cancelled" : "no_show";
  if (r < 0.06) return "cancelled";
  // Today's patient in the chair or due in the next quarter of an hour has come in: "Obecny".
  if (v.offset === 0 && v.start <= nowMinute + 15) return "arrived";
  return v.offset <= 2 && r < 0.65 ? "confirmed" : "booked";
}

// --- database ------------------------------------------------------------------------------------------
async function insertMany(client: Queryable, sql: string, columns: unknown[][], size = 2000) {
  for (let from = 0; from < columns[0].length; from += size) {
    await client.query(sql, columns.map((c) => c.slice(from, from + size)));
  }
}
type Queryable = Pick<Db, "query">;

/** Empties every table the demo seed fills. Logins and sessions stay, so a signed-in browser stays signed in. */
async function resetDemo(client: Queryable) {
  await client.query(`TRUNCATE bot_requests, treatment_plan_contacts, treatment_plan_items, treatment_plan_stages, treatment_plans, sms_outbox, sms_texts, sms_inbox, sms_reminders, appointment_payments, appointment_services, cash_operations, import_raw, appointments, schedules, work_patterns, staff_sites, patients, services,
                        opening_hours, opening_exceptions, import_refs, audit_log RESTART IDENTITY`);
  await client.query("UPDATE users SET staff_id = NULL");
  await client.query("DELETE FROM staff");
  await client.query("ALTER SEQUENCE staff_id_seq RESTART");
}

/**
 * A dozen made-up cards through the real Versum importer, so the demo shows imported patients (Opis,
 * address, PESEL, consents, referrals). Added once, also to a demo database filled before the importer.
 */
async function addVersumDemo(db: Db) {
  const done = await db.query("SELECT 1 FROM import_refs WHERE source = 'versum' AND entity = 'patient' LIMIT 1");
  if (done.rowCount) return addVersumExtrasDemo(db);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await importVersumPatients(client, demoVersumPatients());
    await client.query("COMMIT");
    console.log(`demo data: ${result.created} patients imported from a made-up Versum export`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  await addVersumExtrasDemo(db);
}

/** Dental diagram entries, photos and a file for a few of the imported demo patients (once). */
async function addVersumExtrasDemo(db: Db) {
  const done = await db.query("SELECT 1 FROM import_refs WHERE source = 'versum' AND entity = 'dental_entry' LIMIT 1");
  if (done.rowCount) return;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await importVersumExtras(client, demoVersumExtras(), demoVersumAssets());
    await client.query("COMMIT");
    console.log(`demo data: ${result.dental.created} dental entries, ${result.attachments.created} photos and files`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function seedAll(client: Queryable) {
  const clock = (
    await client.query<{ today: string; minute: number }>(
      `SELECT to_char(now() AT TIME ZONE '${TZ}', 'YYYY-MM-DD') AS today,
              (extract(hour FROM now() AT TIME ZONE '${TZ}') * 60 + extract(minute FROM now() AT TIME ZONE '${TZ}'))::int AS minute`,
    )
  ).rows[0];
  const today = new Date(`${clock.today}T00:00:00Z`);

  // Opening hours and holidays.
  const week: Array<[Site, number, string, string]> = [
    ...[1, 2, 3, 4, 5].map((d) => ["turek", d, "08:00", "20:00"] as [Site, number, string, string]),
    ["turek", 6, "09:00", "13:00"],
    ...[1, 2, 3, 4, 5].map((d) => ["poddebice", d, "09:00", "18:00"] as [Site, number, string, string]),
  ];
  for (const [site, weekday, opens, closes] of week) {
    await client.query("INSERT INTO opening_hours VALUES ($1, $2, $3, $4)", [site, weekday, opens, closes]);
  }
  const year = today.getUTCMonth() === 11 && today.getUTCDate() > 26 ? today.getUTCFullYear() + 1 : today.getUTCFullYear();
  const holidays: Array<[string, string | null, string | null, string]> = [
    [`${year}-12-24`, null, null, "Wigilia"],
    [`${year}-12-25`, null, null, "Boże Narodzenie"],
    [`${year}-12-26`, null, null, "Drugi dzień świąt"],
    [`${year}-12-31`, "08:00", "13:00", "Sylwester, krócej"],
  ];
  for (const site of ["turek", "poddebice"]) {
    for (const [day, opens, closes, note] of holidays) {
      await client.query("INSERT INTO opening_exceptions VALUES ($1, $2, $3, $4, $5)", [site, day, opens, closes, note]);
    }
  }

  // Staff, sites and weekly patterns.
  const staffIds: number[] = [];
  for (const [i, s] of STAFF.entries()) {
    const id = (
      await client.query<{ id: number }>(
        "INSERT INTO staff (name, kind, title, sort_order, color, bot_offers) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
        // The reception bot offers general dentists and hygiene, not the specialists.
        [s.name, s.kind ?? "person", s.title || null, i + 1, STAFF_PALETTE[i % STAFF_PALETTE.length], s.specialty === "general" || s.specialty === "hygiene"],
      )
    ).rows[0].id;
    for (const site of s.sites) await client.query("INSERT INTO staff_sites VALUES ($1, $2)", [id, site]);
    staffIds.push(id);
  }
  const staffIdx = new Map(staffIds.map((id, i) => [id, i]));
  const patterns = workPatterns();
  await insertMany(
    client,
    `INSERT INTO work_patterns (staff_id, weekday, site_id, starts, ends, every_weeks, valid_from)
     SELECT * FROM unnest($1::int[], $2::smallint[], $3::text[], $4::time[], $5::time[], $6::smallint[], $7::date[])`,
    [patterns.map((p) => staffIds[p.staff]), patterns.map((p) => p.weekday), patterns.map((p) => p.site),
     patterns.map((p) => p.starts), patterns.map((p) => p.ends), patterns.map((p) => p.everyWeeks ?? 1),
     patterns.map((p) => p.validFrom ?? null)],
  );

  // Working hours from the patterns, the same way Settings generates them (closed days skipped).
  await client.query(
    `INSERT INTO schedules (staff_id, site_id, starts_at, ends_at, kind)
     SELECT p.staff_id, p.site_id, (d::date + p.starts) AT TIME ZONE '${TZ}', (d::date + p.ends) AT TIME ZONE '${TZ}', 'work'
       FROM generate_series($1::date - $2::int, $1::date + $3::int, interval '1 day') d
       JOIN work_patterns p ON p.weekday = extract(isodow FROM d) AND ${IN_CYCLE}
      WHERE NOT EXISTS (SELECT 1 FROM opening_exceptions e WHERE e.site_id = p.site_id AND e.day = d::date AND e.opens IS NULL)`,
    [clock.today, SCALE.daysBack, SCALE.daysAhead],
  );
  // A few holidays ("urlop"): those days are absences with no visits.
  for (const [staff, from, to] of [[3, 9, 13], [12, 20, 24], [16, -30, -26], [6, 2, 4]]) {
    await client.query(
      `UPDATE schedules SET kind = 'absence'
        WHERE staff_id = $1 AND (starts_at AT TIME ZONE '${TZ}')::date BETWEEN $2::date + $3::int AND $2::date + $4::int`,
      [staffIds[staff], clock.today, from, to],
    );
  }

  // Services.
  const serviceIds: number[] = [];
  for (const [i, [category, name, minutes, min, max, note]] of SERVICES.entries()) {
    serviceIds.push(
      (
        await client.query<{ id: number }>(
          `INSERT INTO services (category, name, duration_minutes, price_min, price_max, price_note, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [category, name, minutes, min, max, note, i + 1],
        )
      ).rows[0].id,
    );
  }
  // Treatment stages, as on the clinic server: booked in the calendar, not on the price list. Migration 028
  // has already added them to a new database; after a reset (services emptied) they are added again here.
  for (const [i, [name, minutes]] of TREATMENT_STAGES.entries()) {
    await client.query(
      `INSERT INTO services (category, name, duration_minutes, show_online, priced, sort_order)
       SELECT $1, $2, $3, false, false, $4 WHERE NOT EXISTS (SELECT 1 FROM services WHERE lower(name) = lower($2))`,
      [STAGE_CATEGORY, name, minutes, i + 1],
    );
  }

  // Patients.
  const p = patients(today);
  await insertMany(
    client,
    `INSERT INTO patients (first_name, last_name, phone, email, birth_date, medical_flags, notes, sms_consent, created_at, updated_at)
     SELECT f, l, ph, em, b, coalesce(string_to_array(nullif(fl, ''), '|'), '{}'), n, s, c, c
       FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::date[], $6::text[], $7::text[], $8::bool[], $9::timestamptz[])
         AS t(f, l, ph, em, b, fl, n, s, c)`,
    [p.first, p.last, p.phone, p.email, p.birth, p.flags, p.notes, p.sms, p.created],
  );
  const patientIds = (await client.query<{ id: number }>("SELECT id FROM patients ORDER BY id")).rows.map((r) => r.id);

  // Visits: about 45 a working day across both sites, fully booked this week, thinner further ahead.
  const blocks = (
    await client.query<Block & { weekday: number }>(
      `SELECT staff_id AS staff, site_id AS site,
              ((starts_at AT TIME ZONE '${TZ}')::date - $1::date) AS "offset",
              to_char(starts_at AT TIME ZONE '${TZ}', 'YYYY-MM-DD') AS day,
              extract(isodow FROM starts_at AT TIME ZONE '${TZ}')::int AS weekday,
              (extract(epoch FROM (starts_at AT TIME ZONE '${TZ}')::time) / 60)::int AS start,
              (extract(epoch FROM (ends_at AT TIME ZONE '${TZ}')::time) / 60)::int AS "end"
         FROM schedules WHERE kind = 'work' ORDER BY starts_at, staff_id`,
      [clock.today],
    )
  ).rows;
  const byDay = new Map<string, Array<Block & { weekday: number }>>();
  for (const b of blocks) byDay.set(b.day, [...(byDay.get(b.day) ?? []), b]);
  const visits = [...byDay.values()].flatMap((day) => visitsForDay(day, staffIdx, day[0].weekday));
  await insertMany(
    client,
    `INSERT INTO appointments (site_id, staff_id, patient_id, service_id, title, starts_at, ends_at, status, source, created_at, updated_at)
     SELECT site, staff, patient, service, title,
            (day + make_interval(mins => start)) AT TIME ZONE '${TZ}',
            (day + make_interval(mins => start + length)) AT TIME ZONE '${TZ}',
            status, source, created, created
       FROM unnest($1::text[], $2::int[], $3::int[], $4::int[], $5::text[], $6::date[], $7::int[], $8::int[], $9::text[], $10::text[], $11::timestamptz[])
         AS t(site, staff, patient, service, title, day, start, length, status, source, created)`,
    [
      visits.map((v) => v.site),
      visits.map((v) => v.staff),
      visits.map(() => pick(patientIds)),
      visits.map((v) => (v.service < 0 ? null : serviceIds[v.service])),
      visits.map((v) => (v.service < 0 ? "Usługa spoza cennika" : null)),
      visits.map((v) => v.day),
      visits.map((v) => v.start),
      visits.map((v) => v.length),
      visits.map((v) => status(v, clock.minute)),
      visits.map(() => (chance(0.08) ? "bot" : "desk")),
      // Booked one to five weeks before the visit (never in the future).
      visits.map((v) => new Date(Math.min(Date.now(), today.getTime() + (v.offset - 7 - rand() * 28) * 86_400_000)).toISOString()),
    ],
  );
  await demoTreatmentNotes(client);
  await demoMedical(client);
  await demoVersumHistory(client);
  return { staff: STAFF.length, services: SERVICES.length, patients: patientIds.length, visits: visits.length };
}

/** A few "Notatka w grafiku" entries (no patient, so no SMS) at the start of working hours today and in
 *  the next days, so the calendar shows what they look like. Only once. */
async function demoScheduleNotes(client: Pick<Db, "query">) {
  const done = await client.query("SELECT 1 FROM appointments WHERE kind = 'note' LIMIT 1");
  if (done.rowCount) return;
  await client.query(
    `INSERT INTO appointments (site_id, staff_id, starts_at, ends_at, notes, kind, source, created_by)
     SELECT b.site_id, b.staff_id, b.starts_at, b.starts_at + interval '30 minutes',
            (ARRAY[
              'Oddzwonić do p. Nowak w sprawie terminu leczenia kanałowego',
              'Rezerwacja: pacjent ortodontyczny potwierdzi telefonicznie',
              'Przegląd unitu, serwis 30 min',
              'Szkolenie asystentek',
              'Odebrać prace z laboratorium'
            ])[1 + (row_number() OVER (ORDER BY b.starts_at, b.staff_id))::int % 5],
            'note', 'desk', (SELECT id FROM users WHERE role IN ('reception', 'admin') ORDER BY id LIMIT 1)
       FROM schedules b
      WHERE b.kind = 'work' AND b.starts_at BETWEEN date_trunc('day', now()) AND now() + interval '4 days'
        AND b.staff_id % 3 = 0`,
  );
}

/**
 * Made-up treatment plans in every state the "Plany leczenia" list shows: patients who stopped coming
 * (some already called, with a day to try again), implants waiting for osseointegration, plans with the
 * next visit booked, and a finished one. Only once.
 */
async function demoTreatmentPlans(client: Pick<Db, "query">) {
  const done = await client.query("SELECT 1 FROM treatment_plans LIMIT 1");
  if (done.rowCount) return;
  const doctor = async (patientId: number) =>
    (await client.query("SELECT staff_id FROM appointments WHERE patient_id = $1 AND kind = 'visit' ORDER BY starts_at DESC LIMIT 1", [patientId])).rows[0]
      ?.staff_id ?? null;
  const reception = (await client.query("SELECT id FROM users WHERE role IN ('reception', 'admin') ORDER BY id LIMIT 1")).rows[0]?.id ?? null;
  // Patients whose last visit took place 3–8 months ago and who have nothing booked: they "stopped coming".
  const gone = (
    await client.query<{ patient_id: number; last: Date }>(
      `SELECT patient_id, max(starts_at) AS last FROM appointments
        WHERE kind = 'visit' AND patient_id IS NOT NULL AND status = 'done'
        GROUP BY patient_id
       HAVING max(starts_at) BETWEEN now() - interval '240 days' AND now() - interval '90 days'
          AND NOT EXISTS (SELECT 1 FROM appointments f WHERE f.patient_id = appointments.patient_id AND f.starts_at > now() - interval '90 days')
        ORDER BY patient_id LIMIT 7`,
    )
  ).rows;
  // Patients with a visit booked in the coming days, and patients seen in the last two months.
  const booked = (
    await client.query<{ patient_id: number }>(
      `SELECT DISTINCT patient_id FROM appointments WHERE kind = 'visit' AND patient_id IS NOT NULL AND status IN ('booked', 'confirmed')
          AND starts_at BETWEEN now() AND now() + interval '10 days' ORDER BY patient_id LIMIT 3`,
    )
  ).rows.map((r) => r.patient_id);
  const recent = (
    await client.query<{ patient_id: number }>(
      `SELECT patient_id FROM appointments WHERE kind = 'visit' AND patient_id IS NOT NULL AND status = 'done'
        GROUP BY patient_id HAVING max(starts_at) BETWEEN now() - interval '50 days' AND now() - interval '25 days'
           AND NOT EXISTS (SELECT 1 FROM appointments f WHERE f.patient_id = appointments.patient_id AND f.starts_at > now() - interval '25 days')
        ORDER BY patient_id LIMIT 4`,
    )
  ).rows.map((r) => r.patient_id);

  type Item = [name: string, teeth: string[], doneDaysAgo: number | null];
  type Stage = { name: string; items?: Item[]; breakDays?: number; breakStartedDaysAgo?: number };
  async function plan(patientId: number, title: string, createdDaysAgo: number, stages: Stage[], status = "active") {
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO treatment_plans (patient_id, title, staff_id, status, created_at, updated_at, closed_at)
       VALUES ($1, $2, $3, $4, now() - make_interval(days => $5), now(), CASE WHEN $4 = 'active' THEN NULL ELSE now() - interval '10 days' END) RETURNING id`,
      [patientId, title, await doctor(patientId), status, createdDaysAgo],
    );
    for (const [i, s] of stages.entries()) {
      const stage = await client.query<{ id: number }>(
        `INSERT INTO treatment_plan_stages (plan_id, position, name, kind, break_days, break_started_on)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::int IS NULL THEN NULL ELSE current_date - $6::int END) RETURNING id`,
        [rows[0].id, i, s.name, s.breakDays ? "break" : "treatment", s.breakDays ?? null, s.breakStartedDaysAgo ?? null],
      );
      for (const [j, [name, teeth, ago]] of (s.items ?? []).entries()) {
        await client.query(
          `INSERT INTO treatment_plan_items (stage_id, position, name, teeth, done_at)
           VALUES ($1, $2, $3, $4, CASE WHEN $5::int IS NULL THEN NULL ELSE now() - make_interval(days => $5::int) END)`,
          [stage.rows[0].id, j, name, teeth, ago],
        );
      }
    }
    return rows[0].id;
  }
  const daysAgo = (d: Date) => Math.max(1, Math.round((Date.now() - d.getTime()) / 86_400_000));

  const stalledPlans: [string, (ago: number) => Stage[]][] = [
    ["Leczenie kompleksowe", (ago) => [
      { name: "Higienizacja", items: [["Skaling i piaskowanie", [], ago + 14], ["Instruktaż higieny", [], ago + 14]] },
      { name: "Leczenie zachowawcze", items: [["Wypełnienie kompozytowe", ["16"], ago], ["Wypełnienie kompozytowe", ["25", "26"], null], ["Leczenie kanałowe", ["46"], null]] },
      { name: "Protetyka", items: [["Korona pełnoceramiczna", ["46"], null]] },
    ]],
    ["Leczenie kanałowe 36 i odbudowa", (ago) => [
      { name: "Endodoncja", items: [["Leczenie kanałowe – etap 1", ["36"], ago], ["Leczenie kanałowe – etap 2", ["36"], null]] },
      { name: "Odbudowa", items: [["Wkład koronowo-korzeniowy", ["36"], null], ["Korona", ["36"], null]] },
    ]],
    ["Ekstrakcje i proteza częściowa", (ago) => [
      { name: "Chirurgia", items: [["Ekstrakcja", ["17"], ago], ["Ekstrakcja", ["27"], null]] },
      { name: "Gojenie po ekstrakcji", breakDays: 60 },
      { name: "Protetyka", items: [["Proteza szkieletowa górna", [], null]] },
    ]],
  ];
  for (const [i, g] of gone.entries()) {
    const [title, stages] = stalledPlans[i % stalledPlans.length];
    const ago = daysAgo(g.last);
    const id = await plan(g.patient_id, title, ago + 30, stages(ago));
    // Some already called: one did not pick up and is to be called again next week, one is on holiday.
    if (i === 1)
      await client.query(
        `INSERT INTO treatment_plan_contacts (plan_id, at, user_id, channel, outcome, note, next_contact_on)
         VALUES ($1, now() - interval '2 days', $2, 'phone', 'no_answer', 'Nie odbiera, spróbować po południu', current_date + 5)`,
        [id, reception],
      );
    if (i === 2)
      await client.query(
        `INSERT INTO treatment_plan_contacts (plan_id, at, user_id, channel, outcome, note, next_contact_on)
         VALUES ($1, now() - interval '20 days', $2, 'phone', 'reached', 'Wyjazd za granicę, prosi o kontakt po powrocie', current_date + 20)`,
        [id, reception],
      );
    if (i === 3)
      await client.query(
        `INSERT INTO treatment_plan_contacts (plan_id, at, user_id, channel, outcome, note)
         VALUES ($1, now() - interval '40 days', $2, 'sms', 'sent', 'Przypomnienie o kontynuacji leczenia (SMS)')`,
        [id, reception],
      );
  }
  // Implants waiting for osseointegration: months without visits, and still not on the stalled list.
  for (const [i, p] of recent.slice(0, 2).entries()) {
    await plan(p, i ? "Implant 46 z koroną" : "Implanty 35, 36 i most", 70, [
      { name: "Przygotowanie", items: [["Tomografia CBCT", [], 65], ["Skaling", [], 65]] },
      { name: "Implantacja", items: [["Wszczepienie implantu", i ? ["46"] : ["35", "36"], 40]] },
      { name: "Osteointegracja implantu (żuchwa)", breakDays: 90 },
      { name: "Protetyka", items: [["Łącznik i wycisk", i ? ["46"] : ["35", "36"], null], ["Korona na implancie", i ? ["46"] : ["35", "36"], null]] },
    ]);
  }
  for (const p of recent.slice(2)) {
    await plan(p, "Leczenie zachowawcze", 45, [
      { name: "Leczenie zachowawcze", items: [["Wypełnienie", ["14"], 35], ["Wypełnienie", ["24"], null], ["Lakowanie", ["37", "47"], null]] },
    ]);
  }
  for (const p of booked) {
    await plan(p, "Leczenie ortodontyczne – kontrole", 120, [
      { name: "Diagnostyka", items: [["Zdjęcie pantomograficzne", [], 115], ["Wyciski diagnostyczne", [], 115]] },
      { name: "Aparat stały", items: [["Założenie aparatu górnego", [], 90], ["Założenie aparatu dolnego", [], 60], ["Kontrola i aktywacja", [], null]] },
    ]);
  }
  if (booked[0]) {
    await plan(booked[0], "Wybielanie nakładkowe", 200, [{ name: "Wybielanie", items: [["Wyciski i nakładki", [], 190], ["Kontrola po wybielaniu", [], 160]] }], "completed");
  }
}

/**
 * Made-up cards of one person set up twice, for "Do scalenia": a new card after a change of number (old visits on
 * the first card, a visit booked on the second), the same name and number twice, and the same PESEL twice. Once.
 */
async function demoDuplicates(client: Pick<Db, "query">) {
  if ((await client.query("SELECT 1 FROM patients WHERE last_name = 'Wrzosek' LIMIT 1")).rowCount) return;
  const staff = (await client.query<{ id: number }>("SELECT id FROM staff WHERE active ORDER BY sort_order, id LIMIT 1")).rows[0];
  if (!staff) return;
  const card = async (
    first: string,
    last: string,
    phone: string | null,
    more: { created?: string; pesel?: string; allergies?: string; email?: string } = {},
  ) => {
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO patients (first_name, last_name, phone, sms_consent, created_at, pesel, allergies, email)
       VALUES ($1, $2, $3, true, coalesce($4::timestamptz, now()), $5, $6, $7) RETURNING id`,
      [first, last, phone, more.created ?? null, more.pesel ?? null, more.allergies ?? null, more.email ?? null],
    );
    return rows[0]!.id;
  };
  // Early in the morning, before the demo calendar starts, so no visit is in the way.
  const visit = (patientId: number, day: string, status: string) =>
    client.query(
      `INSERT INTO appointments (site_id, staff_id, patient_id, starts_at, ends_at, status, source, title)
       VALUES ('turek', $1, $2, ($3::date + time '06:30') AT TIME ZONE '${TZ}', ($3::date + time '06:50') AT TIME ZONE '${TZ}', $4, 'desk', 'Przegląd')
       ON CONFLICT DO NOTHING`,
      [staff.id, patientId, day, status],
    );
  const old = await card("Halina", "Wrzosek", "+48601234001", {
    created: "2019-04-02T10:00:00Z",
    allergies: "penicylina",
    email: "halina.wrzosek@example.com",
  });
  const fresh = await card("Halina", "Wrzosek", "+48698765001", { allergies: "lateks" });
  for (const day of ["2019-04-10", "2020-01-15", "2022-06-20"]) await visit(old, day, "done");
  await visit(fresh, new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10), "booked");
  const a = await card("Zdzisław", "Kmita", "+48601234002");
  const b = await card("Zdzisław", "Kmita", "601 234 002");
  await visit(a, "2024-03-05", "done");
  await visit(b, "2025-09-12", "done");
  await card("Genowefa", "Pszczółka", "+48601234003", { created: "2021-02-01T10:00:00Z", pesel: "45020312345" });
  await card("Genowefa", "Pszczółka-Nowak", "+48601234004", { created: "2025-02-01T10:00:00Z", pesel: "45020312345" });
}

/** Made-up notes about patients ("nie umawiać do…") and a few with "brak przypomnienia", including some
 *  patients with visits in the coming days so the calendar shows them. Only once. */
async function demoPatientNotes(client: Pick<Db, "query">) {
  const done = await client.query("SELECT 1 FROM patients WHERE import_data IS NULL AND (description IS NOT NULL OR no_reminders) LIMIT 1");
  if (done.rowCount) return;
  await client.query(
    `UPDATE patients SET description = (ARRAY[
       'Nie umawiać do dr Nowaka (prośba pacjenta).',
       'Dojeżdża autobusem z Uniejowa: wizyty nie wcześniej niż 9:30 i nie później niż 15:00.',
       'Zapisywać na max 20 min, źle znosi dłuższe zabiegi.',
       'Pakiet ortodontyczny opłacony do 30.06.2027.',
       'Często odwołuje w ostatniej chwili: potwierdzać telefonicznie dzień wcześniej.',
       'Przychodzi z opiekunem, umawiać na parterze (Poddębice).'
     ])[1 + (id % 6)]
     WHERE description IS NULL AND (id % 70 = 0 OR id IN (
       SELECT patient_id FROM appointments
        WHERE patient_id IS NOT NULL AND starts_at BETWEEN now() - interval '1 day' AND now() + interval '7 days' AND id % 6 = 0))`,
  );
  await client.query(
    `UPDATE patients SET no_reminders = true
      WHERE (id % 45 = 0 OR id IN (
        SELECT patient_id FROM appointments
         WHERE patient_id IS NOT NULL AND starts_at BETWEEN now() AND now() + interval '7 days' AND id % 11 = 0))
      -- Not someone the demo already texted: the reminders list would contradict the card.
      AND id NOT IN (SELECT a.patient_id FROM sms_reminders r JOIN appointments a ON a.id = r.appointment_id
                      WHERE a.patient_id IS NOT NULL)`,
  );
}

/** Made-up medical panels (allergies, anticoagulants, diseases, last CBCT and OPG) on some cards, and the
 *  discreet staff mark on a few. Only on cards with an empty panel, so it can run on an older demo database. */
async function demoMedical(client: Pick<Db, "query">) {
  await client.query(
    `UPDATE patients SET
        allergies = (ARRAY['penicylina', NULL, 'lateks', NULL, 'lidokaina (wysypka)', NULL])[1 + (id % 6)],
        anticoagulants = (ARRAY[NULL, 'Xarelto 20 mg', NULL, 'Acard 75 mg', NULL, NULL, 'Pradaxa 150 mg'])[1 + (id % 7)],
        medications = (ARRAY['Euthyrox 50', 'metformina 1000 mg, ramipril 5 mg', NULL, 'bisoprolol 5 mg'])[1 + (id % 4)],
        general_diseases = (ARRAY['nadciśnienie', 'cukrzyca t. 2, nadciśnienie', NULL, 'niedoczynność tarczycy', 'po zawale (2021)'])[1 + (id % 5)],
        medical_other = CASE WHEN id % 4 = 0 THEN 'Omdlenie przy poprzednim znieczuleniu, znieczulać na leżąco.' END,
        last_opg_on = CASE WHEN id % 3 <> 0 THEN current_date - (30 + id % 900) END,
        last_cbct_on = CASE WHEN id % 5 = 0 THEN current_date - (60 + id % 1200) END
      WHERE id % 3 <> 2 AND allergies IS NULL AND anticoagulants IS NULL AND medications IS NULL
        AND general_diseases IS NULL AND medical_other IS NULL AND last_opg_on IS NULL AND last_cbct_on IS NULL`,
  );
  await client.query(
    `UPDATE patients SET attention = CASE id % 4 WHEN 0 THEN ARRAY['late'] WHEN 1 THEN ARRAY['anxious']
                                       WHEN 2 THEN ARRAY['difficult', 'demanding'] ELSE ARRAY['hearing'] END,
            attention_note = CASE WHEN id % 2 = 0 THEN 'Dzwonić dzień przed wizytą.' END
      WHERE id % 11 = 0 AND attention = '{}'`,
  );
}

/** Made-up treatment descriptions on most finished visits, so the visit history has something to read.
 *  Fills only empty ones, so a demo database seeded before descriptions existed gets them too. */
async function demoTreatmentNotes(client: Pick<Db, "query">) {
  await client.query(
    `UPDATE appointments SET treatment_notes = (ARRAY[
       'Przegląd. Bez zmian próchniczych, kamień nazębny w odcinku przednim dolnym. Zalecona higienizacja.',
       'Wypełnienie kompozytowe 36 (klasa I). Znieczulenie nasiękowe. Kontrola za 6 miesięcy.',
       'Skaling i piaskowanie, instruktaż higieny. Dziąsła lekko krwawiące przy sondowaniu.',
       'Leczenie kanałowe 46, wizyta 1: opracowanie kanałów, wkładka z wodorotlenkiem wapnia. Następna wizyta za 2 tygodnie.',
       'Ekstrakcja 38, przebieg bez powikłań. Zalecenia pozabiegowe przekazane ustnie i na piśmie.',
       'Konsultacja ortodontyczna, wykonano wyciski. Plan: aparat stały górny i dolny.',
       'Wymiana wypełnienia 25, ubytek wtórny. Pacjent zgłasza nadwrażliwość na zimno, zalecona pasta.',
       'Kontrola po ekstrakcji, gojenie prawidłowe. Szwy usunięte.'
     ])[1 + (id % 8)]
     WHERE treatment_notes IS NULL AND status = 'done' AND patient_id IS NOT NULL AND id % 5 <> 0`,
  );
}

/** Made-up visits "from Versum" so the preview shows what the import brings: payments (admins see them),
 *  tags and visits removed in Versum. Only past finished visits, and only once. */
async function demoVersumHistory(client: Pick<Db, "query">) {
  const done = await client.query("SELECT 1 FROM appointment_payments LIMIT 1");
  if (done.rowCount) return;
  await client.query(
    `UPDATE appointments SET source = 'import',
            tags = CASE WHEN id % 7 = 0 THEN ARRAY['pierwsza wizyta'] WHEN id % 7 = 1 THEN ARRAY['sms'] ELSE '{}' END
      WHERE status = 'done' AND patient_id IS NOT NULL AND starts_at < now() - interval '7 days' AND id % 3 = 0`,
  );
  await client.query(
    `INSERT INTO appointment_payments (appointment_id, method, method_label, amount, source)
     SELECT id, CASE WHEN id % 4 = 0 THEN 'transfer' ELSE 'cash' END, CASE WHEN id % 4 = 0 THEN 'przelew' ELSE 'gotówka' END,
            (ARRAY[150, 200, 300, 400, 450, 550, 800, 1500])[1 + (id % 8)], 'import'
       FROM appointments WHERE source = 'import' AND status = 'done' AND id % 6 <> 0`,
  );
  // A few visits that were removed in Versum: history only, never in the calendar.
  await client.query(
    `UPDATE appointments SET status = 'deleted', treatment_notes = NULL
      WHERE source = 'import' AND id % 41 = 0`,
  );
}

/**
 * Each visit's history: made-up Versum version pages for the visits "from Versum" (booked by someone,
 * some moved to another day, confirmed, finalised; kept in import_raw as the real import does), and for
 * visits booked in Horarium who booked them plus some moves and cancellations in the change log. Once.
 */
async function demoVisitStories(client: Pick<Db, "query">) {
  const done = await client.query("SELECT 1 FROM import_raw WHERE source = 'versum' AND entity = 'appointment' LIMIT 1");
  if (done.rowCount) return;
  const users = new Map(
    (await client.query("SELECT login, id FROM users WHERE login IN ('recepcja', 'admin')")).rows.map((r) => [r.login as string, r.id as number]),
  );
  const desk = users.get("recepcja");
  if (!desk) return;

  // Visits from Versum.
  const imported = (
    await client.query(
      `SELECT a.id, a.starts_at, a.ends_at, a.status, a.tags, a.site_id, st.name AS staff_name, s.name AS site_name,
              p.first_name || ' ' || p.last_name AS patient, coalesce(sv.name, a.title, 'Usługa spoza cennika') AS service
         FROM appointments a JOIN staff st ON st.id = a.staff_id JOIN sites s ON s.id = a.site_id
         JOIN patients p ON p.id = a.patient_id LEFT JOIN services sv ON sv.id = a.service_id
        WHERE a.source = 'import' ORDER BY a.id`,
    )
  ).rows;
  const reception = ["Monika Rejestracyjna", "Karolina Zapisowa", "Rejestracja"];
  const local = new Intl.DateTimeFormat("pl-PL", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const clock = new Intl.DateTimeFormat("pl-PL", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  const stamp = (d: Date) =>
    new Intl.DateTimeFormat("pl-PL", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" }).format(d) + " " + clock.format(d);
  const withSite = (name: string, site: string) => (name === "Rejestracja" ? name : `${name} ${site}`);
  const page = (n: number, at: Date, by: string, v: { start: Date; end: Date; status: string; staff: string; tags: string[]; service: string; patient: string }) => `<div>
<h2>Wersja ${n}, zaktualizowana ${stamp(at)}</h2>
<table class='info_table compact'>
<tr>\n<td class='key'>Termin:</td>\n<td class='value'>\n${local.format(v.start)}\nod\n${clock.format(v.start)}\ndo\n${clock.format(v.end)}\n</td>\n</tr>
<tr>\n<td class='key'>Status wizyty:</td>\n<td class='value'>${v.status}</td>\n</tr>
<tr>\n<td class='key'>Pacjent:</td>\n<td class='value'>${v.patient}</td>\n</tr>
<tr>\n<td class='key'>Wybrane usługi:</td>\n<td class='value services'>\n<ol>\n<li>\n${v.service}\n<br>\nPracownik:\n${v.staff}\n</li>\n</ol>\n</td>\n</tr>
<tr>\n<td class='key'>Etykiety:</td>\n<td class='value'>\n${v.tags.length ? v.tags.map((t) => `<span class='tag t10'>${t}</span>`).join(" ") : "brak"}\n</td>\n</tr>
<tr>\n<td class='key'>Dodatkowy opis:</td>\n<td class='value'>\nbrak\n</td>\n</tr>
<tr>\n<td class='key'>Ostatnia aktualizacja:</td>\n<td class='value'>\nWprowadzone: ${stamp(at)}\nprzez ${by}\n</td>\n</tr>
</table>\n</div>\n<br>`;
  const refs: [string, number][] = [];
  const raws: [string, string][] = [];
  for (const a of imported) {
    const start = a.starts_at as Date;
    const end = a.ends_at as Date;
    const staff = withSite(a.staff_name, a.site_name);
    const base = { start, end, status: "Oczekująca", staff, tags: [] as string[], service: a.service, patient: a.patient };
    const versions: { at: Date; by: string; v: typeof base }[] = [];
    const booker = withSite(pick(reception), a.site_name);
    const bookedAt = new Date(start.getTime() - (5 + Math.floor(rand() * 30)) * 86_400_000 - Math.floor(rand() * 8) * 3_600_000);
    if (chance(0.3)) {
      // Booked for another day first, then moved by the patient's request.
      const earlier = new Date(start.getTime() - (1 + Math.floor(rand() * 4)) * 86_400_000);
      const movedAt = new Date(Math.min(earlier.getTime() - 3_600_000, bookedAt.getTime() + 2 * 86_400_000));
      versions.push({ at: bookedAt, by: booker, v: { ...base, start: earlier, end: new Date(earlier.getTime() + end.getTime() - start.getTime()) } });
      versions.push({ at: movedAt, by: withSite(pick(reception), a.site_name), v: base });
    } else versions.push({ at: bookedAt, by: booker, v: base });
    const dayBefore = new Date(start.getTime() - 26 * 3_600_000 - Math.floor(rand() * 50) * 60_000);
    if (chance(0.6)) versions.push({ at: dayBefore, by: withSite(pick(reception), a.site_name), v: { ...base, tags: ["pacjent potwierdzony"] } });
    const last = versions.at(-1)!.v;
    if (a.status === "deleted") versions.push({ at: new Date(start.getTime() - 2 * 3_600_000), by: booker, v: { ...last, status: "usunięto" } });
    else if (a.status === "done") versions.push({ at: new Date(end.getTime() + 10 * 60_000), by: staff, v: { ...last, status: "Sfinalizowana" } });
    const html = `<div class='inner event_versions'>\n${versions.map((x, i) => page(i + 1, x.at, x.by, x.v)).reverse().join("\n")}\n</div>`;
    const versumId = String(900_000_000 + Number(a.id));
    refs.push([versumId, a.id]);
    raws.push([versumId, JSON.stringify({ id: versumId, versions: html })]);
  }
  await insertMany(
    client,
    "INSERT INTO import_refs (source, entity, source_id, entity_id) SELECT 'versum', 'appointment', s, e FROM unnest($1::text[], $2::int[]) AS t(s, e) ON CONFLICT DO NOTHING",
    [refs.map((r) => r[0]), refs.map((r) => r[1])],
  );
  await insertMany(
    client,
    "INSERT INTO import_raw (source, entity, source_id, data) SELECT 'versum', 'appointment', s, d::jsonb FROM unnest($1::text[], $2::text[]) AS t(s, d) ON CONFLICT DO NOTHING",
    [raws.map((r) => r[0]), raws.map((r) => r[1])],
    500,
  );

  // Visits booked in Horarium: who booked them, and moves and cancellations in the change log.
  await client.query("UPDATE appointments SET created_by = CASE WHEN id % 5 = 0 AND $2::int IS NOT NULL THEN $2 ELSE $1 END WHERE source <> 'import' AND created_by IS NULL", [
    desk,
    users.get("admin") ?? null,
  ]);
  await client.query(
    `INSERT INTO audit_log (at, user_id, action, entity, entity_id, changes)
     SELECT (date_trunc('day', a.created_at AT TIME ZONE '${TZ}') + interval '1 day' + (9 + a.id % 8) * interval '1 hour' + (a.id % 50) * interval '1 minute') AT TIME ZONE '${TZ}', CASE WHEN a.id % 3 = 0 THEN a.created_by ELSE $1 END,
            'appointment.update', 'appointment', a.id::text,
            jsonb_build_object('fields', ARRAY['startsAt', 'endsAt'], 'startsAt', a.starts_at,
              'before', jsonb_build_object('startsAt', a.starts_at - (1 + a.id % 3) * interval '1 day' - (a.id % 4) * interval '1 hour',
                                           'endsAt', a.ends_at - (1 + a.id % 3) * interval '1 day' - (a.id % 4) * interval '1 hour'),
              'after', jsonb_build_object('startsAt', a.starts_at, 'endsAt', a.ends_at))
       FROM appointments a
      WHERE a.source <> 'import' AND a.patient_id IS NOT NULL AND a.id % 4 = 1
        AND a.created_at + interval '2 days' < least(now(), a.starts_at - interval '1 day')`,
    [desk],
  );
  await client.query(
    `INSERT INTO audit_log (at, user_id, action, entity, entity_id, changes)
     SELECT greatest(a.created_at + interval '1 hour', least(now() - interval '1 hour', a.starts_at - interval '1 day' + (a.id % 5) * interval '1 hour')), $1, 'appointment.update', 'appointment', a.id::text,
            jsonb_build_object('fields', ARRAY['status'], 'status', 'cancelled',
              'before', jsonb_build_object('status', 'booked'), 'after', jsonb_build_object('status', 'cancelled'))
       FROM appointments a WHERE a.source <> 'import' AND a.status = 'cancelled' AND a.created_at < now() - interval '1 hour'`,
    [desk],
  );
  console.log(`demo data: visit histories (${imported.length} from Versum)`);
}

/** Visits closed at the desk in the last two months (services from the price list, cash or card), so the
 *  statistics have something to show next to the Versum history. Only once. */
async function demoStatistics(client: Pick<Db, "query">) {
  const done = await client.query("SELECT 1 FROM appointment_services LIMIT 1");
  if (done.rowCount) return;
  const closed = await client.query<{ id: number }>(
    `INSERT INTO appointment_services (appointment_id, service_id, name, price, position)
     SELECT a.id, s.id, s.name, coalesce(s.price_min, s.price_max, 200) + (a.id % 3) * 50, 0
       FROM appointments a JOIN services s ON s.id = a.service_id
      WHERE a.source = 'desk' AND a.status = 'done' AND a.patient_id IS NOT NULL
        AND a.starts_at > now() - interval '60 days' AND a.starts_at < now()
     RETURNING appointment_id AS id`,
  );
  await client.query(
    `INSERT INTO appointment_payments (appointment_id, method, method_label, amount, source, paid_at)
     SELECT a.id, CASE WHEN a.id % 5 = 0 THEN 'card' ELSE 'cash' END, CASE WHEN a.id % 5 = 0 THEN 'karta' ELSE 'gotówka' END,
            (SELECT sum(price) FROM appointment_services x WHERE x.appointment_id = a.id), 'desk', a.ends_at
       FROM appointments a WHERE a.id = ANY($1)`,
    [closed.rows.map((r) => r.id)],
  );
}

/** For the hidden reports: where some patients came from, and a commission rate for each person. Once. */
async function demoHiddenReports(client: Pick<Db, "query">) {
  const done = await client.query("SELECT 1 FROM staff_commissions LIMIT 1");
  if (done.rowCount) return;
  const origins = ["Polecenie przez innego klienta", "Facebook", "Przechodzień", "moment.pl", "Ulotki", "Reklama"];
  // Roughly two in three patients without an origin get one; the rest stay "Nie wpisano".
  await client.query(
    `UPDATE patients SET origin = ($1::text[])[1 + (id / 3) % array_length($1::text[], 1)]
      WHERE origin IS NULL AND id % 3 <> 0`,
    [origins],
  );
  await client.query(
    `INSERT INTO staff_commissions (staff_id, rate)
     SELECT id, CASE WHEN name ILIKE 'hig.%' OR title ILIKE 'higien%' THEN 8 ELSE 15 END FROM staff WHERE kind = 'person'`,
  );
}

/**
 * SMS reminders for the next day's visits in every state (confirmed, waiting, no answer, unclear, cancelled,
 * not sent) and a few patients' texts, so the demo shows the calendar marks and the "Przypomnienia SMS" page.
 * Nothing is sent: the rows are written directly. Added again whenever the next 24 hours have none.
 */
async function demoSmsReminders(client: Pick<Db, "query">) {
  const has = await client.query(
    "SELECT 1 FROM sms_reminders r JOIN appointments a ON a.id = r.appointment_id WHERE a.starts_at BETWEEN now() AND now() + interval '26 hours' LIMIT 1",
  );
  if (has.rowCount) return;
  const { rows } = await client.query<{ id: number; starts_at: Date; phone: string }>(
    `SELECT a.id, a.starts_at, p.phone FROM appointments a JOIN patients p ON p.id = a.patient_id
      WHERE a.status = 'booked' AND p.phone IS NOT NULL AND a.starts_at BETWEEN now() + interval '2 hours' AND now() + interval '24 hours'
      ORDER BY a.id LIMIT 40`,
  );
  const plan: Array<[string, string | null, string | null]> = [
    // [reminder status, the patient's answer, the visit's new status]
    ["confirmed", "Tak, dziękuję", "confirmed"],
    ["confirmed", "TAK", "confirmed"],
    ["sent", null, null],
    ["confirmed", "tak", "confirmed"],
    ["no_reply", null, null],
    ["unclear", "Czy można przełożyć na piątek po 15?", null],
    ["confirmed", "Potwierdzam", "confirmed"],
    ["cancelled", "NIE", "cancelled"],
    ["sent", null, null],
    ["failed", null, null],
  ];
  let n = 0;
  for (const [i, visit] of rows.entries()) {
    const [status, answer, visitStatus] = plan[i % plan.length];
    const sentAt = new Date(Math.min(Date.now() - 3_600_000, visit.starts_at.getTime() - 24 * 3_600_000));
    const { rows: r } = await client.query<{ id: number }>(
      `INSERT INTO sms_reminders (appointment_id, starts_at, phone, status, reason, sent_at, replied_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING RETURNING id`,
      [
        visit.id,
        visit.starts_at,
        visit.phone,
        status,
        status === "failed" ? "brak połączenia z bramką SMS" : null,
        status === "failed" ? null : sentAt,
        answer ? new Date(sentAt.getTime() + 40 * 60_000) : null,
      ],
    );
    if (!r[0]) continue;
    n++;
    // What "Łączność" shows: the reminder, then the automatic answer to the patient's text.
    const outbox = (kind: SmsTextKey, at: Date, sent = true) =>
      client.query(
        `INSERT INTO sms_outbox (phone, body, kind, sent, reason, appointment_id, patient_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, (SELECT patient_id FROM appointments WHERE id = $6), $7)`,
        [visit.phone, renderSmsText(SMS_TEXT_DEFAULTS[kind], { startsAt: visit.starts_at }), kind, sent, sent ? null : "brak połączenia z bramką SMS", visit.id, at],
      );
    await outbox("reminder", status === "failed" ? new Date(Date.now() - 3_600_000) : sentAt, status !== "failed");
    const reply: Partial<Record<string, SmsTextKey>> = { confirmed: "confirmed", cancelled: "cancelled", unclear: "unclear" };
    if (answer && reply[status]) await outbox(reply[status]!, new Date(sentAt.getTime() + 41 * 60_000));
    if (visitStatus) await client.query("UPDATE appointments SET status = $2 WHERE id = $1", [visit.id, visitStatus]);
    if (answer) {
      await client.query("INSERT INTO sms_inbox (phone, body, received_at, reminder_id, outcome) VALUES ($1, $2, $3, $4, $5)", [
        visit.phone,
        answer,
        new Date(sentAt.getTime() + 40 * 60_000),
        r[0].id,
        status === "unclear" ? "unclear" : status,
      ]);
    }
  }
  await client.query(
    "INSERT INTO sms_inbox (phone, body, received_at, outcome) VALUES ('+48600999111', 'Dzień dobry, czy jest wolny termin w sobotę?', now() - interval '2 hours', 'unmatched')",
  );
  console.log(`demo data: ${n} SMS reminders`);
}

/**
 * What the demo doctors specialise in, for the reception bot ("Specjalizacje" on "Pracownicy"), and one implant
 * surgeon the bot books only for specialist visits, like the clinic's own (migration 050). Only fills empty fields,
 * so it also updates an older demo database.
 */
async function demoSpecialists(db: Db) {
  const fields: Record<string, string> = {
    "lekarz dentysta, endodonta": "endodoncja",
    "lekarz dentysta, ortodonta": "ortodoncja",
    "lekarz dentysta, chirurg": "chirurgia stomatologiczna",
    "lekarz dentysta, protetyk": "protetyka",
    "lekarz dentysta, periodontolog": "periodontologia",
    "lekarz dentysta, stomatologia dziecięca": "stomatologia dziecięca",
    "lekarz dentysta, implantolog": "chirurgia stomatologiczna, implantologia, protetyka",
  };
  for (const [title, specialties] of Object.entries(fields)) {
    await db.query("UPDATE staff SET specialties = $2 WHERE title = $1 AND specialties IS NULL", [title, specialties]);
  }
  await db.query("UPDATE staff SET bot_offers = true, bot_specialist_only = true WHERE name = 'lek. dent. Daniel Krajewski' AND NOT bot_specialist_only");
}

/**
 * What the reception bot leaves after a few calls: two bookings at free times (tentative visits in the
 * calendar, one for a known patient and one for a new caller), a hygiene booking, an urgent callback, another
 * matter, and one already handled. Only once; also ticks "Bot proponuje terminy" on an older demo database.
 */
async function demoBotRequests(db: Db) {
  if ((await db.query("SELECT 1 FROM bot_requests LIMIT 1")).rowCount) return;
  await db.query(
    `UPDATE staff SET bot_offers = true
      WHERE NOT EXISTS (SELECT 1 FROM staff WHERE bot_offers)
        AND (title = 'lekarz dentysta' OR title ILIKE 'higien%' OR kind = 'calendar')`,
  );
  const known = (
    await db.query<{ id: number; name: string; phone: string }>(
      `SELECT id, first_name || ' ' || last_name AS name, phone FROM patients p
        WHERE phone IS NOT NULL AND (SELECT count(*) FROM patients q WHERE q.phone = p.phone) = 1 ORDER BY id LIMIT 1`,
    )
  ).rows[0];
  const slots = await findFreeSlots(db, { site: "turek", limit: 4 });
  const hygiene = await findFreeSlots(db, { site: "turek", kind: "higienizacja", limit: 1 });
  const book = async (
    slot: { start: string; end: string; staffId: number } | undefined,
    caller: { name: string; phone: string; patientId: number | null; returning: boolean | null },
    preferred: string,
    minutesAgo: number,
    hygieneVisit = false,
  ) => {
    let appointmentId: number | null = null;
    if (slot) {
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO appointments (site_id, staff_id, patient_id, title, starts_at, ends_at, status, source, notes, created_at)
         VALUES ('turek', $1, $2, $3, $4, $5, 'tentative', 'bot', $6, now() - $7 * interval '1 minute') RETURNING id`,
        [
          slot.staffId,
          caller.patientId,
          caller.patientId ? null : `${caller.name}, ${caller.phone}`,
          slot.start,
          slot.end,
          hygieneVisit ? "Higienizacja (zgłoszenie od bota)" : "Zgłoszenie od bota",
          minutesAgo,
        ],
      );
      appointmentId = rows[0].id;
    }
    await db.query(
      `INSERT INTO bot_requests (site_id, category, returning_patient, name, phone, preferred, patient_id, appointment_id, created_at)
       VALUES ('turek', 'book', $1, $2, $3, $4, $5, $6, now() - $7 * interval '1 minute')`,
      [caller.returning, caller.name, caller.phone, preferred, caller.patientId, appointmentId, minutesAgo],
    );
  };
  if (known) await book(slots[0], { name: known.name, phone: known.phone, patientId: known.id, returning: true }, "jak najszybciej, rano", 25);
  await book(slots[1], { name: "Karolina Nowicka", phone: "+48601234987", patientId: null, returning: false }, "wtorek albo środa", 70);
  await book(hygiene[0], { name: "Piotr Zalewski", phone: "+48698111203", patientId: null, returning: false }, "higienizacja, popołudnie", 140, true);
  await db.query(
    `INSERT INTO bot_requests (site_id, category, urgent, returning_patient, name, phone, preferred, created_at) VALUES
       ('turek', 'callback', true, true, 'Marek Wiśniewski', '+48512400311', 'jak najszybciej', now() - interval '12 minutes'),
       ('poddebice', 'other', false, null, 'Anna Kaczmarek', '+48723555019', 'po 16:00', now() - interval '3 hours')`,
  );
  await db.query(
    `INSERT INTO bot_requests (site_id, category, returning_patient, name, phone, preferred, created_at, handled_at, handled_by, outcome)
     VALUES ('turek', 'callback', true, 'Tomasz Jankowski', '+48605777120', 'jutro rano', now() - interval '1 day',
             now() - interval '20 hours', (SELECT id FROM users WHERE login = 'recepcja'), 'called')`,
  );
}

/** A few made-up posts on "Pomysły i uwagi", one in each state. Added once. */
async function demoFeedback(db: Pick<Db, "query">) {
  const has = await db.query("SELECT 1 FROM feedback_posts LIMIT 1");
  if (has.rowCount) return;
  const id = async (login: string) => (await db.query("SELECT id FROM users WHERE login = $1", [login])).rows[0]?.id ?? null;
  const [recepcja, lekarz, higienistka, bartosz] = await Promise.all(["recepcja", "lekarz", "higienistka", "bartosz"].map(id));
  const posts: [string, string, number | null, string, string, string | null, number][] = [
    ["idea", "Przy umawianiu wizyty chciałabym od razu widzieć numer telefonu pacjenta, bez otwierania karty.", recepcja, "new", "", null, 40],
    ["problem", "Na tablecie w gabinecie 2 terminarz czasem nie przewija się w dół po dotknięciu.", higienistka, "in_progress", "", null, 60 * 26],
    ["idea", "Ciemny motyw także na wydruku karty pacjenta.", lekarz, "rejected", "Wydruk zostaje jasny: ciemne tło zużywa dużo tonera i gorzej się czyta na papierze.", bartosz, 60 * 24 * 4],
    ["idea", "Liczba nieobsłużonych zgłoszeń od bota przy pozycji w menu.", recepcja, "done", "Jest od wersji z piątku: czerwona liczba przy „Od bota”.", bartosz, 60 * 24 * 9],
  ];
  for (const [kind, body, author, status, answer, answeredBy, minutesAgo] of posts) {
    await db.query(
      `INSERT INTO feedback_posts (kind, body, author_id, status, answer, answered_by, answered_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $6::int IS NULL THEN NULL ELSE now() - $7 * interval '1 minute' / 2 END,
               now() - $7 * interval '1 minute')`,
      [kind, body, author, status, answer || null, answeredBy, minutesAgo],
    );
  }
}

/** A question from Bartosz under the first post and the author's answer. Added once (also to older previews). */
async function demoFeedbackComments(db: Pick<Db, "query">) {
  const has = await db.query("SELECT 1 FROM feedback_comments LIMIT 1");
  if (has.rowCount) return;
  const post = await db.query("SELECT id FROM feedback_posts WHERE body LIKE 'Przy umawianiu wizyty%' LIMIT 1");
  if (!post.rowCount) return;
  const comments: [string, string, number][] = [
    ["bartosz", "W którym oknie: przy nowej wizycie czy też przy przesuwaniu? I numer z karty, czy ostatni, z którego dzwonił?", 30],
    ["recepcja", "Przy nowej wizycie, numer z karty. Przy przesuwaniu nie trzeba.", 20],
  ];
  for (const [login, body, minutesAgo] of comments) {
    await db.query(
      `INSERT INTO feedback_comments (post_id, author_id, body, created_at)
       VALUES ($1, (SELECT id FROM users WHERE login = $2), $3, now() - $4 * interval '1 minute')`,
      [post.rows[0].id, login, body, minutesAgo],
    );
  }
}

/** Demo logins, all with the demo password: reception, admin, Bartosz (admin who also sees the reports the
 *  clinic does not use yet), a doctor tied to the first person in the calendar, and a hygienist tied to the first
 *  hygienist (both close their own visits). "nowy" is a login made on the server with a temporary password: it
 *  must set its own at login, and is put back to the demo password at every preview start so it can be tried again. */
async function demoLogins(client: Pick<Db, "query">) {
  const people: [string, string, Role, string[]][] = [
    ["recepcja", "Recepcja (demo)", "reception", []],
    ["admin", DEMO_ADMIN_NAME, "admin", []],
    ["bartosz", "Bartosz (demo)", "admin", [HIDDEN_REPORTS]],
    ["lekarz", "Lekarz (demo)", "doctor", []],
    ["higienistka", "Higienistka (demo)", "hygienist", []],
    ["nowy", "Nowy pracownik (demo)", "reception", []],
  ];
  for (const [login, name, role, features] of people) {
    const has = await client.query("SELECT 1 FROM users WHERE login = $1", [login]);
    if (!has.rowCount) await createUser(client as Db, { login, name, role, password: DEMO_PASSWORD, features });
  }
  await client.query("UPDATE users SET password_hash = $1, must_change_password = true WHERE login = 'nowy'", [
    await hashPassword(DEMO_PASSWORD),
  ]);
  await client.query(
    `UPDATE users SET staff_id = (SELECT id FROM staff WHERE kind = 'person' AND active ORDER BY sort_order, id LIMIT 1)
      WHERE login = 'lekarz' AND staff_id IS NULL`,
  );
  await client.query(
    `UPDATE users SET staff_id = (SELECT id FROM staff WHERE kind = 'person' AND active AND (name ILIKE 'hig.%' OR title ILIKE 'higien%')
                                   ORDER BY sort_order, id LIMIT 1)
      WHERE login = 'higienistka' AND staff_id IS NULL`,
  );
}

const db = createPool();
try {
  await migrate(db);
  const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM patients");
  if (rows[0].n > 0) {
    // Only a database this script filled (it has the demo admin) may be emptied: never real clinic data.
    const demo = await db.query("SELECT 1 FROM users WHERE login = 'admin' AND name = $1", [DEMO_ADMIN_NAME]);
    if (!demo.rowCount) {
      console.error("database already has patients: demo seed only runs on an empty database");
      process.exit(1);
    }
    if (rows[0].n >= SCALE.patients) {
      await demoTreatmentNotes(db);
      await demoVersumHistory(db);
      await addVersumDemo(db);
      await demoStatistics(db);
      await demoHiddenReports(db);
      await demoLogins(db);
      await demoVisitStories(db);
      await demoSmsReminders(db);
      await demoSpecialists(db);
      await demoBotRequests(db);
      await demoPatientNotes(db);
      await demoScheduleNotes(db);
      await demoMedical(db);
      await demoTreatmentPlans(db);
      await demoFeedback(db);
      await demoFeedbackComments(db);
      await demoDuplicates(db);
      console.log("demo data already at full scale");
      process.exit(0);
    }
    console.log(`demo data: replacing the small demo set (${rows[0].n} patients)`);
  }

  // One transaction: a failed run leaves the database as it was.
  const client = await db.connect();
  const counts = await (async () => {
    try {
      await client.query("BEGIN");
      if (rows[0].n > 0) await resetDemo(client);
      const result = await seedAll(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  })();

  await addVersumDemo(db);
  await demoStatistics(db);
  await demoHiddenReports(db);
  await demoLogins(db);
  await demoVisitStories(db);
  await demoSmsReminders(db);
  await demoSpecialists(db);
  await demoBotRequests(db);
  await demoPatientNotes(db);
  await demoScheduleNotes(db);
  await demoTreatmentPlans(db);
  await demoFeedback(db);
  await demoFeedbackComments(db);
  await demoDuplicates(db);
  console.log(
    `demo data: ${counts.staff} staff, ${counts.services} services, ${counts.patients} patients, ${counts.visits} visits, logins recepcja/admin/bartosz/lekarz/higienistka/nowy`,
  );
} finally {
  await db.end();
}
