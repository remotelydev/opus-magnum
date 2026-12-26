import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { demoVersumPatients } from "../scripts/versum/demo-patients.js";
import type { Db } from "./db.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";
import { oneChangeEach } from "./test-variants.js";
import { importVersumPatients, mapVersumPatient, versumDateTime, type VersumPatientRecord } from "./versum-patients.js";

// The shape scripts/versum/extract-patients.js writes, with made-up values.
const record = (over: Partial<VersumPatientRecord["fields"]> = {}, id = "1001"): VersumPatientRecord => ({
  id,
  fields: {
    firstname: "  Anna ",
    lastname: "Testowa  Nowak",
    gender: "female",
    email: "Anna@Example.com",
    mobile: "+48600100200",
    phone_number: "600100200",
    birth_date_year: "1980",
    birth_date_month: "2",
    birth_date_day: "29",
    name_day_month: "7",
    name_day_day: "26",
    pregnancy: false,
    diabetes: true,
    anesthesia: true,
    allergies: "lateks",
    other_disease: "",
    description: "Pierwsza linia\r\nDruga linia  ",
    pesel: "800229 12345",
    card: "3465",
    street_name: "Polna",
    house_number: "3",
    unit_number: "",
    zip_code: "62-700",
    city: "Turek",
    country_iso2: "pl",
    province_id: "5",
    "customer_group_ids[]": ["11"],
    customer_origin_id: "3",
    recommendation_customer_id: "",
    send_reminder_sms: true,
    send_reminder_email: false,
    ...over,
  },
  labels: { province_id: "łódzkie", customer_origin_id: "Ulotki", "customer_group_ids[]": ["Stali pacjenci"] },
  agreements: { "37519": "notice", "37520": true },
  shown: { "Data dodania": "16.10.2019 00:00", "Ostatnia modyfikacja": "30.03.2020 09:05" },
});

describe("Versum patient mapping", () => {
  test("maps every card field", () => {
    const p = mapVersumPatient(record());
    assert.equal(p.first_name, "Anna");
    assert.equal(p.last_name, "Testowa Nowak");
    assert.equal(p.phone, "+48600100200");
    assert.equal(p.email, "anna@example.com");
    assert.equal(p.birth_date, "1980-02-29");
    assert.equal(p.name_day, "07-26");
    assert.deepEqual(p.medical_flags, ["Cukrzyca", "Podawano znieczulenie", "Alergie: lateks"]);
    assert.equal(p.description, "Pierwsza linia\nDruga linia");
    assert.equal(p.pesel, "80022912345");
    assert.equal(p.card_number, "3465");
    assert.equal(p.country, "PL");
    assert.equal(p.province, "łódzkie");
    assert.equal(p.origin, "Ulotki");
    assert.deepEqual(p.patient_groups, ["Stali pacjenci"]);
    assert.equal(p.sms_consent, true);
    assert.equal(p.no_reminders, false);
    assert.equal(mapVersumPatient(record({ send_reminder_sms: false })).no_reminders, true);
    assert.equal(p.email_consent, false);
    assert.equal(p.marketing_consent, true);
    assert.equal(p.gender, "female");
    assert.equal(p.unit_number, null);
    assert.equal(p.created_at, "2019-10-16 00:00");
    assert.equal(p.updated_at, "2020-03-30 09:05");
  });

  test("leaves out what Versum does not know or what is invalid", () => {
    const p = mapVersumPatient(
      record({ firstname: "", lastname: "", birth_date_year: "1981", birth_date_day: "29", gender: "", mobile: "", phone_number: "12" }),
    );
    assert.equal(p.last_name, "(brak nazwiska)");
    assert.equal(p.birth_date, null); // 29 Feb 1981 does not exist
    assert.equal(p.gender, null);
    assert.equal(p.phone, null);
    assert.equal(mapVersumPatient({ id: "1", fields: {} }).sms_consent, false);
    assert.equal(versumDateTime("nie podano"), null);
    assert.equal(versumDateTime("1.2.2003"), "2003-02-01 00:00");
  });
});

