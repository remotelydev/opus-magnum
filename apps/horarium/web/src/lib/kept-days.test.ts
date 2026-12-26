import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { api, type Appointment } from "./api.ts";
import { AHEAD_GAP_MS, fetchAhead, forgetKept, KEEP_MAX, KEEP_MS, keptData, RENEW_MS, SETTLE_MS, signalUp, startKeeping, type CalendarData } from "./kept-days.ts";

const globals = ["document", "navigator", "requestIdleCallback", "fetch", "window"] as const;
const saved = new Map(globals.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
const set = (name: (typeof globals)[number], value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

const tab = { visibilityState: "visible" };
const browser: { onLine: boolean; connection?: { saveData?: boolean; effectiveType?: string } } = { onLine: true };

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  tab.visibilityState = "visible";
  browser.onLine = true;
  delete browser.connection;
  set("document", tab);
  set("navigator", browser);
  set("requestIdleCallback", (run: () => void) => void queueMicrotask(run));
  signalUp(true);
});
afterEach(() => {
  signalUp(false);
  mock.timers.tick(AHEAD_GAP_MS * 10);
  mock.timers.reset();
  for (const [name, was] of saved) {
    if (was) Object.defineProperty(globalThis, name, was);
    else delete (globalThis as Record<string, unknown>)[name];
  }
});

const settle = () => new Promise((r) => setImmediate(r));
const tick = async (ms: number) => {
  mock.timers.tick(ms);
  await settle();
};
const day = (id: number): CalendarData => ({ appointments: [{ id } as Appointment], schedules: [] });
let unique = 0;
/** Two neighbours nobody asked for before, answered by hand. */
function neighbours() {
  const calls: { key: string; signal: AbortSignal; ok: () => void; fail: () => void }[] = [];
  const make = (key: string) => ({
    key,
    load: (signal: AbortSignal) =>
      new Promise<CalendarData>((ok, fail) => {
        const id = calls.length;
        calls.push({ key, signal, ok: () => ok(day(id)), fail: () => fail(new TypeError("Failed to fetch")) });
      }),
  });
  unique++;
  return { calls, list: [make(`next ${unique}`), make(`previous ${unique}`)] };
}

test("a kept day is shown for two minutes from when it was asked for, under its own key only", async () => {
  const keep = startKeeping("turek|2026-12-28");
  await tick(5_000);
  keep(day(1));
  assert.deepEqual(keptData("turek|2026-12-28"), day(1));
  assert.equal(keptData("turek|2026-12-29"), null);
  assert.equal(keptData("poddebice|2026-12-28"), null);
  await tick(KEEP_MS - 5_000);
  assert.ok(keptData("turek|2026-12-28"));
  await tick(1);
  assert.equal(keptData("turek|2026-12-28"), null);
});

test("only the last few days are kept", () => {
  for (let i = 0; i < KEEP_MAX + 3; i++) startKeeping(`d${i}`)(day(i));
  assert.equal(keptData("d2"), null);
  assert.ok(keptData("d3"));
  startKeeping("d3")(day(3));
  startKeeping("new")(day(99));
  assert.ok(keptData("d3"), "a day seen again counts as recent");
  assert.equal(keptData("d4"), null);
});

test("saving anything, logging in or out and a session's end empty it, and answers on their way are not kept", async () => {
  set("window", new EventTarget());
  const answer = (status: number) => set("fetch", async () => new Response("{}", { status }));
  const empties = async (what: string, status: number, act: () => Promise<unknown>) => {
    startKeeping("before")(day(1));
    const late = startKeeping("late");
    answer(status);
    await act().catch(() => {});
    assert.equal(keptData("before"), null, what);
    late(day(2));
    assert.equal(keptData("late"), null, `${what}: an older answer`);
  };
  await empties("move or status", 200, () => api.updateAppointment(1, { status: "confirmed" }));
  await empties("a refused move", 409, () => api.updateAppointment(1, { staffId: 2 }));
  await empties("delete", 200, () => api.deleteAppointment(1));
  await empties("login", 200, () => api.login("a", "b"));
  await empties("logout", 200, () => api.logout());
  await empties("the session ended", 401, () => api.staff());
  set("fetch", async () => Promise.reject(new TypeError("Failed to fetch")));
  startKeeping("before")(day(1));
  await api.logout().catch(() => {});
  assert.equal(keptData("before"), null, "logout without a network");

  startKeeping("before")(day(1));
  answer(200);
  await api.staff();
  assert.ok(keptData("before"), "reading changes nothing");
});

