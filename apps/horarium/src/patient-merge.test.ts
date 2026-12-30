import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { joinTexts, mergedFields } from "./patient-merge.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

describe("łączenie tekstów i pól przy scalaniu", () => {
  test("tekst z obu kart zostaje, bez powtórzeń", () => {
    assert.equal(joinTexts("penicylina", null), "penicylina");
    assert.equal(joinTexts(null, "lateks"), "lateks");
    assert.equal(joinTexts("penicylina", "lateks"), "penicylina\nlateks");
    assert.equal(joinTexts("penicylina, lateks", "Lateks"), "penicylina, lateks");
  });
  test("puste pole bierze z drugiej karty, sprzeczne tylko na wybór, poprzedni numer zostaje", () => {
    const kept = { id: 1, phone: "+48600000001", email: null, city: "Turek", sms_consent: false, previous_phones: [] };
    const other = { id: 2, phone: "+48600000002", email: "a@b.pl", city: "Koło", sms_consent: true, previous_phones: [] };
    const auto = mergedFields(kept, other, new Set());
    assert.equal(auto.email, "a@b.pl");
    assert.equal(auto.city, undefined, "sprzeczne pole bez wyboru zostaje z karty głównej");
    assert.equal(auto.sms_consent, undefined);
    assert.deepEqual(auto.previous_phones, ["+48600000002"]);
    const chosen = mergedFields(kept, other, new Set(["phone", "smsConsent"]));
    assert.equal(chosen.phone, "+48600000002");
    assert.equal(chosen.sms_consent, true);
    assert.deepEqual(chosen.previous_phones, ["+48600000001"]);
  });
});

