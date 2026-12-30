import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { gzipSync } from "node:zlib";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import { createLoginLimiter } from "./login-limit.js";
import { visitOverlaps, type Db } from "./db.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

const PASSWORD = "correct-horse-battery";

describe("horarium API", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  const tokens: Record<string, string> = {};

  async function call(method: string, url: string, who: string | null, payload?: unknown) {
    const res = await app.inject({
      method: method as "GET",
      url,
      payload: payload as object,
      headers: who ? { authorization: `Bearer ${tokens[who]}` } : {},
    });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  }

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { publicOrigins: ["https://dentaplus.pl"], twoFactor: false });
    await createUser(db, { login: "admin", name: "Admin", role: "admin", password: PASSWORD });
    await createUser(db, { login: "recepcja.turek", name: "Recepcja", role: "reception", password: PASSWORD });
    await createUser(db, { login: "dr.kowalska", name: "Dr Kowalska", role: "doctor", password: PASSWORD });
    await createUser(db, { login: "higienistka", name: "Higienistka", role: "hygienist", password: PASSWORD });
    for (const login of ["admin", "recepcja.turek", "dr.kowalska", "higienistka"]) {
      const res = await call("POST", "/api/auth/login", null, { login, password: PASSWORD });
      assert.equal(res.status, 200);
      tokens[login] = res.body.token;
    }
  });

  after(async () => {
    await app.close();
    await db.end();
  });

  // Good test: caught a change that stopped the app from booting (docs/test-audit.md).
  test("boots with the built reception UI and serves it without a login", async () => {
    const webRoot = mkdtempSync(join(tmpdir(), "horarium-web-"));
    writeFileSync(join(webRoot, "index.html"), "<title>Horarium</title>");
    const withUi = buildApp(db, { webRoot });
    await withUi.ready();
    writeFileSync(join(webRoot, "app.js"), "console.log(1)");
    const get = (url: string) => withUi.inject({ method: "GET", url });
    assert.equal((await get("/")).statusCode, 200);
    const asset = await get("/app.js");
    assert.equal(asset.statusCode, 200);
    assert.match(String(asset.headers["content-type"]), /javascript/);
    assert.match((await get("/patients/12")).body, /<title>Horarium/);
    assert.equal((await get("/api/nope")).statusCode, 404);
    assert.doesNotMatch((await get("/..%2f..%2fetc/passwd")).body, /root:/);
    assert.equal((await withUi.inject({ method: "GET", url: "/api/patients" })).statusCode, 401);
    await withUi.close();
  });

  test("the UI's hashed files are kept by the browser and sent compressed, the page itself is checked every time", async () => {
    const webRoot = mkdtempSync(join(tmpdir(), "horarium-web-"));
    mkdirSync(join(webRoot, "assets"));
    writeFileSync(join(webRoot, "index.html"), "<title>Horarium</title>");
    writeFileSync(join(webRoot, "assets/index-abc.js"), "console.log(1)");
    writeFileSync(join(webRoot, "assets/index-abc.js.gz"), gzipSync("console.log(1)"));
    const withUi = buildApp(db, { webRoot });
    const get = (url: string, headers = {}) => withUi.inject({ method: "GET", url, headers });
    const forever = "public, max-age=31536000, immutable";

    const plain = await get("/assets/index-abc.js");
    assert.equal(plain.headers["cache-control"], forever);
    assert.equal(plain.headers["content-encoding"], undefined);
    assert.equal(plain.body, "console.log(1)");
    const gzip = await get("/assets/index-abc.js", { "accept-encoding": "gzip" });
    assert.equal(gzip.headers["cache-control"], forever);
    assert.equal(gzip.headers["content-encoding"], "gzip");
    assert.match(String(gzip.headers["content-type"]), /javascript/);
    assert.match(String(gzip.headers.vary), /accept-encoding/i);
    assert.deepEqual(gzip.rawPayload, gzipSync("console.log(1)"));

    for (const url of ["/", "/index.html", "/terminarz"]) {
      const page = await get(url, { "accept-encoding": "gzip" });
      assert.equal(page.statusCode, 200);
      assert.equal(page.headers["cache-control"], "no-cache");
      const again = await get(url, { "if-none-match": String(page.headers.etag) });
      assert.equal(again.statusCode, 304);
    }

    // A deep link is the page itself, never first looked up as a file.
    const deep = await get("/pacjenci/12", { "accept-encoding": "gzip" });
    assert.equal(deep.statusCode, 200);
    assert.equal(deep.headers["cache-control"], "no-cache");
    assert.match(deep.body, /<title>Horarium/);
    const api = await get("/api/nope");
    assert.equal(api.statusCode, 404);
    assert.match(String(api.headers["content-type"]), /json/);
    const noExtension = await get("/assets/nope");
    assert.equal(noExtension.statusCode, 404);
    assert.equal(noExtension.headers["cache-control"], "no-store");

    // A tab opened before a deploy may ask for a file of the previous build.
    const gone = await get("/assets/index-old.js", { "accept-encoding": "gzip" });
    assert.equal(gone.statusCode, 404);
    assert.equal(gone.headers["cache-control"], "no-store");
    assert.doesNotMatch(gone.body, /<title>/);
    await withUi.close();
  });

  test("rejects a wrong password and anonymous calls", async () => {
    assert.equal((await call("POST", "/api/auth/login", null, { login: "admin", password: "nope" })).status, 401);
    assert.equal((await call("GET", "/api/me", null)).status, 401);
    assert.equal((await call("GET", "/api/me", "recepcja.turek")).body.role, "reception");
  });

  test("only admin manages staff and services", async () => {
    assert.equal((await call("POST", "/api/staff", "recepcja.turek", { name: "X", sites: ["turek"] })).status, 403);
    const staff = await call("POST", "/api/staff", "admin", { name: "Anna Nowak", sites: ["turek", "poddebice"] });
    assert.equal(staff.status, 201);
    const list = await call("GET", "/api/staff", "dr.kowalska");
    assert.deepEqual(list.body.find((s: { id: number }) => s.id === staff.body.id).sites, ["poddebice", "turek"]);

    const service = await call("POST", "/api/services", "admin", {
      category: "Zachowawcza",
      name: "Wypełnienie",
      durationMinutes: 45,
      priceMin: 250,
      priceMax: 400,
    });
    assert.equal(service.status, 201);
    const services = await call("GET", "/api/services", "recepcja.turek");
    assert.equal(services.body[0].durationMinutes, 45);
    assert.equal(services.body[0].priceMax, 400);
  });

  test("services: admin edits, bad price range refused, website list shows only public ones", async () => {
    const hidden = await call("POST", "/api/services", "admin", {
      category: "Zachowawcza",
      name: "Wizyta kontrolna (wewnętrzna)",
      durationMinutes: 15,
      showOnline: false,
    });
    assert.equal(hidden.status, 201);
    const filling = (await call("GET", "/api/services", "admin")).body.find((s: { name: string }) => s.name === "Wypełnienie");

    assert.equal((await call("PATCH", `/api/services/${filling.id}`, "recepcja.turek", { priceMin: 1 })).status, 403);
    assert.equal((await call("PATCH", `/api/services/${filling.id}`, "admin", { priceMin: 500 })).status, 400);
    const ok = await call("PATCH", `/api/services/${filling.id}`, "admin", {
      priceMin: 280,
      priceNote: "za ząb",
      description: "Wypełnienie kompozytowe",
    });
    assert.equal(ok.status, 200);
    const log = await db.query("SELECT changes FROM audit_log WHERE action = 'service.update'");
    assert.deepEqual(log.rows[0].changes.priceMin, { from: 250, to: 280 });

    const res = await app.inject({ method: "GET", url: "/api/public/services", headers: { origin: "https://dentaplus.pl" } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["access-control-allow-origin"], "https://dentaplus.pl");
    const body = res.json();
    assert.equal(body.currency, "PLN");
    const names = body.categories.flatMap((c: { services: { name: string }[] }) => c.services.map((s) => s.name));
    assert.ok(names.includes("Wypełnienie"));
    assert.ok(!names.includes("Wizyta kontrolna (wewnętrzna)"));
    const other = await app.inject({ method: "GET", url: "/api/public/services", headers: { origin: "https://evil.example" } });
    assert.equal(other.headers["access-control-allow-origin"], undefined);

    await call("PATCH", `/api/services/${hidden.body.id}`, "admin", { active: false });
    assert.ok(!(await call("GET", "/api/services", "admin")).body.some((s: { id: number }) => s.id === hidden.body.id));
    assert.ok((await call("GET", "/api/services?all=true", "admin")).body.some((s: { id: number }) => s.id === hidden.body.id));
  });

  test("services: Stomatologia zachowawcza opens the list, priced stages and the rest follow", async () => {
    for (const [category, name] of [
      ["Endodoncja", "Leczenie kanałowe - 1 kanał"],
      ["Stomatologia zachowawcza", "Wypełnienie w zębie stałym"],
      ["Chirurgia", "Ekstrakcja zęba"],
    ]) {
      assert.equal((await call("POST", "/api/services", "admin", { category, name, durationMinutes: 30 })).status, 201);
    }
    const categories = (await call("GET", "/api/services", "recepcja.turek")).body.map((s: { category: string }) => s.category);
    assert.equal(categories[0], "Stomatologia zachowawcza");
    const rest = [...new Set<string>(categories.slice(1))];
    assert.deepEqual(rest, [...rest].sort((a, b) => (a < b ? -1 : 1)));
  });

  test("services: a treatment stage is bookable but has no price and stays off the website", async () => {
    const stage = await call("POST", "/api/services", "admin", {
      category: "Etapy leczenia",
      name: "Przymiarka protezy próbnej",
      durationMinutes: 30,
      priced: false,
      priceMin: 100,
      showOnline: true,
    });
    assert.equal(stage.status, 201);
    const listed = (await call("GET", "/api/services", "recepcja.turek")).body.find((s: { id: number }) => s.id === stage.body.id);
    assert.equal(listed.priced, false);
    assert.equal(listed.priceMin, null);
    assert.equal(listed.showOnline, false);
    assert.equal((await call("PATCH", `/api/services/${stage.body.id}`, "admin", { priceMin: 50 })).status, 400);
    assert.equal((await call("PATCH", `/api/services/${stage.body.id}`, "admin", { durationMinutes: 45 })).status, 200);
    const site = await app.inject({ method: "GET", url: "/api/public/services" });
    const names = site.json().categories.flatMap((c: { services: { name: string }[] }) => c.services.map((s) => s.name));
    assert.ok(!names.includes("Przymiarka protezy próbnej"));
    // Back on the price list: it may have a price again.
    assert.equal((await call("PATCH", `/api/services/${stage.body.id}`, "admin", { priced: true, priceMin: 50 })).status, 200);
    await call("PATCH", `/api/services/${stage.body.id}`, "admin", { active: false });
  });

  test("patients: phone normalised, search by name and phone, doctor cannot edit the card", async () => {
    const created = await call("POST", "/api/patients", "recepcja.turek", {
      firstName: "Jan",
      lastName: "Testowy",
      phone: "600 100 200",
      medicalFlags: ["cukrzyca"],
      smsConsent: true,
    });
    assert.equal(created.status, 201);
    assert.equal((await call("PATCH", `/api/patients/${created.body.id}`, "dr.kowalska", { notes: "x" })).status, 403);
    // Hygienists have reception's rights, so they edit the card too.
    assert.equal((await call("PATCH", `/api/patients/${created.body.id}`, "higienistka", { notes: "x" })).status, 200);
    assert.equal(
      (await call("POST", "/api/patients", "recepcja.turek", { firstName: "A", lastName: "B", phone: "12" })).status,
      400,
    );

    const byPhone = await call("GET", "/api/patients?q=%2B48600100200", "dr.kowalska");
    assert.equal(byPhone.body.length, 1);
    assert.equal(byPhone.body[0].phone, "+48600100200");
    const byName = await call("GET", "/api/patients?q=testowy", "recepcja.turek");
    assert.equal(byName.body[0].id, created.body.id);
    // Search results carry no medical content; the full card does.
    assert.equal(byName.body[0].medicalFlags, undefined);
    assert.equal(byName.body[0].notes, undefined);

    for (const [firstName, lastName, phone] of [
      ["Anna", "Nowak-Kowalska", "512 300 400"],
      ["Piotr", "Kowalski", null],
      ["Zofia", "Abacka", "601 222 333"],
    ]) {
      assert.equal((await call("POST", "/api/patients", "recepcja.turek", { firstName, lastName, phone })).status, 201);
    }
    const names = (body: { items: { lastName: string }[] }) => body.items.map((p) => p.lastName);
    const all = await call("GET", "/api/patients/list?pageSize=2", "dr.kowalska");
    assert.equal(all.status, 200);
    assert.equal(all.body.total, 4);
    assert.deepEqual(names(all.body), ["Abacka", "Kowalski"]);
    const page2 = await call("GET", "/api/patients/list?pageSize=2&page=2", "dr.kowalska");
    assert.deepEqual(names(page2.body), ["Nowak-Kowalska", "Testowy"]);
    assert.equal(page2.body.items[0].medicalFlags, undefined);
    const kowal = await call("GET", "/api/patients/list?q=kowal", "recepcja.turek");
    assert.deepEqual(names(kowal.body), ["Kowalski", "Nowak-Kowalska"]);
    assert.deepEqual(names((await call("GET", "/api/patients/list?q=anna%20kow", "admin")).body), ["Nowak-Kowalska"]);
    assert.deepEqual(names((await call("GET", "/api/patients/list?q=300%20400", "admin")).body), ["Nowak-Kowalska"]);
    assert.deepEqual(names((await call("GET", "/api/patients/list?q=%2B48601", "admin")).body), ["Abacka"]);
    const none = await call("GET", "/api/patients/list?q=%25", "admin");
    assert.equal(none.body.total, 0);

    const patched = await call("PATCH", `/api/patients/${created.body.id}`, "recepcja.turek", { notes: "alergia" });
    assert.equal(patched.status, 200);
    const log = await db.query("SELECT changes FROM audit_log WHERE action = 'patient.update'");
    assert.deepEqual(log.rows[0].changes, { fields: ["notes"] });

    const withBirthDate = await call("POST", "/api/patients", "recepcja.turek", {
      firstName: "Ewa",
      lastName: "Datowa",
      birthDate: "1985-03-10",
    });
    const dated = await call("GET", `/api/patients/${withBirthDate.body.id}`, "recepcja.turek");
    assert.equal(dated.body.birthDate, "1985-03-10");

    const unknownOnly = await call("PATCH", `/api/patients/${created.body.id}`, "recepcja.turek", { shoeSize: 42 });
    assert.equal(unknownOnly.status, 400);
  });

  test("patients: card details (Opis, PESEL, address, consents), search by PESEL and card number", async () => {
    const created = await call("POST", "/api/patients", "recepcja.turek", {
      firstName: "Karol",
      lastName: "Szczegółowy",
      description: "Boi się igieł.\nWizyty rano.",
      gender: "male",
      pesel: "90010112345",
      cardNumber: "7788",
      street: "Polna",
      houseNumber: "3",
      postalCode: "62-700",
      city: "Turek",
      emailConsent: true,
      marketingConsent: false,
    });
    assert.equal(created.status, 201);
    const card = await call("GET", `/api/patients/${created.body.id}`, "dr.kowalska");
    assert.equal(card.body.description, "Boi się igieł.\nWizyty rano.");
    assert.equal(card.body.pesel, "90010112345");
    assert.equal(card.body.emailConsent, true);
    assert.deepEqual(card.body.groups, []);
    assert.equal(card.body.importedFrom, null);
    const byPesel = await call("GET", "/api/patients/list?q=900101", "recepcja.turek");
    assert.deepEqual(byPesel.body.items.map((p: { lastName: string }) => p.lastName), ["Szczegółowy"]);
    const byCard = await call("GET", "/api/patients/list?q=7788", "recepcja.turek");
    assert.deepEqual(byCard.body.items.map((p: { lastName: string }) => p.lastName), ["Szczegółowy"]);
    assert.equal(card.body.noReminders, false, "reminders stay on unless reception switches them off");
    const quiet = await call("PATCH", `/api/patients/${created.body.id}`, "recepcja.turek", { noReminders: true });
    assert.equal(quiet.status, 200);
    assert.equal((await call("GET", `/api/patients/${created.body.id}`, "recepcja.turek")).body.noReminders, true);
    const badPesel = await call("PATCH", `/api/patients/${created.body.id}`, "recepcja.turek", { pesel: "123" });
    assert.equal(badPesel.status, 400);
    assert.equal((await call("PATCH", `/api/patients/${created.body.id}`, "recepcja.turek", { gender: "x" })).status, 400);
  });

  test("appointments: duration from service, overlap blocked, cancel frees the slot, move keeps length", async () => {
    const staffId = (await call("GET", "/api/staff", "admin")).body[0].id;
    const serviceId = (await call("GET", "/api/services", "admin")).body.find((s: { name: string }) => s.name === "Wypełnienie").id;
    const patientId = (await call("GET", "/api/patients?q=testowy", "admin")).body[0].id;

    await call("POST", "/api/schedules", "admin", {
      staffId,
      siteId: "turek",
      startsAt: "2026-12-01T07:00:00Z",
      endsAt: "2026-12-01T15:00:00Z",
    });

    const first = await call("POST", "/api/appointments", "recepcja.turek", {
      siteId: "turek",
      staffId,
      patientId,
      serviceId,
      startsAt: "2026-12-01T08:00:00Z",
    });
    assert.equal(first.status, 201);
    assert.equal(first.body.endsAt, "2026-12-01T08:45:00.000Z");
    assert.deepEqual(first.body.warnings, []);

    const clash = await call("POST", "/api/appointments", "recepcja.turek", {
      siteId: "turek",
      staffId,
      patientId,
      startsAt: "2026-12-01T08:30:00Z",
      endsAt: "2026-12-01T09:00:00Z",
    });
    assert.equal(clash.status, 409);

    const late = await call("POST", "/api/appointments", "recepcja.turek", {
      siteId: "turek",
      staffId,
      title: "Usługa spoza cennika",
      startsAt: "2026-12-01T16:00:00Z",
      endsAt: "2026-12-01T16:30:00Z",
    });
    assert.equal(late.status, 201);
    assert.deepEqual(late.body.warnings, ["Poza godzinami pracy z grafiku."]);

    assert.equal(
      (await call("PATCH", `/api/appointments/${first.body.id}`, "recepcja.turek", { status: "cancelled" })).status,
      200,
    );
    const reuse = await call("POST", "/api/appointments", "recepcja.turek", {
      siteId: "turek",
      staffId,
      patientId,
      startsAt: "2026-12-01T08:30:00Z",
      endsAt: "2026-12-01T09:00:00Z",
    });
    assert.equal(reuse.status, 201);

    const moved = await call("PATCH", `/api/appointments/${reuse.body.id}`, "recepcja.turek", {
      startsAt: "2026-12-01T10:00:00Z",
    });
    assert.equal(moved.body.endsAt, "2026-12-01T10:30:00.000Z");

    const day = await call(
      "GET",
      "/api/appointments?site=turek&from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z",
      "dr.kowalska",
    );
    assert.equal(day.status, 200);
    assert.equal(day.body.length, 3);
    assert.equal(day.body.find((a: { id: number }) => a.id === reuse.body.id).patientName, "Jan Testowy");

    // "Wszystkie": both clinics in one read; the visit at Turek is among them.
    const both = await call(
      "GET",
      "/api/appointments?site=all&from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z",
      "dr.kowalska",
    );
    assert.equal(both.status, 200);
    assert.ok(both.body.length >= day.body.length);
    assert.ok(both.body.some((a: { id: number }) => a.id === reuse.body.id));
    assert.equal((await call("GET", "/api/schedules?site=all&from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z", "dr.kowalska")).status, 200);

    // A confirmed move may ask to text the patient; until SMS is wired up the answer says it was not sent.
    const notified = await call("PATCH", `/api/appointments/${reuse.body.id}`, "recepcja.turek", {
      startsAt: "2026-12-01T10:30:00Z",
      notifyPatient: true,
    });
    assert.equal(notified.status, 200);
    assert.match(notified.body.sms, /nie został wysłany: wysyłka SMS nie jest skonfigurowana/);
    const quiet = await call("PATCH", `/api/appointments/${reuse.body.id}`, "recepcja.turek", { startsAt: "2026-12-01T10:00:00Z" });
    assert.equal(quiet.body.sms, undefined);

    // The visit's description: doctors write it, reception too (as the clinic asked); the log keeps no text.
    const described = await call("PUT", `/api/appointments/${reuse.body.id}/treatment`, "dr.kowalska", {
      text: "Wypełnienie 36, zalecona kontrola za pół roku.",
    });
    assert.equal(described.status, 200);
    const logged = await db.query(
      "SELECT changes FROM audit_log WHERE entity = 'appointment' AND entity_id = $1 ORDER BY id DESC LIMIT 1",
      [String(reuse.body.id)],
    );
    assert.deepEqual(logged.rows[0].changes, { fields: ["treatmentNotes"] });

    const card = await call("GET", `/api/patients/${patientId}`, "dr.kowalska");
    assert.equal(
      card.body.appointments.find((a: { id: number }) => a.id === reuse.body.id).treatmentNotes,
      "Wypełnienie 36, zalecona kontrola za pół roku.",
    );
    assert.equal(card.body.appointments.length, 2);
    assert.deepEqual(card.body.medicalFlags, ["cukrzyca"]);
  });

  test("double visits: refused by default, booked on purpose side by side, a third still asks", async () => {
    const staffId = (await call("GET", "/api/staff", "admin")).body[0].id;
    const patientId = (await call("GET", "/api/patients?q=testowy", "admin")).body[0].id;
    const at = (start: string, end: string, extra: object = {}) => ({
      siteId: "turek",
      staffId,
      patientId,
      startsAt: `2026-12-03T${start}:00Z`,
      endsAt: `2026-12-03T${end}:00Z`,
      ...extra,
    });
    const a = await call("POST", "/api/appointments", "recepcja.turek", at("08:00", "09:00"));
    assert.equal(a.status, 201);
    const clash = await call("POST", "/api/appointments", "recepcja.turek", at("08:30", "09:00"));
    assert.deepEqual([clash.status, clash.body.code], [409, "overlap"]);
    const b = await call("POST", "/api/appointments", "recepcja.turek", at("08:30", "09:00", { allowOverlap: true }));
    assert.equal(b.status, 201);
    // A third visit beside the pair is refused again unless booked as double too.
    const third = await call("POST", "/api/appointments", "recepcja.turek", at("08:45", "09:15"));
    assert.deepEqual([third.status, third.body.code], [409, "overlap"]);

    // Moving onto another visit asks too; "Przenieś jako podwójną" lets it through.
    const c = await call("POST", "/api/appointments", "recepcja.turek", at("10:00", "10:30"));
    const onto = { startsAt: "2026-12-03T08:00:00Z" };
    const refused = await call("PATCH", `/api/appointments/${c.body.id}`, "recepcja.turek", onto);
    assert.deepEqual([refused.status, refused.body.code], [409, "overlap"]);
    assert.equal((await call("PATCH", `/api/appointments/${c.body.id}`, "recepcja.turek", { ...onto, allowOverlap: true })).status, 200);
    // Bringing back a cancelled visit onto a taken slot asks as well.
    assert.equal((await call("PATCH", `/api/appointments/${c.body.id}`, "recepcja.turek", { status: "cancelled" })).status, 200);
    const d = await call("POST", "/api/appointments", "recepcja.turek", at("11:00", "11:30"));
    assert.equal((await call("PATCH", `/api/appointments/${d.body.id}`, "recepcja.turek", { status: "cancelled" })).status, 200);
    await call("POST", "/api/appointments", "recepcja.turek", at("11:00", "11:30"));
    const revived = await call("PATCH", `/api/appointments/${d.body.id}`, "recepcja.turek", { status: "booked" });
    assert.deepEqual([revived.status, revived.body.code], [409, "overlap"]);
    // "Przywróć jako podwójną wizytę" brings it back beside the visit booked in its place.
    const revivedDouble = await call("PATCH", `/api/appointments/${d.body.id}`, "recepcja.turek", { status: "booked", allowOverlap: true });
    assert.equal(revivedDouble.status, 200);
    // A cancelled half of a double visit comes back the same way.
    assert.equal((await call("PATCH", `/api/appointments/${b.body.id}`, "recepcja.turek", { status: "cancelled" })).status, 200);
    const pairBack = await call("PATCH", `/api/appointments/${b.body.id}`, "recepcja.turek", { status: "booked" });
    assert.deepEqual([pairBack.status, pairBack.body.code], [409, "overlap"]);
    assert.equal((await call("PATCH", `/api/appointments/${b.body.id}`, "recepcja.turek", { status: "booked", allowOverlap: true })).status, 200);

    const day = await call("GET", "/api/appointments?site=turek&from=2026-12-03T00:00:00Z&to=2026-12-04T00:00:00Z", "recepcja.turek");
    const flag = (id: number) => day.body.find((v: { id: number }) => v.id === id).overlapAllowed;
    assert.deepEqual([flag(a.body.id), flag(b.body.id), flag(c.body.id)], [false, true, true]);
  });

  test("calendar range: only what overlaps it, long entries included, same start in order of id, any order of from and to", async () => {
    const [{ id: staffId }] = (await db.query<{ id: number }>("INSERT INTO staff (name) VALUES ('Dr Zakres') RETURNING id")).rows;
    const add = async (start: string, end: string, status = "booked") =>
      (
        await db.query<{ id: number }>(
          `INSERT INTO appointments (site_id, staff_id, title, starts_at, ends_at, status, overlap_allowed)
           VALUES ('turek', $1, 'Zakres', $2, $3, $4, true) RETURNING id`,
          [staffId, `2027-02-${start}:00Z`, `2027-02-${end}:00Z`, status],
        )
      ).rows[0].id;
    const long = await add("01T08:00", "04T08:00");
    const before = await add("03T08:30", "03T09:00");
    const first = await add("03T09:00", "03T10:00");
    const second = await add("03T09:00", "03T09:30");
    const cancelled = await add("03T09:00", "03T09:30", "cancelled");
    await add("03T09:00", "03T09:30", "deleted");
    const next = await add("03T10:00", "03T11:00");
    // Rewritten rows move in the table; the order must not follow them.
    await db.query("UPDATE appointments SET notes = 'x' WHERE id = $1", [first]);
    const ids = async (from: string, to: string) => {
      const res = await call("GET", `/api/appointments?site=all&staffId=${staffId}&from=2027-02-${from}:00Z&to=2027-02-${to}:00Z`, "recepcja.turek");
      assert.equal(res.status, 200);
      return res.body.map((a: { id: number }) => a.id);
    };
    assert.deepEqual(await ids("03T00:00", "04T00:00"), [long, before, first, second, cancelled, next]);
    // A visit that ends when the range starts, or starts when it ends, is outside.
    assert.deepEqual(await ids("03T09:00", "03T10:00"), [long, first, second, cancelled]);
    // An empty or reversed range answers with the visits lasting through all of it.
    assert.deepEqual(await ids("03T09:15", "03T09:15"), [long, first, second, cancelled]);
    assert.deepEqual(await ids("03T09:45", "03T09:15"), [long, first]);
    assert.deepEqual(await ids("03T09:00", "03T09:00"), [long]);
    // The long entry holds its slot on its last day too.
    const clash = await call("POST", "/api/appointments", "recepcja.turek", { siteId: "turek", staffId, startsAt: "2027-02-04T07:00:00Z", endsAt: "2027-02-04T07:30:00Z" });
    assert.deepEqual([clash.status, clash.body.code], [409, "overlap"]);
  });

  test("visits in a time range are found through the index, not by reading them all", async () => {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO appointments (site_id, staff_id, title, starts_at, ends_at, overlap_allowed)
         SELECT 'turek', (SELECT min(id) FROM staff), 'Indeks', t, t + interval '30 minutes', true
           FROM generate_series('2020-01-01T08:00Z'::timestamptz, '2025-12-31T08:00Z', interval '8 hours') t`,
      );
      const { rows } = await client.query(`EXPLAIN SELECT 1 FROM appointments a WHERE ${visitOverlaps("$1", "$2")}`, ["2025-12-01T00:00Z", "2025-12-02T00:00Z"]);
      assert.match(rows.map((r) => r["QUERY PLAN"]).join("\n"), /appointments_time_idx/);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  // Good test: exposed a deadlock that was already on main (docs/test-audit.md).
  test("one slot booked by many at once: exactly one gets it", async () => {
    const [{ id: staffId }] = (await db.query<{ id: number }>("INSERT INTO staff (name) VALUES ('Dr Tłok') RETURNING id")).rows;
    for (let round = 0; round < 5; round++) {
      const startsAt = `2027-03-0${round + 1}T09:00:00Z`;
      const endsAt = `2027-03-0${round + 1}T09:30:00Z`;
      const answers = await Promise.all(
        Array.from({ length: 3 }, () => call("POST", "/api/appointments", "recepcja.turek", { siteId: "turek", staffId, startsAt, endsAt })),
      );
      // Not "the others get 409": Postgres may end two inserts waiting for each other as a deadlock, which is a 500.
      assert.equal(answers.filter((a) => a.status === 201).length, 1);
      const { rowCount } = await db.query("SELECT 1 FROM appointments WHERE staff_id = $1 AND starts_at = $2", [staffId, startsAt]);
      assert.equal(rowCount, 1);
    }
  });

  test("doctors book and edit visits, add a patient while booking, still cannot manage the schedule", async () => {
    const staffId = (await call("GET", "/api/staff", "admin")).body[0].id;
    const patient = await call("POST", "/api/patients", "dr.kowalska", { firstName: "Ola", lastName: "Odlekarza" });
    assert.equal(patient.status, 201);
    const visit = await call("POST", "/api/appointments", "dr.kowalska", {
      siteId: "turek",
      staffId,
      patientId: patient.body.id,
      startsAt: "2026-12-04T09:00:00Z",
      endsAt: "2026-12-04T09:30:00Z",
    });
    assert.equal(visit.status, 201);
    const moved = await call("PATCH", `/api/appointments/${visit.body.id}`, "dr.kowalska", { startsAt: "2026-12-04T10:00:00Z", notes: "kontrola" });
    assert.equal(moved.status, 200);
    assert.equal((await call("PATCH", `/api/appointments/${visit.body.id}`, "dr.kowalska", { status: "cancelled" })).status, 200);
    // The cancelled visit's time is free again, for a new patient, booked by the doctor too.
    const instead = await call("POST", "/api/appointments", "dr.kowalska", {
      siteId: "turek",
      staffId,
      title: "Konsultacja",
      startsAt: "2026-12-04T10:00:00Z",
      endsAt: "2026-12-04T10:30:00Z",
    });
    assert.equal(instead.status, 201);
    const log = await db.query("SELECT action FROM audit_log WHERE entity = 'appointment' AND entity_id = $1 ORDER BY id", [String(visit.body.id)]);
    assert.deepEqual(log.rows.map((r) => r.action), ["appointment.create", "appointment.update", "appointment.update"]);
    assert.equal(
      (await call("POST", "/api/schedules", "dr.kowalska", { staffId, siteId: "turek", startsAt: "2026-12-05T07:00:00Z", endsAt: "2026-12-05T15:00:00Z" })).status,
      403,
    );
  });

  test("notes in the calendar: no patient, never block a visit, edited and deleted, text kept out of the log", async () => {
    const staffId = (await call("GET", "/api/staff", "admin")).body[0].id;
    const patientId = (await call("GET", "/api/patients?q=testowy", "admin")).body[0].id;
    const slot = { siteId: "turek", staffId, startsAt: "2026-12-04T08:00:00Z", endsAt: "2026-12-04T08:30:00Z" };
    const note = await call("POST", "/api/appointments", "recepcja.turek", { ...slot, kind: "note", notes: "  Oddzwonić do p. Nowak  " });
    assert.equal(note.status, 201);
    // Empty, with a patient or without an end: refused.
    assert.equal((await call("POST", "/api/appointments", "recepcja.turek", { ...slot, kind: "note", notes: " " })).status, 400);
    assert.equal((await call("POST", "/api/appointments", "recepcja.turek", { ...slot, kind: "note", notes: "x", patientId })).status, 400);
    const { endsAt: _, ...noEnd } = slot;
    assert.equal((await call("POST", "/api/appointments", "recepcja.turek", { ...noEnd, kind: "note", notes: "x" })).status, 400);
    // Doctors and hygienists write notes too, as the doctors asked.
    const byDoctor = await call("POST", "/api/appointments", "dr.kowalska", { ...slot, kind: "note", notes: "Konsultacja z technikiem" });
    assert.equal(byDoctor.status, 201);
    const byHygienist = await call("POST", "/api/appointments", "higienistka", { ...slot, kind: "note", notes: "Sterylizacja" });
    assert.equal(byHygienist.status, 201);

    // A visit can still be booked over the note, and a second note over a visit too.
    const visit = await call("POST", "/api/appointments", "recepcja.turek", { ...slot, patientId });
    assert.equal(visit.status, 201);
    const second = await call("POST", "/api/appointments", "recepcja.turek", { ...slot, kind: "note", notes: "Drugi fotel wolny" });
    assert.equal(second.status, 201);

    const read = async () =>
      (await call("GET", "/api/appointments?site=turek&from=2026-12-04T00:00:00Z&to=2026-12-05T00:00:00Z", "recepcja.turek")).body as {
        id: number; kind: string; notes: string; patientId: number | null; startsAt: string;
      }[];
    const shown = (await read()).find((a) => a.id === note.body.id)!;
    assert.deepEqual([shown.kind, shown.notes, shown.patientId], ["note", "Oddzwonić do p. Nowak", null]);
    assert.equal((await read()).find((a) => a.id === visit.body.id)!.kind, "visit");

    // Moved onto the visit and edited; it cannot become empty or get a service.
    const moved = await call("PATCH", `/api/appointments/${note.body.id}`, "recepcja.turek", { startsAt: "2026-12-04T08:15:00Z", notes: "Oddzwonić jutro" });
    assert.equal(moved.status, 200);
    assert.equal((await call("PATCH", `/api/appointments/${byDoctor.body.id}`, "dr.kowalska", { notes: "Konsultacja przełożona" })).status, 200);
    assert.equal((await call("PATCH", `/api/appointments/${note.body.id}`, "recepcja.turek", { notes: "" })).status, 400);
    assert.equal((await call("PATCH", `/api/appointments/${note.body.id}`, "recepcja.turek", { title: "Usługa" })).status, 400);

    // Deleted notes vanish from the calendar; anyone who books visits deletes notes.
    assert.equal((await call("DELETE", `/api/appointments/${byHygienist.body.id}`, "higienistka")).status, 200);
    assert.equal((await call("DELETE", `/api/appointments/${note.body.id}`, "recepcja.turek")).status, 200);
    assert.equal((await call("DELETE", `/api/appointments/${note.body.id}`, "recepcja.turek")).status, 404);
    assert.equal((await read()).some((a) => a.id === note.body.id), false);

    const log = await db.query("SELECT changes::text AS c FROM audit_log WHERE entity = 'appointment' AND entity_id = $1", [String(note.body.id)]);
    assert.ok(log.rows.length >= 3);
    for (const r of log.rows) assert.doesNotMatch(r.c, /Oddzwonić/);
  });

  test("a note about a patient (remote check-up): on their card and the calendar tile, never one of their visits", async () => {
    const staffId = (await call("GET", "/api/staff", "admin")).body[0].id;
    const patientId = (await call("GET", "/api/patients?q=testowy", "admin")).body[0].id;
    const slot = { siteId: "turek", staffId, startsAt: "2026-12-07T17:00:00Z", endsAt: "2026-12-07T17:15:00Z" };
    const note = await call("POST", "/api/appointments", "dr.kowalska", { ...slot, kind: "note", notes: "Kontrola zdalna", notePatientId: patientId });
    assert.equal(note.status, 201);
    // Only a note names a patient this way; an unknown card is refused.
    assert.equal((await call("POST", "/api/appointments", "recepcja.turek", { ...slot, kind: "block", notePatientId: patientId })).status, 400);
    assert.equal((await call("POST", "/api/appointments", "recepcja.turek", { ...slot, patientId, notePatientId: patientId })).status, 400);
    assert.equal((await call("POST", "/api/appointments", "recepcja.turek", { ...slot, kind: "note", notes: "x", notePatientId: 999999 })).status, 400);

    const tile = (await call("GET", "/api/appointments?site=turek&from=2026-12-07T00:00:00Z&to=2026-12-08T00:00:00Z", "recepcja.turek")).body.find(
      (a: { id: number }) => a.id === note.body.id,
    );
    assert.deepEqual([tile.kind, tile.patientId, tile.notePatientId, tile.notePatientName], ["note", null, patientId, "Jan Testowy"]);

    // Read as the doctor: the patient history test further on expects her to have viewed the card last.
    const card = async () => (await call("GET", `/api/patients/${patientId}`, "dr.kowalska")).body;
    let c = await card();
    assert.deepEqual(c.calendarNotes.map((n: { id: number; notes: string }) => [n.id, n.notes]), [[note.body.id, "Kontrola zdalna"]]);
    assert.equal(c.appointments.some((a: { id: number }) => a.id === note.body.id), false, "not among the patient's visits");
    // Not a visit for the patient list either ("bez wizyt" stays as it was).
    const raw = await db.query("SELECT patient_id, kind FROM appointments WHERE id = $1", [note.body.id]);
    assert.deepEqual([raw.rows[0].patient_id, raw.rows[0].kind], [null, "note"]);

    // Taken off and put back; a visit has no note patient to set.
    assert.equal((await call("PATCH", `/api/appointments/${note.body.id}`, "recepcja.turek", { notePatientId: null })).status, 200);
    assert.deepEqual((await card()).calendarNotes, []);
    assert.equal((await call("PATCH", `/api/appointments/${note.body.id}`, "recepcja.turek", { notePatientId: patientId })).status, 200);
    const visit = await call("POST", "/api/appointments", "recepcja.turek", { siteId: "turek", staffId, patientId, startsAt: "2026-12-07T08:00:00Z", endsAt: "2026-12-07T08:30:00Z" });
    assert.equal((await call("PATCH", `/api/appointments/${visit.body.id}`, "recepcja.turek", { notePatientId: patientId })).status, 400);

    // Deleted, it leaves the card too.
    assert.equal((await call("DELETE", `/api/appointments/${note.body.id}`, "recepcja.turek")).status, 200);
    c = await card();
    assert.deepEqual(c.calendarNotes, []);
  });

  test("blokada: closes the time for visits over several days, with an optional note; visits already there stay", async () => {
    const staffId = (await call("GET", "/api/staff", "admin")).body[0].id;
    const patientId = (await call("GET", "/api/patients?q=testowy", "admin")).body[0].id;
    // A visit already booked inside the period, then a block from 14:00 one day to 12:00 two days later.
    const before = await call("POST", "/api/appointments", "recepcja.turek", { siteId: "turek", staffId, patientId, startsAt: "2026-12-15T08:00:00Z", endsAt: "2026-12-15T08:30:00Z" });
    assert.equal(before.status, 201);
    const range = { siteId: "turek", staffId, startsAt: "2026-12-14T13:00:00Z", endsAt: "2026-12-16T11:00:00Z" };
    const block = await call("POST", "/api/appointments", "recepcja.turek", { ...range, kind: "block", notes: "  Szkolenie  " });
    assert.equal(block.status, 201);
    assert.match(block.body.warnings.join(" "), /jest już 1 wizyta/);
    // Without a note too, but never with a patient or without an end.
    const bare = await call("POST", "/api/appointments", "dr.kowalska", { siteId: "turek", staffId, kind: "block", startsAt: "2026-12-18T07:00:00Z", endsAt: "2026-12-18T09:00:00Z" });
    assert.equal(bare.status, 201);
    assert.equal((await call("POST", "/api/appointments", "recepcja.turek", { ...range, kind: "block", patientId })).status, 400);
    const { endsAt: _, ...noEnd } = range;
    assert.equal((await call("POST", "/api/appointments", "recepcja.turek", { ...noEnd, kind: "block" })).status, 400);

    // No visit goes in: not on the middle day, not as a double visit, not moved or brought back there.
    const inside = { siteId: "turek", staffId, patientId, startsAt: "2026-12-15T10:00:00Z", endsAt: "2026-12-15T10:30:00Z" };
    const refused = await call("POST", "/api/appointments", "recepcja.turek", inside);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /zablokowany \(Szkolenie\): 14\.12\.2026 14:00–16\.12\.2026 12:00/);
    assert.notEqual(refused.body.code, "overlap");
    assert.equal((await call("POST", "/api/appointments", "recepcja.turek", { ...inside, allowOverlap: true })).status, 409);
    const outside = await call("POST", "/api/appointments", "recepcja.turek", { ...inside, startsAt: "2026-12-16T11:00:00Z", endsAt: "2026-12-16T11:30:00Z" });
    assert.equal(outside.status, 201);
    assert.equal((await call("PATCH", `/api/appointments/${outside.body.id}`, "recepcja.turek", { startsAt: "2026-12-16T10:30:00Z" })).status, 409);
    assert.equal((await call("DELETE", `/api/appointments/${outside.body.id}`, "recepcja.turek")).status, 200);
    await call("PATCH", `/api/appointments/${block.body.id}`, "recepcja.turek", { endsAt: "2026-12-16T12:00:00Z" });
    assert.equal((await call("POST", `/api/appointments/${outside.body.id}/restore`, "recepcja.turek", {})).status, 409);
    // A note still goes anywhere: it holds no time.
    assert.equal((await call("POST", "/api/appointments", "recepcja.turek", { ...inside, patientId: undefined, kind: "note", notes: "x" })).status, 201);
    // The visit booked before the block stays where it was.
    assert.equal((await db.query("SELECT status FROM appointments WHERE id = $1", [before.body.id])).rows[0].status, "booked");

    // It shows on each of its days; its note can be changed or emptied, and it can be moved.
    const day = async (d: string) =>
      ((await call("GET", `/api/appointments?site=turek&from=${d}T00:00:00Z&to=${d}T23:00:00Z`, "recepcja.turek")).body as { id: number; kind: string; notes: string | null }[]).find(
        (a) => a.id === block.body.id,
      );
    assert.deepEqual([(await day("2026-12-15"))?.kind, (await day("2026-12-15"))?.notes], ["block", "Szkolenie"]);
    assert.ok(await day("2026-12-16"));
    assert.equal((await call("PATCH", `/api/appointments/${block.body.id}`, "recepcja.turek", { notes: " " })).status, 200);
    assert.equal((await day("2026-12-14"))?.notes, null);
    assert.equal((await call("PATCH", `/api/appointments/${block.body.id}`, "recepcja.turek", { title: "Usługa" })).status, 400);

    // Removed, the time is free again; it never goes to "Kosz".
    assert.equal((await call("DELETE", `/api/appointments/${block.body.id}`, "recepcja.turek")).status, 200);
    assert.equal((await call("DELETE", `/api/appointments/${block.body.id}`, "recepcja.turek")).body.error, "Nie ma takiej blokady.");
    assert.equal((await call("POST", "/api/appointments", "recepcja.turek", inside)).status, 201);
    assert.ok(!(await call("GET", "/api/appointments/trash?site=turek", "recepcja.turek")).body.some((a: { id: number }) => a.id === block.body.id));
    const log = await db.query("SELECT changes::text AS c FROM audit_log WHERE entity = 'appointment' AND entity_id = $1", [String(block.body.id)]);
    for (const r of log.rows) assert.doesNotMatch(r.c, /Szkolenie/);
  });

  test("kosz: anyone books and deletes a visit; it leaves the calendar and comes back as it was", async () => {
    const staffId = (await call("GET", "/api/staff", "admin")).body[0].id;
    const patientId = (await call("GET", "/api/patients?q=testowy", "admin")).body[0].id;
    const slot = { siteId: "turek", staffId, startsAt: "2026-12-08T08:00:00Z", endsAt: "2026-12-08T08:30:00Z" };
    const day = "/api/appointments?site=turek&from=2026-12-08T00:00:00Z&to=2026-12-09T00:00:00Z";
    // A hygienist books and edits a visit, as everyone does now.
    const visit = await call("POST", "/api/appointments", "higienistka", { ...slot, patientId });
    assert.equal(visit.status, 201);
    const id = visit.body.id;
    assert.equal((await call("PATCH", `/api/appointments/${id}`, "higienistka", { status: "confirmed" })).status, 200);

    assert.equal((await call("DELETE", `/api/appointments/${id}`, "higienistka")).status, 200);
    assert.equal((await call("DELETE", `/api/appointments/${id}`, "higienistka")).status, 404);
    assert.equal((await call("GET", day, "recepcja.turek")).body.some((a: { id: number }) => a.id === id), false);
    assert.equal((await call("PATCH", `/api/appointments/${id}`, "recepcja.turek", { notes: "x" })).status, 400);

    const trash = await call("GET", "/api/appointments/trash?site=turek", "dr.kowalska");
    assert.equal(trash.status, 200);
    const binned = trash.body.find((a: { id: number }) => a.id === id);
    assert.deepEqual([binned.deletedBy, binned.deletedFromStatus, binned.patientName], ["Higienistka", "confirmed", "Jan Testowy"]);
    assert.equal((await call("GET", "/api/appointments/trash?site=poddebice", "admin")).body.some((a: { id: number }) => a.id === id), false);

    // Its slot is free while it is in the bin; restoring onto a new visit asks first, then comes back as a double.
    const instead = await call("POST", "/api/appointments", "recepcja.turek", { ...slot, patientId });
    assert.equal(instead.status, 201);
    const clash = await call("POST", `/api/appointments/${id}/restore`, "dr.kowalska", {});
    assert.deepEqual([clash.status, clash.body.code], [409, "overlap"]);
    const back = await call("POST", `/api/appointments/${id}/restore`, "dr.kowalska", { allowOverlap: true });
    assert.deepEqual([back.status, back.body.status], [200, "confirmed"]);
    const shown = (await call("GET", day, "recepcja.turek")).body.find((a: { id: number }) => a.id === id);
    assert.deepEqual([shown.status, shown.overlapAllowed], ["confirmed", true]);
    assert.equal((await call("GET", "/api/appointments/trash", "admin")).body.some((a: { id: number }) => a.id === id), false);
    assert.equal((await call("POST", `/api/appointments/${id}/restore`, "admin", {})).status, 404);

    const log = await db.query("SELECT changes->>'status' AS s FROM audit_log WHERE entity = 'appointment' AND entity_id = $1 ORDER BY id", [String(id)]);
    assert.deepEqual(log.rows.map((r) => r.s), [null, "confirmed", "deleted", "confirmed"]);
  });

  test("first-time patient: marked until a visit of theirs has taken place, Versum history included", async () => {
    const staffId = (await call("GET", "/api/staff", "admin")).body[0].id;
    const created = await call("POST", "/api/patients", "recepcja.turek", { firstName: "Ewa", lastName: "Pierwszorazowa" });
    const patientId = created.body.id;
    const book = async (day: string) =>
      (
        await call("POST", "/api/appointments", "recepcja.turek", {
          siteId: "turek",
          staffId,
          patientId,
          startsAt: `2026-12-${day}T13:00:00Z`,
          endsAt: `2026-12-${day}T13:30:00Z`,
        })
      ).body.id as number;
    const first = await book("10");
    const second = await book("17");
    const read = async () => {
      const res = await call("GET", "/api/appointments?site=turek&from=2026-12-01T00:00:00Z&to=2026-12-31T00:00:00Z", "recepcja.turek");
      const of = (id: number) => res.body.find((v: { id: number }) => v.id === id).firstVisit;
      return [of(first), of(second)];
    };
    // Nothing has taken place yet: both are first-time visits.
    assert.deepEqual(await read(), [true, true]);
    // A cancelled visit does not count.
    await call("PATCH", `/api/appointments/${first}`, "recepcja.turek", { status: "cancelled" });
    assert.deepEqual(await read(), [true, true]);
    // A closed visit earlier (here an imported Versum one) makes every later visit a returning one.
    await db.query(
      `INSERT INTO appointments (site_id, staff_id, patient_id, starts_at, ends_at, status, source)
       VALUES ('turek', $1, $2, '2024-05-06T08:00:00Z', '2024-05-06T08:30:00Z', 'done', 'import')`,
      [staffId, patientId],
    );
    assert.deepEqual(await read(), [false, false]);
    // A block (no patient) is never a first-time visit.
    const block = await call("POST", "/api/appointments", "recepcja.turek", {
      siteId: "turek",
      staffId,
      title: "Przerwa",
      startsAt: "2026-12-10T15:00:00Z",
      endsAt: "2026-12-10T15:30:00Z",
    });
    const res = await call("GET", "/api/appointments?site=turek&from=2026-12-10T00:00:00Z&to=2026-12-11T00:00:00Z", "recepcja.turek");
    assert.equal(res.body.find((v: { id: number }) => v.id === block.body.id).firstVisit, false);
  });

  // Good test: caught a broken access rule (docs/test-audit.md).
  test("patient history: edits, card views and visit changes, admin only", async () => {
    const patientId = (await call("GET", "/api/patients?q=testowy", "admin")).body[0].id;
    assert.equal((await call("GET", `/api/patients/${patientId}/history`, "recepcja.turek")).status, 403);
    const history = await call("GET", `/api/patients/${patientId}/history`, "admin");
    assert.equal(history.status, 200);
    const actions = history.body.map((e: { action: string }) => e.action);
    for (const action of ["patient.create", "patient.update", "patient.view", "appointment.create", "appointment.update"]) {
      assert.ok(actions.includes(action), action);
    }
    const view = history.body.find((e: { action: string }) => e.action === "patient.view");
    assert.equal(view.userName, "Dr Kowalska");
  });

  test("patient history: own entries only, visits moved away or in the trash, newest first, at most 200", async () => {
    const [one, two] = (await db.query("INSERT INTO patients (first_name, last_name) VALUES ('Historia', 'Pierwsza'), ('Historia', 'Druga') RETURNING id")).rows.map((r) => r.id as number);
    const visits = (
      await db.query(
        `INSERT INTO appointments (id, site_id, staff_id, patient_id, starts_at, ends_at, overlap_allowed)
         SELECT 900000 + n, 'turek', (SELECT min(id) FROM staff), $1, '2023-05-01T08:00:00Z', '2023-05-01T08:30:00Z', true
           FROM generate_series(1, 4) n RETURNING id`,
        [one],
      )
    ).rows.map((r) => r.id as number);
    const [kept, moved, trashed, removed] = visits;
    const log = (entity: string, id: number, at: string, times = 1) =>
      db.query("INSERT INTO audit_log (at, action, entity, entity_id) SELECT $3, 'test', $1, $2 FROM generate_series(1, $4)", [entity, String(id), at, times]);
    const read = async (id: number) =>
      (await call("GET", `/api/patients/${id}/history`, "admin")).body as { id: number; at: string; entity: string; entityId: string }[];
    const keys = async (id: number) => (await read(id)).map((e) => `${e.entity} ${e.entityId}`);
    assert.deepEqual(await read(one), []);

    // All at the same moment: the entry written last comes first.
    for (const id of visits) await log("appointment", id, "2023-04-01T08:00:00Z");
    await log("patient", one, "2023-04-01T08:00:00Z");
    // Same number, other kind of entry: not this patient's.
    await log("appointment", one, "2023-04-01T08:00:00Z");
    await log("patient", kept, "2023-04-01T08:00:00Z");
    await db.query("UPDATE appointments SET patient_id = $2 WHERE id = $1", [moved, two]);
    await db.query("UPDATE appointments SET status = 'deleted', deleted_at = now(), deleted_from_status = 'booked' WHERE id = $1", [trashed]);
    await db.query("DELETE FROM appointments WHERE id = $1", [removed]);
    assert.deepEqual(await keys(one), [`patient ${one}`, `appointment ${trashed}`, `appointment ${kept}`]);
    assert.deepEqual(await keys(two), [`appointment ${moved}`]);

    await log("patient", one, "2023-04-02T08:00:00Z", 150);
    await log("appointment", kept, "2023-04-02T08:00:00Z", 150);
    const full = await read(one);
    assert.equal(full.length, 200);
    assert.deepEqual(full.map((e) => e.id), full.map((e) => e.id).sort((a, b) => b - a));
    assert.equal(full.filter((e) => e.entity === "appointment").length, 150);
  });

  test("printing a card: logged as a printout, with amounts, never without a login", async () => {
    const patientId = (await call("GET", "/api/patients?q=testowy", "admin")).body[0].id;
    const visit = (await db.query("SELECT id FROM appointments WHERE patient_id = $1 ORDER BY id LIMIT 1", [patientId])).rows[0];
    await db.query("INSERT INTO appointment_payments (appointment_id, method, amount) VALUES ($1, 'cash', 250)", [visit.id]);

    assert.equal((await call("GET", `/api/patients/${patientId}/print`, null)).status, 401);
    const byReception = await call("GET", `/api/patients/${patientId}/print`, "recepcja.turek");
    assert.equal(byReception.status, 200);
    assert.ok(byReception.body.appointments.length > 0);
    assert.deepEqual(byReception.body.appointments.find((a: { id: number }) => a.id === visit.id).payments, [{ method: "cash", methodLabel: null, amount: 250 }]);
    const byDoctor = await call("GET", `/api/patients/${patientId}/print`, "dr.kowalska");
    const paid = byDoctor.body.appointments.find((a: { id: number }) => a.id === visit.id);
    assert.deepEqual(paid.payments, [{ method: "cash", methodLabel: null, amount: 250 }]);

    const logged = await db.query(
      `SELECT u.login FROM audit_log l JOIN users u ON u.id = l.user_id
        WHERE l.action = 'patient.print' AND l.entity_id = $1 ORDER BY l.id`,
      [String(patientId)],
    );
    assert.deepEqual(logged.rows.map((r) => r.login), ["recepcja.turek", "dr.kowalska"]);
    assert.equal((await call("GET", "/api/patients/999999/print", "admin")).status, 404);
  });

  test("a confirmed move texts the patient through the gateway when asked", async () => {
    const texts: { to: string; text: string }[] = [];
    const texting = buildApp(db, {
      twoFactor: false,
      sendSms: async (to, text) => {
        texts.push({ to, text });
        return { sent: true };
      },
    });
    const send = (url: string, payload: object) =>
      texting.inject({ method: "PATCH", url, payload, headers: { authorization: `Bearer ${tokens["recepcja.turek"]}` } });
    const visit = (await db.query("SELECT a.id FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE p.phone IS NOT NULL LIMIT 1")).rows[0];
    const moved = await send(`/api/appointments/${visit.id}`, { startsAt: "2026-12-01T13:00:00Z", notifyPatient: true });
    assert.equal(moved.statusCode, 200);
    assert.match(moved.json().sms, /^Wysłano SMS/);
    assert.equal(texts.length, 1);
    assert.match(texts[0]!.text, /01\.12\.2026 godz\. 14:00, Turek/);
    // No tick, no text.
    await send(`/api/appointments/${visit.id}`, { startsAt: "2026-12-01T13:30:00Z" });
    assert.equal(texts.length, 1);
    const log = await db.query(
      "SELECT changes FROM audit_log WHERE action = 'appointment.notify' AND entity_id = $1 ORDER BY id DESC LIMIT 1",
      [String(visit.id)],
    );
    assert.deepEqual(log.rows[0].changes, { channel: "sms", sent: true });
    await texting.close();
  });

  test("failed logins are limited and logged", async () => {
    const limited = buildApp(db, { loginLimiter: createLoginLimiter({ maxPerLogin: 2 }), twoFactor: false });
    const attempt = (password: string) =>
      limited.inject({ method: "POST", url: "/api/auth/login", payload: { login: "admin", password } });
    assert.equal((await attempt("wrong-1")).statusCode, 401);
    assert.equal((await attempt("wrong-2")).statusCode, 401);
    const blocked = await attempt(PASSWORD);
    assert.equal(blocked.statusCode, 429);
    assert.ok(Number(blocked.headers["retry-after"]) > 0);
    const failed = await db.query("SELECT entity_id FROM audit_log WHERE action = 'auth.failed'");
    assert.ok(failed.rows.some((r) => r.entity_id === "admin"));
    await limited.close();
  });
});
