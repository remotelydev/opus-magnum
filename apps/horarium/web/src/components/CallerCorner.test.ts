// "Kto dzwoni": when a tab holds the calls' stream open.
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { keptData, startKeeping } from "../lib/kept-days.ts";
import { onRequestsChanged, onVisitsChanged, SPREAD_MS } from "../lib/visit-changes.ts";
import { FORGET_MS, VISITS_URL, watchCalls } from "./CallerCorner.tsx";

class FakeSource {
  static CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = 1;
  onmessage?: (e: { data: string }) => void;
  onopen?: () => void;
  onerror?: () => void;
  visits?: () => void;
  requests?: () => void;
  addEventListener(name: "visits" | "requests", fn: () => void) {
    this[name] = fn;
  }
  constructor(readonly url: string) {
    FakeSource.all.push(this);
  }
  close() {
    this.readyState = 2;
  }
  fail(readyState: number) {
    this.readyState = readyState;
    this.onerror?.();
  }
}

const globals = globalThis as unknown as Record<string, unknown>;
const names = ["document", "window", "EventSource"];
let saved: unknown[];
let doc: EventTarget & { visibilityState: string };
let seen: number[];
let stop: () => void;
const openStreams = () => FakeSource.all.filter((s) => s.readyState !== 2).length;
const show = (visibilityState: "visible" | "hidden") => {
  doc.visibilityState = visibilityState;
  doc.dispatchEvent(new Event("visibilitychange"));
};
const send = (calls: object[]) => FakeSource.all.at(-1)?.onmessage?.({ data: JSON.stringify({ calls, demo: false }) });
const start = () => {
  stop = watchCalls((calls) => seen.push(calls.length));
};

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  saved = names.map((n) => globals[n]);
  FakeSource.all = [];
  seen = [];
  doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  Object.assign(globals, { document: doc, window: new EventTarget(), EventSource: FakeSource });
});

afterEach(() => {
  stop();
  names.forEach((n, i) => (globals[n] = saved[i]));
  mock.timers.reset();
});

test("only a visible tab holds a stream, and it opens at once when the tab is shown", () => {
  doc.visibilityState = "hidden";
  start();
  assert.equal(FakeSource.all.length, 0);
  show("visible");
  assert.equal(openStreams(), 1);
  show("hidden");
  assert.equal(openStreams(), 0);
  for (let i = 0; i < 20; i++) show(i % 2 ? "hidden" : "visible");
  assert.equal(openStreams(), 0);
  show("visible");
  assert.equal(openStreams(), 1);
});

test("a call stays on screen over a short look at another tab, and goes when the server does not confirm it", () => {
  start();
  send([{}]);
  show("hidden");
  mock.timers.tick(FORGET_MS - 1);
  assert.deepEqual(seen, [1]);
  show("visible");
  send([{}]);
  mock.timers.tick(FORGET_MS);
  assert.deepEqual(seen, [1, 1], "confirmed on return");
  show("hidden");
  mock.timers.tick(FORGET_MS);
  assert.deepEqual(seen, [1, 1, 0], "hidden for long");
  show("visible");
  send([{}]);
  show("hidden");
  show("visible");
  FakeSource.all.at(-1)?.fail(2);
  mock.timers.tick(FORGET_MS);
  assert.deepEqual(seen, [1, 1, 0, 1, 0], "back, but the server does not answer");
});

test("a refused stream is tried again after 2 to 5 s, a dropped one is left to the browser", () => {
  start();
  FakeSource.all[0].fail(0);
  mock.timers.tick(60_000);
  assert.equal(FakeSource.all.length, 1);
  FakeSource.all[0].fail(2);
  mock.timers.tick(1_999);
  assert.equal(FakeSource.all.length, 1);
  mock.timers.tick(3_001);
  assert.equal(FakeSource.all.length, 2);
  FakeSource.all[1].fail(2);
  show("hidden");
  mock.timers.tick(30_000);
  assert.equal(FakeSource.all.length, 2, "a hidden tab does not retry");
});