describe("scalanie kart pacjentów", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  let staffId: number;
  const tokens: Record<string, string> = {};
  let hour = 0;

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { twoFactor: false });
    for (const [login, role] of [["recepcja", "reception"], ["lekarz", "doctor"]] as const) {
      await createUser(db, { login, name: login, role, password: "correct-horse-battery" });
      tokens[login] = (
        await app.inject({ method: "POST", url: "/api/auth/login", payload: { login, password: "correct-horse-battery" } })
      ).json().token;
    }
    staffId = (await db.query("INSERT INTO staff (name) VALUES ('Dr X') RETURNING id")).rows[0].id;
  });
  after(async () => {
    await app.close();
    await db.end();
  });

  const call = (who: string, method: "GET" | "POST" | "PATCH", url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { authorization: `Bearer ${tokens[who]}` } });

  const patient = async (first: string, last: string, phone: string | null, extra: Record<string, unknown> = {}) => {
    const cols = ["first_name", "last_name", "phone", ...Object.keys(extra)];
    const values = [first, last, phone, ...Object.values(extra)];
    const { rows } = await db.query(
      `INSERT INTO patients (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
      values,
    );
    return rows[0].id as number;
  };
  // A visit on that day (each one an hour after the last, so the doctor's column never clashes).
  const visit = async (patientId: number, day: string, status = "done") => {
    const start = `${day}T${String(6 + (hour++ % 12)).padStart(2, "0")}:00:00Z`;
    const { rows } = await db.query(
      `INSERT INTO appointments (site_id, staff_id, patient_id, starts_at, ends_at, status, source)
       VALUES ('turek', $1, $2, $3, $3::timestamptz + interval '20 minutes', $4, 'desk') RETURNING id`,
      [staffId, patientId, start, status],
    );
    return rows[0].id as number;
  };
  const pairs = async () => {
    const res = await call("recepcja", "GET", "/api/patients/duplicates?pageSize=100");
    assert.equal(res.statusCode, 200);
    return res.json().items as { reason: string; keep: { id: number }; other: { id: number } }[];
  };
  const pairOf = (list: Awaited<ReturnType<typeof pairs>>, a: number, b: number) =>
    list.find((p) => [p.keep.id, p.other.id].sort().join() === [a, b].sort().join());

  test("propozycje: ten sam numer, PESEL albo nazwisko z wizytami w różnych latach; nie rodzina i nie dwie osoby naraz", async () => {
    const samePhoneA = await patient("Anna", "Zielińska", "+48600100200");
    const samePhoneB = await patient("anna", "ZIELINSKA ", "600 100 200");
    const peselA = await patient("Jan", "Adamski", "+48600100201", { pesel: "80010112345" });
    const peselB = await patient("Janek", "Adamski", "+48600100299", { pesel: "80010112345" });
    const movedA = await patient("Ewa", "Bąk", "+48600100202");
    const movedB = await patient("Ewa", "Bąk", "+48600100203");
    await visit(movedA, "2021-03-01");
    await visit(movedA, "2022-05-01");
    await visit(movedB, "2025-01-10");
    const twoA = await patient("Piotr", "Nowak", "+48600100204");
    const twoB = await patient("Piotr", "Nowak", "+48600100205");
    await visit(twoA, "2021-01-01");
    await visit(twoA, "2025-06-01");
    await visit(twoB, "2023-01-01");
    const mother = await patient("Maria", "Kos", "+48600100206");
    const son = await patient("Adam", "Kos", "+48600100206");

    const list = await pairs();
    assert.equal(pairOf(list, samePhoneA, samePhoneB)?.reason, "phone");
    assert.equal(pairOf(list, peselA, peselB)?.reason, "pesel");
    const moved = pairOf(list, movedA, movedB);
    assert.equal(moved?.reason, "name");
    assert.equal(moved?.keep.id, movedB, "główna karta: ta z ostatnią wizytą");
    assert.equal(pairOf(list, twoA, twoB), undefined, "wizyty w tym samym okresie: dwie osoby");
    assert.equal(pairOf(list, mother, son), undefined, "wspólny numer rodziny to nie duplikat");
    assert.deepEqual(list.map((p) => p.reason).slice(0, 2), ["pesel", "phone"], "najpierw najpewniejsze");

    const counts = (await call("recepcja", "GET", "/api/patients/list/counts")).json();
    assert.equal(counts.duplicates, list.length);

    const dismissed = await call("recepcja", "POST", "/api/patients/duplicates/dismiss", { ids: [samePhoneB, samePhoneA] });
    assert.equal(dismissed.statusCode, 200);
    assert.equal(pairOf(await pairs(), samePhoneA, samePhoneB), undefined, "„To różne osoby” nie wraca");
  });

  test("scalenie przenosi wszystko na kartę główną, łączy dane medyczne i daje się cofnąć", async () => {
    const old = await patient("Olga", "Fik", "+48600200300", {
      allergies: "penicylina",
      medications: "Xarelto",
      email: "olga@example.pl",
      city: "Turek",
      medical_flags: ["cukrzyca"],
    });
    const kept = await patient("Olga", "Fik", "+48600200399", { allergies: "lateks", city: "Koło" });
    const oldVisit = await visit(old, "2020-02-02");
    const keptVisit = await visit(kept, "2026-02-02", "booked");
    await db.query("INSERT INTO patient_dental_entries (patient_id, tooth, recorded_at) VALUES ($1, 16, now())", [old]);
    await db.query("INSERT INTO patient_attachments (patient_id, kind, name, size, data) VALUES ($1, 'photo', 'x.jpg', 1, '\\x00')", [old]);
    await db.query("INSERT INTO treatment_plans (patient_id, title) VALUES ($1, 'Plan')", [old]);
    await db.query("INSERT INTO patient_phone_consultations (patient_id, description) VALUES ($1, 'Ból')", [old]);
    const remote = (await db.query<{ id: number }>(
      `INSERT INTO appointments (site_id, staff_id, starts_at, ends_at, kind, notes, note_patient_id)
       SELECT 'turek', staff_id, '2026-02-03T17:00:00Z', '2026-02-03T17:15:00Z', 'note', 'Kontrola zdalna', $1 FROM appointments WHERE id = $2
       RETURNING id`,
      [old, oldVisit],
    )).rows[0].id;
    const referred = await patient("Iga", "Fik", "+48600200301", { referred_by_patient_id: old });

    assert.equal((await call("lekarz", "POST", `/api/patients/${kept}/merge`, { otherId: old })).statusCode, 403);
    const preview = await call("recepcja", "GET", `/api/patients/${kept}/merge/${old}`);
    assert.equal(preview.statusCode, 200);
    assert.equal(preview.json().other.visits, 1);
    assert.equal(preview.json().other.fields.city, "Turek");

    const res = await call("recepcja", "POST", `/api/patients/${kept}/merge`, { otherId: old, take: ["city"] });
    assert.equal(res.statusCode, 200, res.body);
    const { mergeId, moved } = res.json();
    assert.equal(moved.appointments, 1);
    assert.equal(moved.patient_dental_entries, 1);
    assert.equal(moved.referrals, 1);
    assert.equal(moved.calendarNotes, 1);

    const card = (await call("recepcja", "GET", `/api/patients/${kept}`)).json();
    assert.deepEqual(card.appointments.map((a: { id: number }) => a.id).sort(), [oldVisit, keptVisit].sort());
    assert.equal(card.medical.allergies, "lateks\npenicylina", "żadna alergia nie ginie");
    assert.equal(card.medical.medications, "Xarelto");
    assert.deepEqual(card.medicalFlags, ["cukrzyca"]);
    assert.equal(card.email, "olga@example.pl", "puste pole uzupełnione z drugiej karty");
    assert.equal(card.city, "Turek", "wybrane z drugiej karty");
    assert.equal(card.phone, "+48600200399");
    assert.deepEqual(card.previousPhones, ["+48600200300"]);
    assert.equal(card.attachments.length, 1);
    assert.equal(card.dentalEntries.length, 1);
    assert.equal(card.phoneConsultations.length, 1);
    assert.deepEqual(card.calendarNotes.map((n: { id: number }) => n.id), [remote], "notatka o pacjencie idzie z nim");
    assert.equal(card.merges[0].id, mergeId);
    const ref = await db.query("SELECT referred_by_patient_id FROM patients WHERE id = $1", [referred]);
    assert.equal(ref.rows[0].referred_by_patient_id, kept);

    const gone = (await call("recepcja", "GET", `/api/patients/${old}`)).json();
    assert.equal(gone.mergedIntoId, kept, "stara karta prowadzi do głównej");
    assert.ok(gone.archivedAt);
    const found = (await call("recepcja", "GET", "/api/patients/list?q=600200300")).json();
    assert.deepEqual(found.items.map((p: { id: number }) => p.id), [kept], "stary numer znajduje kartę główną");
    const lookup = (await call("recepcja", "GET", "/api/patients/lookup?q=Fik Olga")).json();
    assert.deepEqual(lookup.map((p: { id: number }) => p.id), [kept]);
    const archived = (await call("recepcja", "GET", "/api/patients/list?view=archived")).json();
    assert.ok(!archived.items.some((p: { id: number }) => p.id === old), "scalona karta nie wisi w zarchiwizowanych");
    assert.equal((await call("recepcja", "POST", `/api/patients/${old}/merge`, { otherId: kept })).statusCode, 409);

    // After the merge: a new visit and a corrected e-mail stay where they are when the merge is undone.
    const later = await visit(kept, "2026-03-03", "booked");
    assert.equal((await call("recepcja", "PATCH", `/api/patients/${kept}`, { email: "nowy@example.pl" })).statusCode, 200);

    const undo = await call("recepcja", "POST", `/api/patient-merges/${mergeId}/undo`);
    assert.equal(undo.statusCode, 200, undo.body);
    const keptAgain = (await call("recepcja", "GET", `/api/patients/${kept}`)).json();
    const oldAgain = (await call("recepcja", "GET", `/api/patients/${old}`)).json();
    assert.deepEqual(keptAgain.appointments.map((a: { id: number }) => a.id).sort(), [keptVisit, later].sort());
    assert.deepEqual(oldAgain.appointments.map((a: { id: number }) => a.id), [oldVisit]);
    assert.equal(keptAgain.medical.allergies, "lateks");
    assert.equal(keptAgain.city, "Koło");
    assert.equal(keptAgain.email, "nowy@example.pl", "zmiana po scaleniu zostaje");
    assert.deepEqual(keptAgain.previousPhones, []);
    assert.deepEqual(keptAgain.merges, []);
    assert.equal(oldAgain.mergedIntoId, null);
    assert.equal(oldAgain.archivedAt, null, "wraca na listę");
    assert.equal(oldAgain.attachments.length, 1);
    assert.deepEqual(oldAgain.calendarNotes.map((n: { id: number }) => n.id), [remote]);
    assert.deepEqual(keptAgain.calendarNotes, []);
    assert.equal(oldAgain.medical.allergies, "penicylina");
    const refAgain = await db.query("SELECT referred_by_patient_id FROM patients WHERE id = $1", [referred]);
    assert.equal(refAgain.rows[0].referred_by_patient_id, old);
    assert.equal((await call("recepcja", "POST", `/api/patient-merges/${mergeId}/undo`)).statusCode, 409);

    const log = await db.query("SELECT action, changes FROM audit_log WHERE action LIKE 'patient.%merge%' ORDER BY id");
    assert.deepEqual(log.rows.map((r) => r.action), ["patient.merge", "patient.merged_into", "patient.unmerge", "patient.unmerged"]);
    assert.ok(!JSON.stringify(log.rows).includes("penicylina"), "historia zmian bez treści medycznych");
  });

  test("cofnięcie wymaga najpierw cofnięcia późniejszego scalenia karty głównej", async () => {
    const a = await patient("Ola", "Lis", "+48600300400");
    const b = await patient("Ola", "Lis", "+48600300401");
    const c = await patient("Ola", "Lis", "+48600300402");
    const first = (await call("recepcja", "POST", `/api/patients/${b}/merge`, { otherId: a })).json().mergeId;
    const second = (await call("recepcja", "POST", `/api/patients/${c}/merge`, { otherId: b })).json().mergeId;
    assert.equal((await call("recepcja", "POST", `/api/patient-merges/${first}/undo`)).statusCode, 409);
    assert.equal((await call("recepcja", "POST", `/api/patient-merges/${second}/undo`)).statusCode, 200);
    assert.equal((await call("recepcja", "POST", `/api/patient-merges/${first}/undo`)).statusCode, 200);
  });
});