test("the neighbours are fetched one after another, and again only once they are getting old", async () => {
  const { calls, list } = neighbours();
  void fetchAhead(list, new AbortController().signal);
  await tick(SETTLE_MS);
  assert.deepEqual(calls.map((c) => c.key), [list[0].key]);
  calls[0].ok();
  await settle();
  assert.equal(calls.length, 2);
  calls[1].ok();
  await settle();
  assert.deepEqual(keptData(list[0].key), day(0));
  assert.deepEqual(keptData(list[1].key), day(1));
  await tick(RENEW_MS - SETTLE_MS - 1);
  void fetchAhead(list, new AbortController().signal);
  await tick(SETTLE_MS);
  assert.equal(calls.length, 2);
  await tick(1);
  void fetchAhead(list, new AbortController().signal);
  await tick(SETTLE_MS);
  assert.equal(calls.length, 3);
});

test("moving on stops it: the request is cancelled, its answer dropped, no other one starts", async () => {
  const { calls, list } = neighbours();
  const moved = new AbortController();
  void fetchAhead(list, moved.signal);
  await tick(SETTLE_MS);
  moved.abort();
  assert.ok(calls[0].signal.aborted);
  calls[0].fail();
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(keptData(list[0].key), null);
});

test("a change every second asks for each neighbour at most every 10 s", async () => {
  const asked: string[] = [];
  unique++;
  const list = [`next ${unique}`, `previous ${unique}`].map((key) => ({
    key,
    load: async () => {
      asked.push(key);
      return day(1);
    },
  }));
  let moved = new AbortController();
  for (let s = 0; s < 60; s++) {
    forgetKept();
    moved.abort();
    moved = new AbortController();
    void fetchAhead(list, moved.signal);
    await tick(1_000);
  }
  moved.abort();
  for (const { key } of list) {
    const n = asked.filter((k) => k === key).length;
    assert.ok(n >= 5 && n <= 7, `${key}: ${n} in a minute`);
  }
});

test("clicking quickly through the days asks for nothing ahead", async () => {
  const { calls, list } = neighbours();
  for (let i = 0; i < 5; i++) {
    const moved = new AbortController();
    void fetchAhead(list, moved.signal);
    await tick(SETTLE_MS - 1);
    moved.abort();
  }
  await tick(SETTLE_MS);
  assert.equal(calls.length, 0);
});

test("the neighbours wait until the stream of changes is up", async () => {
  const { calls, list } = neighbours();
  signalUp(false);
  void fetchAhead(list, new AbortController().signal);
  await tick(SETTLE_MS);
  await tick(SETTLE_MS);
  assert.equal(calls.length, 0);
  signalUp(true);
  await tick(SETTLE_MS);
  assert.equal(calls.length, 1);
});

test("a failure ends it quietly", async () => {
  const { calls, list } = neighbours();
  const done = fetchAhead(list, new AbortController().signal);
  await tick(SETTLE_MS);
  calls[0].fail();
  await done;
  assert.equal(calls.length, 1);
});

test("nothing ahead in a hidden tab, offline, with the data saver or on 2G", async () => {
  const { calls, list } = neighbours();
  const none = async () => {
    const done = fetchAhead(list, new AbortController().signal);
    await tick(SETTLE_MS);
    await done;
    assert.equal(calls.length, 0);
  };
  tab.visibilityState = "hidden";
  await none();
  tab.visibilityState = "visible";
  browser.onLine = false;
  await none();
  browser.onLine = true;
  browser.connection = { saveData: true, effectiveType: "4g" };
  await none();
  browser.connection = { saveData: false, effectiveType: "slow-2g" };
  await none();
  browser.connection = { saveData: false, effectiveType: "3g" };
  void fetchAhead(list, new AbortController().signal);
  await tick(SETTLE_MS);
  assert.equal(calls.length, 1);
});
