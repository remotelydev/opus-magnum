import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { deskState, overlappingDay, twoSitesOneDay } from "./settings.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

const PASSWORD = "correct-horse-battery";
const BOT_KEY = "desk-test-bot-key";

test("overlappingDay finds two ranges that clash on one weekday", () => {
  assert.equal(
    overlappingDay([
      { weekday: 1, siteId: "turek", starts: "08:00", ends: "12:00" },
      { weekday: 1, siteId: "poddebice", starts: "13:00", ends: "18:00" },
      { weekday: 2, siteId: "turek", starts: "08:00", ends: "16:00" },
    ]),
    null,
  );
  assert.equal(
    overlappingDay([
      { weekday: 3, siteId: "turek", starts: "08:00", ends: "12:30" },
      { weekday: 3, siteId: "poddebice", starts: "12:00", ends: "18:00" },
    ]),
    3,
  );
});

test("overlappingDay per clinic: a calendar column may work in both clinics at once", () => {
  const friday = [
    { weekday: 5, siteId: "poddebice", starts: "09:00", ends: "18:00" },
    { weekday: 5, siteId: "turek", starts: "14:00", ends: "20:00" },
  ];
  assert.equal(overlappingDay(friday), 5);
  assert.equal(overlappingDay(friday, true), null);
  assert.equal(overlappingDay([...friday, { weekday: 5, siteId: "turek", starts: "08:00", ends: "15:00" }], true), 5);
});

test("twoSitesOneDay: one clinic a day, different clinics on different days", () => {
  assert.equal(
    twoSitesOneDay([
      { weekday: 1, siteId: "turek" },
      { weekday: 1, siteId: "turek" },
      { weekday: 2, siteId: "poddebice" },
    ]),
    null,
  );
  assert.equal(
    twoSitesOneDay([
      { weekday: 4, siteId: "turek" },
      { weekday: 4, siteId: "poddebice" },
    ]),
    4,
  );
});

