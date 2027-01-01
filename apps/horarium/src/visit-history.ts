// The story of one visit for reception: when and by whom it was booked, and every change after that
// (moved, another doctor or clinic, status, cancelled), each with who and when. Built at read time from
// what is already kept, so no visit row has to change:
// - visits booked in Horarium: the change log (audit_log) and the SMS reminders;
// - visits imported from Versum: Versum's own version history ("Wersja 1, zaktualizowana …"), which the
//   export fetched per visit and the import keeps whole in import_raw. Without it, Versum's created_at.
// Never the treatment description, notes or amounts: only that they changed.
import type { Queryable } from "./db.js";

const TZ = "Europe/Warsaw";

export type Status = "tentative" | "booked" | "confirmed" | "arrived" | "cancelled" | "no_show" | "done" | "deleted";
export interface Term {
  startsAt: string;
  endsAt: string;
}
/** One changed thing. `time` carries terms, the rest plain text (names, statuses as keys, tags). */
export type Change =
  | { field: "time"; from: Term | null; to: Term }
  | { field: "status"; from: Status | null; to: Status }
  | { field: "staff" | "site" | "service" | "patient"; from: string | null; to: string | null }
  | { field: "tags"; added: string[]; removed: string[] }
  | { field: "notes" | "description" | "payment" | "treatment" };

export interface HistoryEvent {
  at: string;
  /** Who did it; null when nobody at the clinic did (the system, the patient by SMS). */
  by: string | null;
  kind: "created" | "changed" | "reminder" | "notified" | "closed";
  /** Where it happened: in Versum before the switch-over, a patient's SMS answer, the phone bot. */
  via?: "versum" | "sms" | "bot";
  changes: Change[];
  /** A short line for things that are not a field change (an SMS not sent and why). */
  note?: string;
}

export interface VisitHistory {
  createdAt: string | null;
  createdBy: string | null;
  createdVia: "versum" | "bot" | null;
  /** Oldest first: the order in which it happened, as it is told to a patient. */
  events: HistoryEvent[];
}

// --- Versum version history (HTML) ---------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  stycznia: 1, lutego: 2, marca: 3, kwietnia: 4, maja: 5, czerwca: 6,
  lipca: 7, sierpnia: 8, września: 9, października: 10, listopada: 11, grudnia: 12,
};

const zoned = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

/** The instant of a clinic-local wall time (handles summer time). */
export function clinicTime(y: number, m: number, d: number, hh: number, mm: number): string {
  const want = Date.UTC(y, m - 1, d, hh, mm);
  let utc = want;
  for (let i = 0; i < 2; i++) {
    const p = Object.fromEntries(zoned.formatToParts(new Date(utc)).map((x) => [x.type, x.value]));
    utc += want - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  }
  return new Date(utc).toISOString();
}

const decode = (s: string) =>
  s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** "31.10.2019 08:57" → instant. */
function dotted(s: string): string | null {
  const m = /(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})/.exec(s);
  return m ? clinicTime(+m[3], +m[2], +m[1], +m[4], +m[5]) : null;
}

/** "środa, 30 października 2019 od 19:30 do 20:00" → term. */
function term(s: string): Term | null {
  const m = /(\d{1,2})\s+(\p{L}+)\s+(\d{4})\s+od\s+(\d{1,2}):(\d{2})\s+do\s+(\d{1,2}):(\d{2})/u.exec(squash(s));
  const month = m && MONTHS[m[2].toLowerCase()];
  if (!m || !month) return null;
  const startsAt = clinicTime(+m[3], month, +m[1], +m[4], +m[5]);
  let endsAt = clinicTime(+m[3], month, +m[1], +m[6], +m[7]);
  if (endsAt <= startsAt) endsAt = new Date(new Date(endsAt).getTime() + 86_400_000).toISOString();
  return { startsAt, endsAt };
}

const VERSUM_STATUS: Record<string, Status> = {
  oczekująca: "booked",
  sfinalizowana: "done",
  odwołana: "cancelled",
  usunięto: "deleted",
  usunięta: "deleted",
};

const SITE_SUFFIXES: [RegExp, string][] = [
  [/\s+Turek$/i, "turek"],
  [/\s+Podd[eę]bice$/i, "poddebice"],
];

