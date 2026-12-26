// Versum patient import: turns one record of the NDJSON file written by
// scripts/versum/extract-patients.js into Horarium patient columns, and writes it to the database.
// Every patient is linked in import_refs ('versum', 'patient', <Versum customer id>), so a second run
// updates the same rows and the visit-history import can find the patient by its Versum id.
import { audit, type Queryable } from "./db.js";
import { inBatches } from "./import-batches.js";
import { normalizePhone } from "./phone.js";

export interface VersumPatientRecord {
  id: string;
  missing?: boolean;
  fields?: Record<string, string | boolean | string[]>;
  labels?: Record<string, string | string[]>;
  agreements?: Record<string, "notice" | boolean>;
  shown?: Record<string, string>;
  fetchedAt?: string;
}

/** Versum's consent "Wyrażam zgodę ... w celu przesyłania informacji handlowych" (e-mail and phone). */
export const VERSUM_MARKETING_AGREEMENT = "37520";

/** Versum's health checkboxes, by form field, with the label shown on the card. */
export const VERSUM_MEDICAL_FLAGS: Record<string, string> = {
  pregnancy: "Ciąża",
  heart_disease: "Choroby serca",
  hypertension: "Nadciśnienie",
  thyroid_disease: "Choroby tarczycy",
  diabetes: "Cukrzyca",
  epilepsy: "Epilepsja",
  jaundice: "Żółtaczka",
  anesthesia: "Podawano znieczulenie",
};

export interface MappedPatient {
  first_name: string;
  last_name: string;
  phone: string | null;
  email: string | null;
  birth_date: string | null;
  medical_flags: string[];
  description: string | null;
  sms_consent: boolean;
  /** "Brak przypomnienia": Versum's "Wysyłaj przypomnienia SMS" unticked. */
  no_reminders: boolean;
  email_consent: boolean;
  marketing_consent: boolean;
  gender: "female" | "male" | null;
  pesel: string | null;
  card_number: string | null;
  tax_id: string | null;
  street: string | null;
  house_number: string | null;
  unit_number: string | null;
  postal_code: string | null;
  city: string | null;
  province: string | null;
  country: string | null;
  name_day: string | null;
  patient_groups: string[];
  origin: string | null;
  /** Clinic-local "YYYY-MM-DD HH:MM", converted in SQL. */
  created_at: string | null;
  updated_at: string | null;
}

const text = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s === "" ? null : s;
};
/** Like text(), but keeps line breaks (the description is Markdown). */
const longText = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/\r\n?/g, "\n").trim();
  return s === "" ? null : s;
};
const pad = (n: number) => String(n).padStart(2, "0");

/** "16.10.2019 00:00" (clinic time, as Versum shows it) -> "2019-10-16 00:00". */
export function versumDateTime(v: string | undefined): string | null {
  const m = v?.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  return `${m[3]}-${pad(+m[2])}-${pad(+m[1])} ${pad(+(m[4] ?? 0))}:${m[5] ?? "00"}`;
}