describe("Versum patient import", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  before(async () => {
    db = await freshDb();
  });
  after(async () => {
    await db.end();
  });

  test("creates patients with import_refs, links referrals, and updates on a second run", async () => {
    const first = await importVersumPatients(db, [
      record(),
      record({ firstname: "Jan", lastname: "Polecony", recommendation_customer_id: "1001", mobile: "abc" }, "1002"),
      { id: "1003", missing: true },
    ]);
    assert.deepEqual(
      { created: first.created, updated: first.updated, skipped: first.skipped, referrals: first.referrals },
      { created: 2, updated: 0, skipped: 1, referrals: 1 },
    );
    assert.deepEqual(first.problems, [{ id: "1002", problem: "telefon nie do odczytania, zostaje tylko w import_data" }]);

    const { rows } = await db.query(
      `SELECT r.source_id, p.*, to_char(p.created_at AT TIME ZONE 'Europe/Warsaw', 'YYYY-MM-DD HH24:MI') AS added
         FROM import_refs r JOIN patients p ON p.id = r.entity_id
        WHERE r.source = 'versum' AND r.entity = 'patient' ORDER BY r.source_id`,
    );
    assert.equal(rows.length, 2);
    assert.equal(rows[0].description, "Pierwsza linia\nDruga linia");
    assert.equal(rows[0].added, "2019-10-16 00:00");
    assert.equal(rows[0].import_data.fields.card, "3465");
    assert.equal(rows[1].referred_by_patient_id, rows[0].id);
    assert.equal(rows[1].phone, null);

    const second = await importVersumPatients(db, [record({ description: "Nowy opis" })]);
    assert.equal(second.created, 0);
    assert.equal(second.updated, 1);
    const again = await db.query(
      "SELECT (SELECT count(*)::int FROM patients) AS n, description AS d FROM patients WHERE first_name = 'Anna'",
    );
    assert.deepEqual(again.rows[0], { n: 2, d: "Nowy opis" });

    // "Brak przypomnienia": taken from Versum on a new card; a re-import never switches it off again.
    await importVersumPatients(db, [record({ send_reminder_sms: false }, "1004")]);
    const quiet = await db.query("SELECT id, no_reminders FROM patients p JOIN import_refs r ON r.entity_id = p.id WHERE r.source_id = '1004'");
    assert.equal(quiet.rows[0].no_reminders, true);
    await db.query("UPDATE patients SET no_reminders = true WHERE first_name = 'Anna'");
    await importVersumPatients(db, [record(), record({ send_reminder_sms: true }, "1004")]);
    const kept = await db.query("SELECT bool_and(no_reminders) AS all FROM patients WHERE id IN (SELECT entity_id FROM import_refs WHERE source_id IN ('1001', '1004'))");
    assert.equal(kept.rows[0].all, true);
    const logged = await db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'patient.import'");
    assert.equal(logged.rows[0].n, 6);
  });

  test("a repeated run writes only the cards it would change", async () => {
    const run = (...records: VersumPatientRecord[]) => importVersumPatients(db, records);
    const card = async (id: string) =>
      (await db.query("SELECT p.*, p.xmin::text FROM patients p JOIN import_refs r ON r.entity = 'patient' AND r.entity_id = p.id WHERE r.source_id = $1", [id])).rows[0];
    const logged = async () => (await db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'patient.import'")).rows[0].n;
    const a = record({ recommendation_customer_id: "2002" }, "2001");
    const b = record({ firstname: "Ewa" }, "2002");
    await run(a, b);
    const [before, entries] = [await card("2001"), await logged()];

    const again = await run(a, b);
    assert.deepEqual([again.created, again.updated, again.unchanged, again.referrals], [0, 0, 2, 1]);
    assert.deepEqual(await card("2001"), before, "not even rewritten (same xmin)");
    assert.equal(await logged(), entries);

    // Edited in Horarium: Versum's values win, whichever imported field was changed.
    for (const edit of ["phone = NULL", "medical_flags = '{}'", "import_data = NULL", "created_at = now()", "updated_at = now()", "referred_by_patient_id = NULL"]) {
      await db.query(`UPDATE patients SET ${edit} WHERE id = $1`, [before.id]);
      await run(a, b);
      assert.deepEqual({ ...(await card("2001")), xmin: 0 }, { ...before, xmin: 0 }, edit);
    }
    // Fields Versum does not have stay, and so does "brak przypomnienia".
    await db.query("UPDATE patients SET notes = 'z Horarium', no_reminders = true WHERE id = $1", [before.id]);
    assert.equal((await run(a, b)).unchanged, 2);
    const kept = await card("2001");
    assert.deepEqual([kept.notes, kept.no_reminders], ["z Horarium", true]);

    // Twice in one file: the last record wins, also when it is the one already stored.
    await run(record({ firstname: "Inna" }, "2002"), b);
    assert.equal((await card("2002")).first_name, "Ewa");

    // Without "Data dodania" the card gets the time of the import, as before, so it is written every time.
    const undated = { ...record({}, "2003"), shown: {} };
    await run(undated);
    assert.equal((await run(undated)).updated, 1);
  });

  test("any stored value the import would overwrite counts as a change, in every column", async () => {
    // The import with force is the reference: a column it writes but the check does not compare fails here.
    const near: Record<string, string[]> = {
      text: ["NULL", "''", "' '", "%c || ' '", "' ' || %c", "%c || U&'\\00A0'", "upper(%c)", "'01-01'", "'male'"],
      boolean: ["NOT %c"],
      date: ["NULL", "%c + 1", "%c - 1", "'2000-01-01'"],
      "timestamp with time zone": ["%c + interval '1 microsecond'", "%c - interval '1 hour'", "now()"],
      ARRAY: ["NULL", "'{}'", "'{\"\"}'", "'{NULL}'", "array_append(%c, 'x')", "array_append(%c, '')", "'{b,a}'"],
      integer: ["NULL", "id"],
      jsonb: ["NULL", "'{}'", "%c || '{\"extra\":null}'", "%c - 'labels'", "jsonb_set(%c, '{fields,card}', '3465')", "jsonb_set(%c, '{fields,pesel}', 'null')"],
    };
    const columns = (
      await db.query<{ name: string; type: string }>(
        "SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'patients' AND column_name <> 'id'",
      )
    ).rows;
    const full = record({ recommendation_customer_id: "3003", "customer_group_ids[]": ["11", "12"] }, "3001");
    full.labels!["customer_group_ids[]"] = ["a", "b"];
    const empty: VersumPatientRecord = { id: "3002", fields: { lastname: "Pusta", send_reminder_sms: false }, shown: full.shown };
    const cards = [full, empty];
    await importVersumPatients(db, [...cards, record({}, "3003")]);

    const overwritten = new Set<string>();
    const client = await db.connect();
    try {
      for (const card of cards) {
        const row = async () =>
          (await client.query("SELECT to_jsonb(p) AS p FROM patients p JOIN import_refs r ON r.entity = 'patient' AND r.entity_id = p.id WHERE r.source_id = $1", [card.id])).rows[0].p;
        const { id } = await row();
        for (const { name, type } of columns) {
          assert.ok(near[type], `add near misses for ${name}: ${type}`);
          for (const value of near[type]) {
            // One transaction, so both runs start from the same card and see the same now().
            await client.query("BEGIN");
            try {
              await client.query(`UPDATE patients SET ${name} = ${value.replaceAll("%c", name)} WHERE id = $1`, [id]);
              await client.query("SAVEPOINT edited");
            } catch (error) {
              await client.query("ROLLBACK");
              if (/^23/.test((error as { code?: string }).code ?? "")) continue; // the column does not allow this value
              throw error;
            }
            const edited = await row();
            await importVersumPatients(client, [card], { force: true });
            const expected = await row();
            await client.query("ROLLBACK TO SAVEPOINT edited");
            await importVersumPatients(client, [card]);
            assert.deepEqual(await row(), expected, `card ${card.id}: ${name} = ${value}`);
            await client.query("ROLLBACK");
            if (JSON.stringify(edited[name]) !== JSON.stringify(expected[name])) overwritten.add(name);
          }
        }
      }
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    const written = Object.keys(mapVersumPatient(full));
    assert.deepEqual([...overwritten].sort(), [...written, "import_data", "referred_by_patient_id"].sort(), "each was really put to the test");
  });

  test("any change in the Versum record is written, and force writes a card without one", async () => {
    const card = record({}, "3004");
    await importVersumPatients(db, [card]);
    assert.equal((await importVersumPatients(db, [card])).unchanged, 1);
    let changes = 0;
    for (const { change, record: changed } of oneChangeEach(card)) {
      const result = await importVersumPatients(db, [changed]).catch(() => null); // a value the mapping cannot read
      assert.notEqual(result?.unchanged, 1, change);
      if (!result?.updated) continue;
      changes++;
      const { rows } = await db.query("SELECT import_data AS d FROM patients p JOIN import_refs r ON r.entity = 'patient' AND r.entity_id = p.id WHERE r.source_id = '3004'");
      assert.deepEqual(rows[0].d, changed, change);
      assert.equal((await importVersumPatients(db, [card])).updated, 1, `back from ${change}`);
    }
    assert.ok(changes > 300, String(changes));
    const forced = await importVersumPatients(db, [card], { force: true });
    assert.deepEqual([forced.updated, forced.unchanged], [1, 0]);
  });

  test("migration 018 marks cards imported earlier with reminders off in Versum, and nobody else", async () => {
    const insert = (fields: Record<string, unknown> | null) =>
      db.query<{ id: number }>("INSERT INTO patients (first_name, last_name, import_data) VALUES ('M', 'Migracja', $1) RETURNING id", [
        fields ? JSON.stringify({ id: "x", fields }) : null,
      ]);
    const off = (await insert({ send_reminder_sms: false })).rows[0].id;
    const on = (await insert({ send_reminder_sms: true })).rows[0].id;
    const own = (await insert(null)).rows[0].id;
    const sql = readFileSync(new URL("../migrations/018_patient_no_reminders.sql", import.meta.url), "utf8");
    await db.query(sql);
    await db.query(sql); // safe to run twice
    const { rows } = await db.query("SELECT id, no_reminders FROM patients WHERE id = ANY($1) ORDER BY id", [[off, on, own]]);
    assert.deepEqual(rows.map((r) => r.no_reminders), [true, false, false]);
  });

  test("the made-up demo export imports cleanly", async () => {
    const result = await importVersumPatients(db, demoVersumPatients());
    assert.equal(result.created, demoVersumPatients().length);
    assert.deepEqual(result.problems, []);
    assert.ok(result.referrals > 0);
  });
});
