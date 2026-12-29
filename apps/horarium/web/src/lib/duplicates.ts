import type { DuplicateReason, MergeChoiceField, MergeSide } from "./api.ts";

/** A name compared as the server compares it: lower case, Polish letters without marks, letters only. */
export function normName(name: string): string {
  return name
    .toLowerCase()
    .replace(/ł/g, "l")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z]/g, "");
}

/** The same first name and surname (case, Polish marks and spaces aside). */
export function sameName(a: { firstName: string; lastName: string }, b: { firstName: string; lastName: string }): boolean {
  const first = normName(a.firstName);
  const last = normName(a.lastName);
  return first !== "" && last !== "" && first === normName(b.firstName) && last === normName(b.lastName);
}

export const REASON_LABELS: Record<DuplicateReason, string> = {
  pesel: "ten sam PESEL",
  phone: "to samo imię, nazwisko i telefon",
  name: "to samo imię i nazwisko, wizyty w różnych latach",
};

export const FIELD_LABELS: Record<MergeChoiceField, string> = {
  firstName: "Imię",
  lastName: "Nazwisko",
  phone: "Telefon",
  email: "E-mail",
  birthDate: "Data urodzenia",
  gender: "Płeć",
  pesel: "PESEL",
  cardNumber: "Numer karty",
  taxId: "NIP",
  street: "Ulica",
  houseNumber: "Numer domu",
  unitNumber: "Numer lokalu",
  postalCode: "Kod pocztowy",
  city: "Miasto",
  province: "Województwo",
  country: "Kraj",
  nameDay: "Imieniny",
  origin: "Skąd przyszedł",
  smsConsent: "Zgoda na SMS",
  emailConsent: "Zgoda na e-mail",
  marketingConsent: "Zgoda marketingowa",
  noReminders: "Bez przypomnień",
};

const FLAGS = new Set<MergeChoiceField>(["smsConsent", "emailConsent", "marketingConsent", "noReminders"]);

type Value = string | boolean | null;
const blank = (v: Value) => v === null || (typeof v === "string" && v.trim() === "");

/** The same value written differently: a phone by its last nine digits, text without case and extra spaces. */
function sameValue(field: MergeChoiceField, a: Value, b: Value): boolean {
  if (field === "phone") return String(a).replace(/\D/g, "").slice(-9) === String(b).replace(/\D/g, "").slice(-9);
  if (typeof a === "string" && typeof b === "string") return a.trim().toLowerCase() === b.trim().toLowerCase();
  return a === b;
}

/**
 * What a merge does with the fields: `choose`, where both cards have a different value and reception picks one;
 * `filled`, empty on the card kept and taken from the other one without asking.
 */
export function compareCards(kept: MergeSide, other: MergeSide): { choose: MergeChoiceField[]; filled: MergeChoiceField[] } {
  const choose: MergeChoiceField[] = [];
  const filled: MergeChoiceField[] = [];
  for (const field of Object.keys(FIELD_LABELS) as MergeChoiceField[]) {
    const a = kept.fields[field] ?? null;
    const b = other.fields[field] ?? null;
    if (FLAGS.has(field)) {
      if (Boolean(a) !== Boolean(b)) choose.push(field);
    } else if (!blank(b)) {
      if (blank(a)) filled.push(field);
      else if (!sameValue(field, a, b)) choose.push(field);
    }
  }
  return { choose, filled };
}

const dateFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

/** A field's value as the merge dialog shows it. */
export function fieldText(field: MergeChoiceField, value: Value): string {
  if (FLAGS.has(field)) return value ? "tak" : "nie";
  if (blank(value)) return "—";
  if (field === "gender") return value === "female" ? "kobieta" : value === "male" ? "mężczyzna" : String(value);
  if (field === "birthDate") return dateFmt.format(new Date(`${String(value).slice(0, 10)}T12:00:00Z`));
  return String(value);
}

/** "12 wizyt", "1 wizyta", "3 wizyty": Polish plurals for the merge summary. */
export function plural(n: number, one: string, few: string, many: string): string {
  const last = n % 10;
  const lastTwo = n % 100;
  const word = n === 1 ? one : last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14) ? few : many;
  return `${n} ${word}`;
}