function validDate(y: number, m: number, d: number): boolean {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** The phone as Versum stores it: "mobile" is already international (+48…); fall back to the bare number. */
function versumPhone(f: Record<string, unknown>): { raw: string | null; phone: string | null } {
  const raw = text(f.mobile) ?? text(f.phone_number);
  return { raw, phone: raw ? normalizePhone(raw) : null };
}

export function mapVersumPatient(rec: VersumPatientRecord): MappedPatient {
  const f = rec.fields ?? {};
  const labels = rec.labels ?? {};
  const shown = rec.shown ?? {};

  const first = text(f.firstname) ?? "";
  let last = text(f.lastname) ?? "";
  if (!first && !last) last = "(brak nazwiska)";

  const year = Number(f.birth_date_year);
  const month = Number(f.birth_date_month);
  const day = Number(f.birth_date_day);
  const birth = year && month && day && validDate(year, month, day) ? `${year}-${pad(month)}-${pad(day)}` : null;

  const ndMonth = Number(f.name_day_month);
  const ndDay = Number(f.name_day_day);
  const nameDay = ndMonth && ndDay && validDate(2000, ndMonth, ndDay) ? `${pad(ndMonth)}-${pad(ndDay)}` : null;

  const flags = Object.entries(VERSUM_MEDICAL_FLAGS)
    .filter(([key]) => f[key] === true)
    .map(([, label]) => label);
  const allergies = text(f.allergies);
  if (allergies) flags.push(`Alergie: ${allergies}`);
  const other = text(f.other_disease);
  if (other) flags.push(`Inne choroby: ${other}`);

  const groups = labels["customer_group_ids[]"];

  return {
    first_name: first,
    last_name: last,
    phone: versumPhone(f).phone,
    email: text(f.email)?.toLowerCase() ?? null,
    birth_date: birth,
    medical_flags: flags,
    description: longText(f.description),
    sms_consent: f.send_reminder_sms === true,
    no_reminders: f.send_reminder_sms === false,
    email_consent: f.send_reminder_email === true,
    marketing_consent: rec.agreements?.[VERSUM_MARKETING_AGREEMENT] === true,
    gender: f.gender === "female" || f.gender === "male" ? f.gender : null,
    pesel: text(f.pesel)?.replace(/\s/g, "") ?? null,
    card_number: text(f.card),
    tax_id: text(f.tax_id),
    street: text(f.street_name),
    house_number: text(f.house_number),
    unit_number: text(f.unit_number),
    postal_code: text(f.zip_code),
    city: text(f.city),
    province: text(labels.province_id),
    country: text(f.country_iso2)?.toUpperCase() ?? null,
    name_day: nameDay,
    patient_groups: Array.isArray(groups) ? groups.map((g) => g.trim()).filter(Boolean) : [],
    origin: text(labels.customer_origin_id),
    created_at: versumDateTime(shown["Data dodania"]),
    updated_at: versumDateTime(shown["Ostatnia modyfikacja"]),
  };
}

const COLUMNS = [
  "first_name", "last_name", "phone", "email", "birth_date", "medical_flags", "description",
  "sms_consent", "email_consent", "marketing_consent", "gender", "pesel", "card_number", "tax_id",
  "street", "house_number", "unit_number", "postal_code", "city", "province", "country", "name_day",
  "patient_groups", "origin",
] as const;

export interface ImportResult {
  created: number;
  updated: number;
  /** Cards the import would not change, not rewritten. */
  unchanged: number;
  skipped: number;
  referrals: number;
  problems: { id: string; problem: string }[];
}

interface ReadCard {
  id: string;
  rec: VersumPatientRecord;
  p: MappedPatient;
}

/**
 * Which of these cards already hold exactly what the UPDATE below would write, by position, with their
 * Horarium id. A card without "Data dodania" is never one of them: its created_at is set to now().
 */
async function unchangedCards(db: Queryable, cards: ReadCard[]): Promise<Map<number, number>> {
  if (!cards.length) return new Map();
  const warsaw = (v: string | null) => v && `${v} Europe/Warsaw`;
  // The new values as rows of patients; "id" carries the position in the batch.
  const rows = cards.map(({ rec, p }, i) => ({
    ...p,
    id: i + 1,
    import_data: rec,
    created_at: warsaw(p.created_at),
    updated_at: warsaw(p.updated_at),
  }));
  const compared = [...COLUMNS, "import_data", "created_at"];
  const { rows: same } = await db.query<{ i: number; patient_id: number }>(
    `SELECT v.id - 1 AS i, p.id AS patient_id
       FROM json_populate_recordset(NULL::patients, $1::json) v
       -- OFFSET 0: always look the card up by its key, never plan a read of all of them for every batch.
       CROSS JOIN LATERAL (
         SELECT * FROM patients
          WHERE id = (SELECT entity_id FROM import_refs WHERE source = 'versum' AND entity = 'patient' AND source_id = ($2::text[])[v.id])
         OFFSET 0
       ) p
      WHERE (${compared.map((c) => `p.${c}`).join(", ")}) IS NOT DISTINCT FROM (${compared.map((c) => `v.${c}`).join(", ")})
        AND p.updated_at = coalesce(v.updated_at, p.updated_at)
        AND (p.no_reminders OR NOT v.no_reminders)`,
    [JSON.stringify(rows), cards.map((c) => c.id)],
  );
  return new Map(same.map((r) => [r.i, r.patient_id]));
}

/**
 * Write the records. Re-running updates the patients imported earlier (Versum stays the source until
 * the switch), so run the final import before reception starts editing cards in Horarium.
 * A card that already holds these values is left alone, without a change-log entry; with force it is rewritten too.
 */
export async function importVersumPatients(
  db: Queryable,
  records: Iterable<VersumPatientRecord> | AsyncIterable<VersumPatientRecord>,
  opts: { force?: boolean } = {},
): Promise<ImportResult> {
  const result: ImportResult = { created: 0, updated: 0, unchanged: 0, skipped: 0, referrals: 0, problems: [] };
  const referrals: [string, string][] = [];
  const n = COLUMNS.length;
  const createdAt = `coalesce(($${n + 2})::timestamp AT TIME ZONE 'Europe/Warsaw', now())`;
  const updatedAt = `coalesce(($${n + 3})::timestamp AT TIME ZONE 'Europe/Warsaw', now())`;

  for await (const batch of inBatches(records)) {
    const cards: ReadCard[] = [];
    for (const rec of batch) {
      if (!rec?.id || rec.missing || !rec.fields) result.skipped++;
      else cards.push({ id: String(rec.id), rec, p: mapVersumPatient(rec) });
    }
    const unchanged = opts.force ? new Map<number, number>() : await unchangedCards(db, cards);
    // Cards written since the check above: a patient listed twice in the file is compared too early.
    const written = new Set<number>();
    for (const [i, { id, rec, p }] of cards.entries()) {
      const { raw, phone } = versumPhone(rec.fields!);
      if (raw && !phone) result.problems.push({ id, problem: "telefon nie do odczytania, zostaje tylko w import_data" });

      const referrer = text(rec.fields!.recommendation_customer_id);
      if (referrer) referrals.push([id, referrer]);
      const same = unchanged.get(i);
      if (same !== undefined && !written.has(same)) {
        result.unchanged++;
        continue;
      }

      const values = [...COLUMNS.map((c) => p[c]), JSON.stringify(rec), p.created_at, p.updated_at, p.no_reminders];
      const ref = await db.query<{ entity_id: number }>(
        "SELECT entity_id FROM import_refs WHERE source = 'versum' AND entity = 'patient' AND source_id = $1",
        [id],
      );
      let patientId: number;
      if (ref.rows[0]) {
        patientId = ref.rows[0].entity_id;
        await db.query(
          `UPDATE patients SET ${COLUMNS.map((c, i) => `${c} = $${i + 1}`).join(", ")},
                  import_data = $${n + 1}, created_at = ${createdAt}, updated_at = ${updatedAt},
                  -- Only ever switched on: a "brak przypomnienia" set in Horarium survives a re-import.
                  no_reminders = no_reminders OR $${n + 4}
            WHERE id = $${n + 5}`,
          [...values, patientId],
        );
        result.updated++;
      } else {
        const { rows } = await db.query<{ id: number }>(
          `INSERT INTO patients (${COLUMNS.join(", ")}, import_data, created_at, updated_at, no_reminders)
           VALUES (${COLUMNS.map((_, i) => `$${i + 1}`).join(", ")}, $${n + 1}, ${createdAt}, ${updatedAt}, $${n + 4})
           RETURNING id`,
          values,
        );
        patientId = rows[0].id;
        await db.query(
          "INSERT INTO import_refs (source, entity, source_id, entity_id) VALUES ('versum', 'patient', $1, $2)",
          [id, patientId],
        );
        result.created++;
      }
      await audit(db, null, "patient.import", "patient", patientId, { source: "versum", sourceId: id });
      written.add(patientId);
    }
  }

  // "Osoba polecająca" points at another Versum patient, so link it once everyone is in.
  // Two plain lookups, not a join: right after the first import there are no statistics to plan a join with.
  const { rows: refs } = await db.query<{ source_id: string; entity_id: number }>(
    "SELECT source_id, entity_id FROM import_refs WHERE source = 'versum' AND entity = 'patient' AND source_id = ANY($1)",
    [referrals.flat()],
  );
  const patientIds = new Map(refs.map((r) => [r.source_id, r.entity_id]));
  const { rows: stored } = await db.query<{ id: number; referrer: number | null }>(
    "SELECT id, referred_by_patient_id AS referrer FROM patients WHERE id = ANY($1)",
    [referrals.map(([patient]) => patientIds.get(patient) ?? null)],
  );
  const linked = new Map(stored.map((r) => [r.id, r.referrer]));
  for (const [patient, referrer] of referrals) {
    const patientId = patientIds.get(patient);
    const referrerId = patientIds.get(referrer);
    if (!patientId || !referrerId || patientId === referrerId || !linked.has(patientId)) {
      result.problems.push({ id: patient, problem: `osoba polecająca ${referrer} nie znaleziona` });
      continue;
    }
    result.referrals++;
    if (!opts.force && linked.get(patientId) === referrerId) continue;
    await db.query("UPDATE patients SET referred_by_patient_id = $2 WHERE id = $1", [patientId, referrerId]);
    linked.set(patientId, referrerId);
  }
  return result;
}
