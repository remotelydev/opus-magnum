// "Kto dzwoni": when a tab holds the calls' stream open.
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { FORGET_MS, watchCalls } from "./CallerCorner.tsx";

class FakeSource {
  static CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = 1;
  onmessage?: (e: { data: string }) => void;
  onerror?: () => void;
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

test("a short look at another tab keeps the calls on screen, a long one forgets them", () => {
  start();
  FakeSource.all[0].onmessage?.({ data: JSON.stringify({ calls: [{}], demo: false }) });
  show("hidden");
  mock.timers.tick(FORGET_MS - 1);
  show("visible");
  mock.timers.tick(FORGET_MS);
  assert.deepEqual(seen, [1]);
  show("hidden");
  mock.timers.tick(FORGET_MS);
  assert.deepEqual(seen, [1, 0]);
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