/** Versum entries without a clinic in the name, and where the clinic says they worked (Bartosz, 30.11). */
const STAFF_WITHOUT_SUFFIX = new Map([
  ["Stanisław Budecki", { name: "Stanisław Budecki", siteId: "turek" }],
  ["Mariusz Drobnik", { name: "Mariusz Drobnik", siteId: "poddebice" }],
  // Second calendars of the same two people (Bartosz, 30.11).
  ["Paweł Trumpus MIT", { name: "Paweł Trumpus", siteId: "turek" }],
  ["Bartosz Matusiak DentaPlus", { name: "Bartosz Matusiak", siteId: "poddebice" }],
]);

function splitStaffName(clean: string): { name: string; siteId: string } | undefined {
  for (const [suffix, siteId] of SITE_SUFFIXES) if (suffix.test(clean)) return { name: clean.replace(suffix, "").trim(), siteId };
  return STAFF_WITHOUT_SUFFIX.get(clean);
}

/** Versum names people with their clinic ("Anna Nowak Turek"); the person and the clinic, apart. */
function person(raw: string, sites: Map<string, string>): { name: string; site: string | null } {
  const clean = squash(raw);
  const split = splitStaffName(clean);
  return split ? { name: split.name, site: sites.get(split.siteId) ?? split.siteId } : { name: clean, site: null };
}

export interface VersumVersion {
  number: number;
  at: string | null;
  by: string | null;
  time: Term | null;
  status: Status | null;
  patient: string | null;
  staff: string[];
  site: string | null;
  services: string[];
  tags: string[];
  /** Compared only, never shown: the text itself stays out of the history. */
  description: string;
  paid: string;
}