describe("settings API", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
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
    app = buildApp(db, { publicOrigins: ["https://dentaplus.pl"], twoFactor: false, botKey: BOT_KEY });
    await createUser(db, { login: "admin", name: "Admin", role: "admin", password: PASSWORD });
    await createUser(db, { login: "recepcja", name: "Recepcja", role: "reception", password: PASSWORD });
    await createUser(db, { login: "lekarz", name: "Lekarz", role: "doctor", password: PASSWORD });
    for (const login of ["admin", "recepcja", "lekarz"]) {
      tokens[login] = (await call("POST", "/api/auth/login", null, { login, password: PASSWORD })).body.token;
    }
  });

  after(async () => {
    await app.close();
    await db.end();
  });

  test("staff: admin adds and edits details and sites, others cannot", async () => {
    const created = await call("POST", "/api/staff", "admin", {
      name: " Anna Nowak ",
      title: "lekarz dentysta",
      phone: "600 100 200",
      sites: ["turek"],
    });
    assert.equal(created.status, 201);
    const id = created.body.id;
    assert.equal((await call("PATCH", `/api/staff/${id}`, "recepcja", { active: false })).status, 403);
    assert.equal(
      (await call("PATCH", `/api/staff/${id}`, "admin", { sites: ["turek", "poddebice"], email: "", sortOrder: 2 })).status,
      200,
    );
    const anna = (await call("GET", "/api/staff", "lekarz")).body.find((s: { id: number }) => s.id === id);
    assert.equal(anna.name, "Anna Nowak");
    assert.equal(anna.title, "lekarz dentysta");
    assert.equal(anna.email, null);
    assert.equal(anna.sortOrder, 2);
    assert.deepEqual(anna.sites, ["poddebice", "turek"]);
    // A new person gets a palette colour; admins can change it, and only to a hex colour.
    assert.match(anna.color, /^#[0-9a-f]{6}$/);
    assert.equal((await call("PATCH", `/api/staff/${id}`, "admin", { color: "#AABBCC" })).status, 200);
    assert.equal((await call("PATCH", `/api/staff/${id}`, "admin", { color: "red" })).status, 400);
    const recoloured = (await call("GET", "/api/staff", "lekarz")).body.find((s: { id: number }) => s.id === id);
    assert.equal(recoloured.color, "#aabbcc");
    assert.equal((await call("PATCH", "/api/staff/99999", "admin", { active: false })).status, 404);
  });

  test("opening hours: admin sets the week and holidays, public endpoint applies them", async () => {
    const week = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, opens: "08:00", closes: weekday === 5 ? "16:00" : "20:00" }));
    assert.equal((await call("PUT", "/api/opening-hours/turek", "recepcja", { week })).status, 403);
    assert.equal(
      (await call("PUT", "/api/opening-hours/turek", "admin", { week: [{ weekday: 1, opens: "18:00", closes: "08:00" }] })).status,
      400,
    );
    assert.equal((await call("PUT", "/api/opening-hours/turek", "admin", { week })).status, 200);
    assert.equal((await call("PUT", "/api/opening-hours/nigdzie", "admin", { week })).status, 404);
    // 2030-12-24 is a Tuesday: closed. 2030-12-31 (Tuesday): shorter day.
    assert.equal(
      (await call("PUT", "/api/opening-hours/turek/exceptions/2030-12-24", "admin", { opens: null, closes: null, note: "Wigilia" })).status,
      200,
    );
    assert.equal(
      (await call("PUT", "/api/opening-hours/turek/exceptions/2030-12-31", "admin", { opens: "08:00", closes: "13:00" })).status,
      200,
    );
    assert.equal(
      (await call("PUT", "/api/opening-hours/turek/exceptions/2030-12-30", "admin", { opens: "08:00", closes: null })).status,
      400,
    );

    const settings = await call("GET", "/api/opening-hours", "lekarz");
    const turek = settings.body.sites.find((s: { id: string }) => s.id === "turek");
    assert.equal(turek.week.length, 5);
    assert.deepEqual(turek.week[4], { weekday: 5, opens: "08:00", closes: "16:00" });

    const pub = await app.inject({
      method: "GET",
      url: "/api/public/opening-hours?from=2030-12-23&days=9",
      headers: { origin: "https://dentaplus.pl" },
    });
    assert.equal(pub.statusCode, 200);
    assert.equal(pub.headers["access-control-allow-origin"], "https://dentaplus.pl");
    const site = pub.json().sites.find((s: { id: string }) => s.id === "turek");
    assert.equal(site.week[0].weekday, "poniedziałek");
    assert.equal(site.week[6].open, false);
    const byDate = Object.fromEntries(site.days.map((d: { date: string }) => [d.date, d]));
    assert.deepEqual(byDate["2030-12-23"], { date: "2030-12-23", weekday: "poniedziałek", open: true, opens: "08:00", closes: "20:00", note: null });
    assert.equal(byDate["2030-12-24"].open, false);
    assert.equal(byDate["2030-12-24"].note, "Wigilia");
    assert.equal(byDate["2030-12-28"].open, false); // Saturday
    assert.equal(byDate["2030-12-31"].closes, "13:00");
    assert.equal(site.days.length, 9);

    assert.equal((await call("DELETE", "/api/opening-hours/turek/exceptions/2030-12-31", "admin")).status, 200);
    assert.equal((await call("DELETE", "/api/opening-hours/turek/exceptions/2030-12-31", "admin")).status, 404);
  });

  test("desk hours: Poddębice's schedule, reception marks a day without a desk, the phone asks", async () => {
    // 2030-12-02 is a Monday, 2030-12-04 a Wednesday; times are UTC (Warsaw is UTC+1 in winter).
    const at = (iso: string) => new Date(iso);
    assert.equal(await deskState(db, "poddebice", at("2030-12-02T07:30:00Z")), "present"); // Mon 8:30
    assert.equal(await deskState(db, "poddebice", at("2030-12-02T06:30:00Z")), "absent"); // Mon 7:30
    assert.equal(await deskState(db, "poddebice", at("2030-12-04T10:00:00Z")), "absent"); // Wed 11:00
    assert.equal(await deskState(db, "poddebice", at("2030-12-04T19:15:00Z")), "present"); // Wed 20:15
    assert.equal(await deskState(db, "poddebice", at("2030-12-07T10:00:00Z")), "absent"); // Saturday
    assert.equal(await deskState(db, "turek", at("2030-12-02T07:30:00Z")), "unset"); // no desk hours of its own

    // The week is the admin's; one day reception may mark itself.
    const week = [{ weekday: 1, opens: "08:00", closes: "20:00" }];
    assert.equal((await call("PUT", "/api/desk-hours/poddebice", "recepcja", { week })).status, 403);
    assert.equal((await call("PUT", "/api/desk-hours/poddebice/exceptions/2030-12-02", "lekarz", { opens: null, closes: null })).status, 403);
    assert.equal(
      (await call("PUT", "/api/desk-hours/poddebice/exceptions/2030-12-02", "recepcja", { opens: null, closes: null, note: "nie ma rejestracji" })).status,
      200,
    );
    assert.equal(await deskState(db, "poddebice", at("2030-12-02T07:30:00Z")), "absent");
    assert.equal(
      (await call("PUT", "/api/desk-hours/poddebice/exceptions/2030-12-02", "recepcja", { opens: "12:00", closes: "14:00" })).status,
      200,
    );
    assert.equal(await deskState(db, "poddebice", at("2030-12-02T07:30:00Z")), "absent");
    assert.equal(await deskState(db, "poddebice", at("2030-12-02T12:00:00Z")), "present");
    assert.equal((await call("DELETE", "/api/desk-hours/poddebice/exceptions/2030-12-02", "recepcja")).status, 200);
    assert.equal(await deskState(db, "poddebice", at("2030-12-02T07:30:00Z")), "present");

    const listed = (await call("GET", "/api/desk-hours", "lekarz")).body.sites.find((s: { id: string }) => s.id === "poddebice");
    assert.deepEqual(listed.week[2], { weekday: 3, opens: "13:00", closes: "20:30" });
    // Opening hours stay apart.
    const opening = (await call("GET", "/api/opening-hours", "lekarz")).body.sites.find((s: { id: string }) => s.id === "poddebice");
    assert.notDeepEqual(opening.week, listed.week);

    const ask = (site: string, key = BOT_KEY) => app.inject({ method: "GET", url: `/api/bot/desk?site=${site}`, headers: { "x-bot-key": key } });
    assert.equal((await ask("poddebice", "wrong")).statusCode, 401);
    assert.equal((await ask("nigdzie")).statusCode, 404);
    assert.deepEqual((await ask("turek")).json(), { state: "unset" });
    assert.match((await ask("poddebice")).json().state, /^(present|absent)$/);
  });

  test("schedule: pattern saved, generated into working hours, holidays skipped, absences kept", async () => {
    const id = (await call("POST", "/api/staff", "admin", { name: "Piotr Grafik", sites: ["turek", "poddebice"] })).body.id;
    assert.equal(
      (
        await call("PUT", `/api/staff/${id}/pattern`, "admin", {
          days: [
            { weekday: 1, siteId: "turek", starts: "08:00", ends: "12:00" },
            { weekday: 1, siteId: "poddebice", starts: "11:00", ends: "15:00" },
          ],
        })
      ).status,
      400,
    );
    // Turek in the morning and Poddębice in the afternoon of one day: refused, one clinic a day.
    const split = await call("PUT", `/api/staff/${id}/pattern`, "admin", {
      days: [
        { weekday: 1, siteId: "turek", starts: "08:00", ends: "12:00" },
        { weekday: 1, siteId: "poddebice", starts: "13:00", ends: "18:00" },
      ],
    });
    assert.equal(split.status, 400);
    assert.match(split.body.error, /jednej klinice/);
    const days = [
      { weekday: 1, siteId: "turek", starts: "08:00", ends: "12:00" },
      { weekday: 2, siteId: "turek", starts: "09:00", ends: "17:00" },
      { weekday: 3, siteId: "poddebice", starts: "13:00", ends: "18:00" },
    ];
    // Only an admin changes the schedule: doctors and reception read it.
    assert.equal((await call("PUT", `/api/staff/${id}/pattern`, "lekarz", { days })).status, 403);
    assert.equal((await call("PUT", `/api/staff/${id}/pattern`, "recepcja", { days })).status, 403);
    assert.equal((await call("PUT", `/api/staff/${id}/pattern`, "admin", { days })).status, 200);
    assert.equal((await call("POST", `/api/staff/${id}/schedule/generate`, "recepcja", { from: "2030-12-16", to: "2030-12-29" })).status, 403);
    assert.equal(
      (await call("POST", "/api/schedules", "recepcja", { staffId: id, siteId: "turek", startsAt: "2030-12-20T07:00:00.000Z", endsAt: "2030-12-20T15:00:00.000Z" })).status,
      403,
    );
    assert.deepEqual(
      (await call("GET", `/api/staff/${id}/pattern`, "lekarz")).body,
      days.map((d) => ({ ...d, everyWeeks: 1, validFrom: null })),
    );

    // Absence on Monday 2030-12-16 must survive regenerating.
    const absence = await call("POST", "/api/schedules", "admin", {
      staffId: id,
      siteId: "turek",
      startsAt: "2030-12-15T23:00:00.000Z",
      endsAt: "2030-12-16T23:00:00.000Z",
      kind: "absence",
    });
    assert.equal(absence.status, 201);

    // Two weeks: Mon 16 Dec .. Sun 29 Dec 2030. Tuesday 24th is closed in Turek (previous test).
    const first = await call("POST", `/api/staff/${id}/schedule/generate`, "admin", { from: "2030-12-16", to: "2030-12-29" });
    assert.equal(first.status, 200);
    assert.deepEqual(first.body, { created: 5, removed: 0, skippedClosed: 1 });
    const again = await call("POST", `/api/staff/${id}/schedule/generate`, "admin", { from: "2030-12-16", to: "2030-12-29" });
    assert.deepEqual(again.body, { created: 5, removed: 5, skippedClosed: 1 });

    const blocks = (await call("GET", `/api/staff/${id}/schedules?from=2030-12-16&to=2030-12-17`, "lekarz")).body;
    assert.deepEqual(
      blocks.map((b: { kind: string; siteId: string; startsAt: string }) => [b.kind, b.siteId, b.startsAt]),
      [
        ["absence", "turek", "2030-12-15T23:00:00.000Z"],
        ["work", "turek", "2030-12-16T07:00:00.000Z"],
        ["work", "turek", "2030-12-17T08:00:00.000Z"],
      ],
    );

    // Extra hours added by hand at the other clinic on a day already worked in Turek: refused.
    const clash = await call("POST", "/api/schedules", "admin", {
      staffId: id,
      siteId: "poddebice",
      startsAt: "2030-12-16T13:00:00.000Z",
      endsAt: "2030-12-16T16:00:00.000Z",
    });
    assert.equal(clash.status, 409);
    assert.match(clash.body.error, /Turek/);
    const sameSite = await call("POST", "/api/schedules", "admin", {
      staffId: id,
      siteId: "turek",
      startsAt: "2030-12-16T13:00:00.000Z",
      endsAt: "2030-12-16T16:00:00.000Z",
    });
    assert.equal(sameSite.status, 201);

    assert.equal(
      (await call("POST", `/api/staff/${id}/schedule/generate`, "admin", { from: "2030-12-16", to: "2030-12-01" })).status,
      400,
    );
  });

  test("Higieny: every-other-week hours, both clinics on a Friday, visits in both at once", async () => {
    const chair = (await call("POST", "/api/staff", "admin", { name: "Higieny", kind: "calendar", sites: ["turek", "poddebice"] })).body.id;
    const days = [
      { weekday: 1, siteId: "turek", starts: "14:00", ends: "20:00", everyWeeks: 1, validFrom: null },
      { weekday: 2, siteId: "turek", starts: "08:00", ends: "14:00", everyWeeks: 2, validFrom: "2026-12-22" },
      { weekday: 5, siteId: "turek", starts: "14:00", ends: "20:00", everyWeeks: 2, validFrom: "2026-12-18" },
      { weekday: 5, siteId: "poddebice", starts: "09:00", ends: "18:00", everyWeeks: 1, validFrom: null },
    ];
    // Every other week needs the day it counts from.
    const noStart = await call("PUT", `/api/staff/${chair}/pattern`, "admin", { days: [{ ...days[1], validFrom: null }] });
    assert.equal(noStart.status, 400);
    assert.match(noStart.body.error, /od którego dnia/);
    assert.equal((await call("PUT", `/api/staff/${chair}/pattern`, "admin", { days })).status, 200);
    const saved = (await call("GET", `/api/staff/${chair}/pattern`, "recepcja")).body;
    assert.deepEqual(saved.map((d: { weekday: number; siteId: string }) => [d.weekday, d.siteId]), [[1, "turek"], [2, "turek"], [5, "poddebice"], [5, "turek"]]);
    assert.equal(saved.find((d: { weekday: number }) => d.weekday === 2).validFrom, "2026-12-22");

    // Thu 17.12.2026 .. Sun 10.01.2027.
    const gen = await call("POST", `/api/staff/${chair}/schedule/generate`, "admin", { from: "2026-12-17", to: "2027-01-10" });
    assert.equal(gen.status, 200);
    const blocks = (await call("GET", `/api/staff/${chair}/schedules?from=2026-12-17&to=2027-01-10`, "recepcja")).body;
    const local = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw", dateStyle: "short", timeStyle: "short" });
    assert.deepEqual(
      blocks.filter((b: { kind: string }) => b.kind === "work").map((b: { siteId: string; startsAt: string }) => `${local.format(new Date(b.startsAt))} ${b.siteId}`),
      [
        "2026-12-18 09:00 poddebice", // Friday of this week: Turek too
        "2026-12-18 14:00 turek",
        "2026-12-21 14:00 turek", // Monday
        "2026-12-22 08:00 turek", // Tuesday from 22.12
        "2026-12-25 09:00 poddebice", // Friday: no Turek this week
        "2026-12-28 14:00 turek",
        "2027-01-01 09:00 poddebice", // Friday: Turek week again
        "2027-01-01 14:00 turek",
        "2027-01-04 14:00 turek",
        "2027-01-05 08:00 turek",
        "2027-01-08 09:00 poddebice",
      ],
    );

    // Friday 18.12 at 15:00: a hygiene visit in each clinic at the same time; a second one in Turek clashes.
    const visit = (siteId: string) =>
      call("POST", "/api/appointments", "recepcja", { siteId, staffId: chair, startsAt: "2026-12-18T14:00:00.000Z", endsAt: "2026-12-18T15:00:00.000Z" });
    const turek = await visit("turek");
    assert.equal(turek.status, 201);
    assert.deepEqual(turek.body.warnings, []);
    assert.equal((await visit("poddebice")).status, 201);
    const again = await visit("turek");
    assert.equal(again.status, 409);
    assert.equal(again.body.code, "overlap");
    // Moving the Poddębice one without naming a clinic keeps it there: at 15:30 the schedule names both.
    const pod = (await call("GET", "/api/appointments?site=poddebice&from=2026-12-18T00:00:00.000Z&to=2026-12-19T00:00:00.000Z", "recepcja")).body[0];
    assert.equal((await call("PATCH", `/api/appointments/${pod.id}`, "recepcja", { startsAt: "2026-12-18T14:30:00.000Z" })).status, 200);
    const moved = (await call("GET", "/api/appointments?site=all&from=2026-12-18T00:00:00.000Z&to=2026-12-19T00:00:00.000Z", "recepcja")).body;
    assert.equal(moved.find((a: { id: number }) => a.id === pod.id).siteId, "poddebice");

    // A person is still one person: the same hour in the other clinic is refused.
    const person = (await call("POST", "/api/staff", "admin", { name: "Ewa Lis", sites: ["turek", "poddebice"] })).body.id;
    const book = (siteId: string) =>
      call("POST", "/api/appointments", "recepcja", { siteId, staffId: person, startsAt: "2026-12-18T14:00:00.000Z", endsAt: "2026-12-18T15:00:00.000Z" });
    assert.equal((await book("turek")).status, 201);
    assert.equal((await book("poddebice")).status, 409);
  });
});
