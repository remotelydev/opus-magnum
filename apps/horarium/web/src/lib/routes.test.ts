import assert from "node:assert/strict";
import { test } from "node:test";
import {
  calendarHref,
  canOpen,
  loginHref,
  parseCalendarSearch,
  parsePatientPath,
  parseSchedulePath,
  parseStatsPath,
  patientPath,
  safeReturn,
  statsPath,
  STATS_SLUG,
  validDate,
  VIEW_PATH,
  viewOf,
} from "./routes.ts";

test("every section has its own address, and the address names the section back", () => {
  for (const [view, path] of Object.entries(VIEW_PATH)) {
    assert.equal(viewOf(path), view);
    assert.equal(viewOf(`${path}/`), view);
  }
  assert.equal(viewOf("/pacjenci/123/plan"), "patients");
  assert.equal(viewOf("/statystyki/kasa"), "stats");
  assert.equal(viewOf("/ustawienia/grafik/12"), "schedule");
  assert.equal(viewOf("/ustawienia"), null);
  assert.equal(viewOf("/pacjenciX"), null);
  assert.equal(viewOf("/cokolwiek"), null);
});

test("sections follow the menu's rules: no reports for reception, no desk work for doctors, settings for admins", () => {
  const reception = { role: "reception" } as const;
  const doctor = { role: "doctor" } as const;
  const hygienist = { role: "hygienist" } as const;
  const admin = { role: "admin" } as const;
  assert.equal(canOpen("calendar", hygienist), true);
  assert.equal(canOpen("stats", reception), false);
  assert.equal(canOpen("stats", doctor), true);
  assert.equal(canOpen("sms", reception), true);
  assert.equal(canOpen("sms", hygienist), true);
  assert.equal(canOpen("sms", doctor), false);
  assert.equal(canOpen("accounts", doctor), false);
  assert.equal(canOpen("accounts", admin), true);
});

test("the calendar's address: a mistyped part is dropped, the rest kept", () => {
  assert.deepEqual(parseCalendarSearch({ data: "2026-12-09", placowka: "turek", widok: "tydzien", osoba: 12, wizyta: "345" }), {
    data: "2026-12-09",
    placowka: "turek",
    widok: "tydzien",
    osoba: 12,
    wizyta: 345,
  });
  assert.deepEqual(parseCalendarSearch({ data: "2026-02-30", placowka: "<x>", widok: "miesiac", osoba: -1, wizyta: "1.5" }), {});
  assert.deepEqual(parseCalendarSearch({}), {});
});

test("calendar links write their parts in one order and leave out what is not set", () => {
  assert.equal(calendarHref({}), "/terminarz");
  assert.equal(
    calendarHref({ wizyta: 345, widok: "dzien", placowka: "turek", data: "2026-12-09" }),
    "/terminarz?data=2026-12-09&placowka=turek&widok=dzien&wizyta=345",
  );
  assert.deepEqual(parseCalendarSearch(Object.fromEntries(new URLSearchParams("data=2026-12-09&osoba=7"))), { data: "2026-12-09", osoba: 7 });
});

test("only real days pass as dates", () => {
  assert.equal(validDate("2028-02-29"), "2028-02-29");
  assert.equal(validDate("2026-02-29"), undefined);
  assert.equal(validDate("2026-13-01"), undefined);
  assert.equal(validDate("9.12.2026"), undefined);
  assert.equal(validDate(20261209), undefined);
});

test("patient addresses: the list, a new patient, a card and its plan tab", () => {
  assert.deepEqual(parsePatientPath(undefined), { kind: "list" });
  assert.deepEqual(parsePatientPath(""), { kind: "list" });
  assert.deepEqual(parsePatientPath("nowy"), { kind: "new" });
  assert.deepEqual(parsePatientPath("123"), { kind: "card", id: 123, tab: "card" });
  assert.deepEqual(parsePatientPath("123/plan"), { kind: "card", id: 123, tab: "plan" });
  assert.equal(parsePatientPath("abc"), null);
  assert.equal(parsePatientPath("0"), null);
  assert.equal(parsePatientPath("123/zeby"), null);
  assert.equal(patientPath(123), "/pacjenci/123");
  assert.equal(patientPath(123, "plan"), "/pacjenci/123/plan");
  assert.equal(patientPath("new"), "/pacjenci/nowy");
});

test("each report has a Polish address that reads back as the same report", () => {
  assert.equal(parseStatsPath(""), "financial");
  assert.equal(statsPath("financial"), "/statystyki");
  for (const tab of Object.keys(STATS_SLUG) as Array<keyof typeof STATS_SLUG>) {
    assert.equal(parseStatsPath(statsPath(tab).replace("/statystyki", "")), tab);
  }
  assert.equal(parseStatsPath("kasa"), "cash");
  assert.equal(parseStatsPath("nieznany"), null);
});

test("the work schedule's address names a person or nobody", () => {
  assert.equal(parseSchedulePath(undefined), undefined);
  assert.equal(parseSchedulePath("12"), 12);
  assert.equal(parseSchedulePath("ala"), null);
  assert.equal(parseSchedulePath("12/3"), null);
});

test("after logging in the app goes back only to its own pages", () => {
  assert.equal(safeReturn("/pacjenci/123"), "/pacjenci/123");
  assert.equal(safeReturn("/terminarz?data=2026-12-09&wizyta=4"), "/terminarz?data=2026-12-09&wizyta=4");
  assert.equal(safeReturn("https://example.com"), "/terminarz");
  assert.equal(safeReturn("//example.com/x"), "/terminarz");
  assert.equal(safeReturn("/\\example.com"), "/terminarz");
  assert.equal(safeReturn("/logowanie?powrot=/x"), "/terminarz");
  assert.equal(safeReturn("/wylogowano"), "/terminarz");
  assert.equal(safeReturn("/rejestracja"), "/terminarz");
  assert.equal(safeReturn(undefined), "/terminarz");
});

test("the login page remembers where the user was headed, unless it was just the calendar", () => {
  assert.equal(loginHref("/pacjenci/123"), "/logowanie?powrot=%2Fpacjenci%2F123");
  assert.equal(loginHref("/terminarz"), "/logowanie");
  assert.equal(loginHref("/"), "/logowanie");
  assert.equal(loginHref("https://example.com"), "/logowanie");
});