/** Every version Versum lists for a visit, oldest first, and when reminders were sent. */
export function parseVersumVersions(html: string, sites = new Map<string, string>()): { versions: VersumVersion[]; reminders: string[] } {
  const versions: VersumVersion[] = [];
  const blocks = html.split(/<h2>/).slice(1);
  const reminders: string[] = [];
  for (const block of blocks) {
    const head = /^Wersja\s+(\d+),\s*zaktualizowana\s+([^<]*)<\/h2>/.exec(block);
    const rows = new Map<string, string>();
    for (const m of block.matchAll(/<td class='key'>([\s\S]*?)<\/td>\s*<td class='value[^']*'>([\s\S]*?)<\/td>/g)) {
      rows.set(squash(decode(m[1])).replace(/:$/, ""), m[2]);
    }
    if (!head) {
      // "Przypomnienie": "Wysłano: 18.05.2020 13:00" when a reminder went out.
      const sent = rows.get("Wysłano");
      const at = sent && dotted(decode(sent));
      if (at) reminders.push(at);
      continue;
    }
    const updated = decode(rows.get("Ostatnia aktualizacja") ?? "");
    const byMatch = /przez\s+([\s\S]+)$/.exec(updated);
    const servicesHtml = rows.get("Wybrane usługi") ?? "";
    const items = [...servicesHtml.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => decode(m[1]));
    const staff: string[] = [];
    let site: string | null = null;
    const services: string[] = [];
    for (const item of items) {
      const lines = item.split("\n").map(squash).filter(Boolean);
      if (lines[0]) services.push(lines[0].replace(/\s*\(\d+\s*min\)$/, ""));
      const who = lines.findIndex((l) => /^Pracownik:/.test(l));
      const raw = who < 0 ? "" : lines[who].replace(/^Pracownik:\s*/, "") || lines[who + 1] || "";
      if (raw) {
        const p = person(raw, sites);
        if (!staff.includes(p.name)) staff.push(p.name);
        site ??= p.site;
      }
    }
    const tagsHtml = rows.get("Etykiety") ?? "";
    const tags = [...tagsHtml.matchAll(/<span[^>]*class='tag[^']*'>([\s\S]*?)<\/span>/g)].map((m) => squash(decode(m[1])));
    const status = squash(decode(rows.get("Status wizyty") ?? "")).toLowerCase();
    const patient = squash(decode(rows.get("Pacjent") ?? ""));
    versions.push({
      number: Number(head[1]),
      at: dotted(updated) ?? dotted(head[2]),
      by: byMatch ? person(byMatch[1], sites).name : null,
      time: term(decode(rows.get("Termin") ?? "")),
      status: VERSUM_STATUS[status] ?? null,
      patient: patient && patient !== "brak" ? patient : null,
      staff,
      site,
      services,
      tags,
      description: squash(decode(rows.get("Dodatkowy opis") ?? "")),
      paid: squash(decode(rows.get("Zapłacono") ?? "")),
    });
  }
  versions.sort((a, b) => a.number - b.number);
  return { versions, reminders: reminders.sort() };
}

const sameTerm = (a: Term | null, b: Term | null) => a?.startsAt === b?.startsAt && a?.endsAt === b?.endsAt;
const list = (xs: string[]) => xs.join(", ") || null;

/** What changed from one Versum version to the next, in the order reception reads it. */
export function diffVersions(prev: VersumVersion, next: VersumVersion): Change[] {
  const changes: Change[] = [];
  if (next.time && !sameTerm(prev.time, next.time)) changes.push({ field: "time", from: prev.time, to: next.time });
  if (list(prev.staff) !== list(next.staff)) changes.push({ field: "staff", from: list(prev.staff), to: list(next.staff) });
  if (prev.site !== next.site && next.site) changes.push({ field: "site", from: prev.site, to: next.site });
  if (next.status && prev.status !== next.status) changes.push({ field: "status", from: prev.status, to: next.status });
  const added = next.tags.filter((t) => !prev.tags.includes(t));
  const removed = prev.tags.filter((t) => !next.tags.includes(t));
  if (added.length || removed.length) changes.push({ field: "tags", added, removed });
  if (list(prev.services) !== list(next.services)) changes.push({ field: "service", from: list(prev.services), to: list(next.services) });
  if (prev.patient !== next.patient) changes.push({ field: "patient", from: prev.patient, to: next.patient });
  if (prev.description !== next.description) changes.push({ field: "description" });
  if (prev.paid !== next.paid) changes.push({ field: "payment" });
  return changes;
}

/** Versum's history as events: version 1 is the booking, every later version what it changed. */
export function versumEvents(html: string, sites?: Map<string, string>): HistoryEvent[] {
  const { versions, reminders } = parseVersumVersions(html, sites);
  const events: HistoryEvent[] = [];
  versions.forEach((v, i) => {
    if (!v.at) return;
    if (i === 0) {
      events.push({ at: v.at, by: v.by, kind: "created", via: "versum", changes: [] });
      return;
    }
    const changes = diffVersions(versions[i - 1], v);
    // Versum adds a version for things it does not show (a reminder setting): nothing to tell then.
    if (changes.length) events.push({ at: v.at, by: v.by, kind: "changed", via: "versum", changes });
  });
  for (const at of reminders) events.push({ at, by: null, kind: "reminder", via: "versum", changes: [] });
  return events;
}

// --- Horarium change log ---------------------------------------------------------------------------------

interface Names {
  staff: Map<number, string>;
  sites: Map<string, string>;
  services: Map<number, string>;
  /** Patients named in "zamień pacjenta" entries (the log keeps their ids only). */
  patients?: Map<number, string>;
}

type Logged = { at: Date; action: string; changes: Record<string, unknown> | null; user_name: string | null };

const isStatus = (s: unknown): s is Status => typeof s === "string" && ["tentative", "booked", "confirmed", "arrived", "cancelled", "no_show", "done", "deleted"].includes(s);

/** Field changes from an "appointment.update" entry: before/after when it has them, else what older entries kept. */
function updateChanges(c: Record<string, unknown>, names: Names): Change[] {
  const before = (c.before ?? {}) as Record<string, unknown>;
  const after = (c.after ?? {}) as Record<string, unknown>;
  const fields = Array.isArray(c.fields) ? (c.fields as string[]) : [];
  const changes: Change[] = [];
  const has = (k: string) => k in after || (!c.after && fields.includes(k));
  if ("startsAt" in after || "endsAt" in after) {
    const from = before.startsAt ? { startsAt: String(before.startsAt), endsAt: String(before.endsAt) } : null;
    changes.push({ field: "time", from, to: { startsAt: String(after.startsAt), endsAt: String(after.endsAt) } });
  } else if (!c.after && typeof c.startsAt === "string") {
    // Logged before this history existed: the new start only.
    changes.push({ field: "time", from: null, to: { startsAt: c.startsAt, endsAt: c.startsAt } });
  }
  const name = <K>(map: Map<K, string>, v: unknown) => (v == null ? null : (map.get(v as K) ?? String(v)));
  if ("staffId" in after) changes.push({ field: "staff", from: name(names.staff, before.staffId), to: name(names.staff, after.staffId) });
  if ("siteId" in after) changes.push({ field: "site", from: name(names.sites, before.siteId), to: name(names.sites, after.siteId) });
  const status = c.after ? after.status : c.status;
  if (isStatus(status)) changes.push({ field: "status", from: isStatus(before.status) ? before.status : null, to: status });
  if ("serviceId" in after) changes.push({ field: "service", from: name(names.services, before.serviceId), to: name(names.services, after.serviceId) });
  else if ("title" in after) changes.push({ field: "service", from: (before.title as string) ?? null, to: (after.title as string) ?? null });
  if ("patientId" in after) {
    changes.push({ field: "patient", from: name(names.patients ?? new Map(), before.patientId), to: name(names.patients ?? new Map(), after.patientId) });
  }
  if (c.notesChanged || has("notes")) changes.push({ field: "notes" });
  if (has("treatmentNotes")) changes.push({ field: "treatment" });
  if (!c.after) {
    // Older entries name the fields only.
    if (fields.includes("staffId")) changes.push({ field: "staff", from: null, to: null });
    if (fields.includes("siteId")) changes.push({ field: "site", from: null, to: null });
    if (fields.includes("serviceId") || fields.includes("title")) changes.push({ field: "service", from: null, to: null });
  }
  return changes;
}

const NOT_SENT = "SMS o nowym terminie nie został wysłany";

function logEvent(row: Logged, names: Names): HistoryEvent | null {
  const at = row.at.toISOString();
  const c = row.changes ?? {};
  const via = c.via === "sms" ? ("sms" as const) : c.via === "bot" ? ("bot" as const) : undefined;
  switch (row.action) {
    case "appointment.create":
      return { at, by: row.user_name, kind: "created", ...(c.source === "bot" ? { via: "bot" as const } : {}), changes: [] };
    case "appointment.update": {
      const changes = updateChanges(c, names);
      // "Bez SMS" switched on or off for this visit: a line of its own, no field to compare.
      if (!changes.length && typeof c.noSms === "boolean") {
        return { at, by: row.user_name, kind: "changed", changes, note: c.noSms ? "Wyłączono SMS dla tej wizyty" : "Włączono z powrotem SMS dla tej wizyty" };
      }
      if (!changes.length) return null;
      const note =
        c.via === "sms"
          ? c.why === "no_reply"
            ? "Brak odpowiedzi na przypomnienie SMS"
            : c.why === "call_check"
              ? "Odpowiedź pacjenta na SMS po przerwanej rozmowie z botem"
              : "Odpowiedź pacjenta na przypomnienie SMS"
          : c.via === "bot"
            ? "Pacjent w rozmowie z Recepcją AI"
            : undefined;
      return { at, by: row.user_name, kind: "changed", ...(via ? { via } : {}), changes, ...(note ? { note } : {}) };
    }
    case "appointment.checkout":
      return { at, by: row.user_name, kind: "closed", changes: [{ field: "status", from: null, to: "done" }] };
    case "appointment.notify":
      return {
        at,
        by: row.user_name,
        kind: "notified",
        changes: [],
        note: c.sent
          ? "Wysłano pacjentowi SMS z nowym terminem"
          : c.unknown
            ? `Nie wiadomo, czy SMS o nowym terminie wyszedł: ${c.reason}`
            : `${NOT_SENT}${c.reason ? `: ${c.reason}` : ""}`,
      };
    default:
      return null;
  }
}

// --- Putting it together --------------------------------------------------------------------------------

/** The history of one visit, or null when there is no such visit. */
export async function visitHistory(db: Queryable, appointmentId: number): Promise<VisitHistory | null> {
  const visit = (
    await db.query(
      `SELECT a.id, a.source, a.created_at, u.name AS created_by_name,
              (SELECT r.data FROM import_refs f JOIN import_raw r ON r.source = f.source AND r.entity = f.entity AND r.source_id = f.source_id
                WHERE f.entity = 'appointment' AND f.entity_id = a.id AND f.source = 'versum' LIMIT 1) AS versum
         FROM appointments a LEFT JOIN users u ON u.id = a.created_by
        WHERE a.id = $1`,
      [appointmentId],
    )
  ).rows[0];
  if (!visit) return null;

  const [staff, sites, services, log, reminders] = await Promise.all([
    db.query("SELECT id, name FROM staff"),
    db.query("SELECT id, name FROM sites"),
    db.query("SELECT id, name FROM services"),
    db.query<Logged>(
      `SELECT l.at, l.action, l.changes, u.name AS user_name
         FROM audit_log l LEFT JOIN users u ON u.id = l.user_id
        WHERE l.entity = 'appointment' AND l.entity_id = $1
        ORDER BY l.at, l.id`,
      [String(appointmentId)],
    ),
    db.query<{ sent_at: Date }>(
      "SELECT sent_at FROM sms_reminders WHERE appointment_id = $1 AND sent_at IS NOT NULL ORDER BY sent_at",
      [appointmentId],
    ),
  ]);
  // Patients swapped in or out of this visit, by the ids its log entries keep.
  const patientIds = new Set<number>();
  for (const row of log.rows) {
    for (const side of ["before", "after"] as const) {
      const id = (row.changes?.[side] as Record<string, unknown> | undefined)?.patientId;
      if (typeof id === "number") patientIds.add(id);
    }
  }
  const patients = patientIds.size
    ? await db.query("SELECT id, first_name || ' ' || last_name AS name FROM patients WHERE id = ANY($1::int[])", [[...patientIds]])
    : { rows: [] as { id: number; name: string }[] };
  const names: Names = {
    staff: new Map(staff.rows.map((r) => [r.id, r.name])),
    sites: new Map(sites.rows.map((r) => [r.id, r.name])),
    services: new Map(services.rows.map((r) => [r.id, r.name])),
    patients: new Map(patients.rows.map((r) => [r.id, r.name])),
  };

  const events: HistoryEvent[] = [];
  const raw = visit.versum as { versions?: string | null; calendar?: { created_at?: string }[]; screen?: { events?: { created_at?: string }[] } } | null;
  if (raw?.versions) events.push(...versumEvents(raw.versions, names.sites));
  if (raw && !events.some((e) => e.kind === "created")) {
    // No version history in the export: Versum's own creation time, without who.
    const created = raw.screen?.events?.[0]?.created_at ?? raw.calendar?.[0]?.created_at;
    if (created) events.push({ at: new Date(created).toISOString(), by: null, kind: "created", via: "versum", changes: [] });
  }
  for (const row of log.rows) {
    const e = logEvent(row, names);
    if (e) events.push(e);
  }
  for (const r of reminders.rows) events.push({ at: r.sent_at.toISOString(), by: null, kind: "reminder", changes: [] });
  if (!events.some((e) => e.kind === "created") && visit.source !== "import") {
    // Booked before the change log or by the demo seed: the row's own time and author.
    events.push({
      at: (visit.created_at as Date).toISOString(),
      by: visit.created_by_name ?? null,
      kind: "created",
      ...(visit.source === "bot" ? { via: "bot" as const } : {}),
      changes: [],
    });
  }
  // The booking first even when a log entry shares its minute, then by time.
  events.sort((a, b) => (a.kind === "created" ? -1 : 0) - (b.kind === "created" ? -1 : 0) || a.at.localeCompare(b.at));
  const created = events.find((e) => e.kind === "created");
  return {
    createdAt: created?.at ?? null,
    createdBy: created?.by ?? null,
    createdVia: created?.via === "versum" || created?.via === "bot" ? created.via : null,
    events,
  };
}
