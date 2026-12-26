import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { HIDDEN_MS, poll } from "./poll.ts";

const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
const show = (visibilityState: "visible" | "hidden") => {
  page.visibilityState = visibilityState;
  page.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  mock.timers.enable({ apis: ["setInterval"] });
  page.visibilityState = "visible";
  Object.assign(globalThis, { document: page });
});
afterEach(() => {
  mock.timers.reset();
  delete (globalThis as { document?: unknown }).document;
});

test("every interval while visible, every 5 minutes while hidden, at once on coming back", () => {
  let loads = 0;
  const stop = poll(() => loads++, 20_000);
  mock.timers.tick(60_000);
  assert.equal(loads, 3);
  show("hidden");
  mock.timers.tick(HIDDEN_MS - 1);
  assert.equal(loads, 3);
  mock.timers.tick(1);
  assert.equal(loads, 4, "a hidden tab still asks, to learn that the session ended");
  mock.timers.tick(HIDDEN_MS);
  assert.equal(loads, 5);
  show("visible");
  assert.equal(loads, 6);
  mock.timers.tick(20_000);
  assert.equal(loads, 7);
  stop();
  show("visible");
  mock.timers.tick(HIDDEN_MS);
  assert.equal(loads, 7);
});

test("a tab opened in the background starts slow", () => {
  page.visibilityState = "hidden";
  let loads = 0;
  const stop = poll(() => loads++, 30_000);
  mock.timers.tick(HIDDEN_MS - 1);
  assert.equal(loads, 0);
  mock.timers.tick(1);
  assert.equal(loads, 1);
  stop();
});
