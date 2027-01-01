// A dozen made-up cards with everything a card can show (Opis, address, PESEL-less details, dental diagram,
// photos and a file), marked as imported like the real ones. Added once.
import type { Db } from "../src/db.js";

const PEOPLE = [
  ["Halina", "Wierzbięta", "female"], ["Zdzisław", "Pomorski", "male"], ["Genowefa", "Ostrowiak", "female"],
  ["Ryszard", "Kmiecik", "male"], ["Bożena", "Lipińska-Ruta", "female"], ["Czesław", "Mrozik", "male"],
  ["Irena", "Sobańska", "female"], ["Waldemar", "Tokarczyk", "male"], ["Teresa", "Gackowska", "female"],
  ["Leszek", "Bartnicki", "male"], ["Danuta", "Krzemińska", "female"], ["Eugeniusz", "Wolański", "male"],
] as const;
const DESCRIPTIONS = [
  "Pacjentka boi się borowania, prosi o znieczulenie przy każdym zabiegu.",
  "Preferuje wizyty po 15:00 (praca zmianowa).\nPłaci zawsze kartą.",
  "Leczenie ortodontyczne zakończone 2021, retainer górny.",
  "Przychodzi z wnukiem, umawiać wizyty jedna po drugiej.",
  "Prosi o kontakt tylko SMS, nie odbiera nieznanych numerów.",
  "Wrażliwe szyjki zębowe, pasta znieczulająca przed skalingiem.",
];
const ADDRESSES = [
  ["Kaliska", "62-700", "Turek"], ["Łęczycka", "99-200", "Poddębice"], ["Polna", "62-704", "Kawęczyn"],
  ["Kolejowa", "62-720", "Brudzew"], ["Zielona", "99-210", "Uniejów"],
] as const;
/** Plain one-colour PNGs standing in for photos from a gallery. */
const PHOTOS = [
  ["przed-leczeniem.png", "Przed leczeniem", "iVBORw0KGgoAAAANSUhEUgAAAKAAAAB4CAIAAAD6wG44AAAAz0lEQVR42u3RAQ0AAAjDsPuXghAkoAcfT5MpWHM7Ki4WABZgARZgARZgAQYswAIswAIswAIMWIAFWIAFWIAFWIABC7AAC7AAC7AAAxZgARZgARZgAQYswAIswAIswAIswIAFWIAFWIAFWIABC7AAC7AAC7AAA3YBsAALsAALsAALMGABFmABFmABFmDAAizAAizAAizAAgxYgAVYgAVYgAUYsAALsAALsAALMGABFmABFmABFmABBizAAizAAizAAgxYgAVYgAVYgAUYsAvNPcudi/cKB7NpAAAAAElFTkSuQmCC"],
  ["po-leczeniu.png", "Po leczeniu", "iVBORw0KGgoAAAANSUhEUgAAAKAAAAB4CAIAAAD6wG44AAAAz0lEQVR42u3RQQ0AAAgDsfnXiAAeiMDH0uQUXHM7Ki4WABZgARZgARZgAQYswAIswAIswAIMWIAFWIAFWIAFWIABC7AAC7AAC7AAAxZgARZgARZgAQYswAIswAIswAIswIAFWIAFWIAFWIABC7AAC7AAC7AAA3YBsAALsAALsAALMGABFmABFmABFmDAAizAAizAAizAAgxYgAVYgAVYgAUYsAALsAALsAALMGABFmABFmABFmABBizAAizAAizAAgxYgAVYgAVYgAUYsAvNPQ0pm8iC9rrhAAAAAElFTkSuQmCC"],
] as const;
/** [patient, tooth, surface, diagnosis, treatment, day] */
const TEETH = [
  [0, 16, "16kor", "Próchnica", null, "2024-02-12"],
  [0, 16, "16P1", null, "Wypełnienie ubytku ostateczne", "2024-02-26"],
  [0, 46, "46kor", "Ząb do usunięcia", null, "2024-03-04"],
  [2, 21, "21P5", "Wypełnienie", null, "2023-11-20"],
] as const;

export async function addDemoCards(db: Db) {
  const done = await db.query("SELECT 1 FROM patients WHERE import_data IS NOT NULL LIMIT 1");
  if (done.rowCount) return;
  const ids: number[] = [];
  for (const [i, [first, last, gender]] of PEOPLE.entries()) {
    const [street, zip, city] = ADDRESSES[i % ADDRESSES.length] ?? ADDRESSES[0];
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO patients (first_name, last_name, gender, phone, email, birth_date, street, house_number, postal_code, city,
                             country, province, description, card_number, origin, patient_groups, sms_consent,
                             no_reminders, referred_by_patient_id, import_data)
       VALUES ($1, $2, $3, $4, $5, make_date($6, $7, $8), $9, $10, $11, $12, 'Polska', 'łódzkie', $13, $14, $15, $16, true,
               $17, $18, '{}') RETURNING id`,
      [
        first, last, gender, `+485${10 + i}000${100 + i * 7}`, i % 3 === 0 ? `demo${i}@example.com` : null,
        1948 + i * 5, 1 + ((i * 5) % 12), 3 + i * 2, street, String(3 + i), zip, city,
        DESCRIPTIONS[i % DESCRIPTIONS.length], String(5001 + i), i % 2 ? "Facebook" : "Polecenie przez innego klienta",
        i % 3 === 0 ? ["Stali pacjenci"] : [], i === 9, i % 2 === 0 ? null : (ids.at(-1) ?? null),
      ],
    );
    ids.push(...rows.map((r) => r.id));
  }
  await addDiagramAndFiles(db, ids);
  console.log(`demo data: ${ids.length} detailed patient cards`);
}

async function addDiagramAndFiles(db: Db, ids: number[]) {
  for (const [patient, tooth, surface, diagnosis, treatment, day] of TEETH) {
    await db.query(
      `INSERT INTO patient_dental_entries (patient_id, tooth, surface, diagnosis, treatment, doctor_name, recorded_at)
       VALUES ($1, $2, $3, $4, $5, 'lek. dent. Demo Lekarz', $6::date + time '10:30')`,
      [ids[patient], tooth, surface, diagnosis, treatment, day],
    );
  }
  const files = [
    ...PHOTOS.map(([name, description, base64]) => ["photo", name, "image/png", Buffer.from(base64, "base64"), description] as const),
    ["file", "skierowanie-rtg.txt", "text/plain", Buffer.from("Skierowanie na zdjęcie pantomograficzne (dane przykładowe).\n"), null] as const,
  ];
  for (const [kind, name, type, data, description] of files) {
    await db.query(
      "INSERT INTO patient_attachments (patient_id, kind, name, content_type, size, data, description) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [ids[0], kind, name, type, data.length, data, description],
    );
  }
}