// Good test: failed in CI and the code was fixed (docs/test-audit.md).
test("a long refusal is asked about less and less, at most about every half minute", () => {
  start();
  let at = 0;
  const gaps: number[] = [];
  for (let ms = 0; ms < 3_600_000; ms += 1000) {
    const last = FakeSource.all.at(-1);
    if (last?.readyState !== 2) {
      gaps.push(ms - at);
      at = ms;
      last?.fail(2);
    }
    mock.timers.tick(1000);
  }
  assert.ok(gaps.slice(5).every((g) => g >= 12_000 && g <= 31_000), gaps.join());
  FakeSource.all.at(-1)?.fail(2);
  show("visible");
  const n = FakeSource.all.length;
  FakeSource.all.at(-1)?.onopen?.();
  FakeSource.all.at(-1)?.fail(2);
  mock.timers.tick(5_000);
  assert.equal(FakeSource.all.length, n + 1, "once it worked, the first wait is short again");
});

test("back online the stream opens anew, and nothing is left after the page lets go", () => {
  start();
  (globals.window as EventTarget).dispatchEvent(new Event("online"));
  assert.equal(FakeSource.all.length, 2);
  assert.equal(openStreams(), 1);
  stop();
  show("visible");
  (globals.window as EventTarget).dispatchEvent(new Event("online"));
  mock.timers.tick(60_000);
  assert.equal(FakeSource.all.length, 2);
  assert.equal(openStreams(), 0);
});

test("the calendars hear on the same stream that visits changed, reception's lists that requests did", () => {
  start();
  const loads = { visits: 0, requests: 0 };
  const off = [onVisitsChanged(async () => void loads.visits++), onRequestsChanged(async () => void loads.requests++)];
  FakeSource.all[0].visits?.();
  mock.timers.tick(SPREAD_MS);
  assert.deepEqual(loads, { visits: 1, requests: 0 });
  FakeSource.all[0].requests?.();
  mock.timers.tick(SPREAD_MS);
  assert.deepEqual(loads, { visits: 1, requests: 1 });
  assert.deepEqual(seen, [], "nothing about calls");
  for (const stop of off) stop();
});

test("a stream that was lost and is back makes the calendars and reception's lists load once; a first one does not", () => {
  start();
  const loads = { visits: 0, requests: 0 };
  const off = [onVisitsChanged(async () => void loads.visits++), onRequestsChanged(async () => void loads.requests++)];
  const stream = FakeSource.all[0];
  stream.onopen?.();
  mock.timers.tick(SPREAD_MS);
  assert.deepEqual(loads, { visits: 0, requests: 0 });
  stream.fail(0);
  stream.fail(0);
  stream.onopen?.();
  mock.timers.tick(SPREAD_MS);
  assert.deepEqual(loads, { visits: 1, requests: 1 });
  for (const stop of off) stop();
});

test("days are kept only while the stream is up, and not over a time it was down", () => {
  const day = { appointments: [], schedules: [] };
  const keeps = () => {
    startKeeping("day")(day);
    return keptData("day") !== null;
  };
  start();
  assert.equal(keeps(), false, "not open yet");
  FakeSource.all[0].onopen?.();
  assert.equal(keeps(), true);
  const early = startKeeping("early");
  FakeSource.all[0].fail(0);
  assert.equal(keptData("day"), null, "lost");
  assert.equal(keeps(), false, "still down");
  const late = startKeeping("late");
  FakeSource.all[0].onopen?.();
  early(day);
  late(day);
  assert.deepEqual([keptData("early"), keptData("late")], [null, null], "asked before the stream was back");
  assert.equal(keeps(), true, "back");
  show("hidden");
  show("visible");
  assert.equal(keptData("day"), null, "a hidden tab hears nothing");
  FakeSource.all.at(-1)?.onopen?.();
  assert.equal(keptData("day"), null);
  assert.equal(keeps(), true);
});

test("the other roles hold the visits' stream, never the calls'", () => {
  stop = watchCalls(() => {}, VISITS_URL);
  show("hidden");
  show("visible");
  assert.deepEqual([...new Set(FakeSource.all.map((s) => s.url))], ["/api/visits/stream"]);
});
