import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { keptData, signalUp, startKeeping } from "./kept-days.ts";
import { onVisitsChanged, requestsChanged, SPREAD_MS, visitsChanged } from "./visit-changes.ts";

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

const settle = () => new Promise((r) => setImmediate(r));

test("changes during a slow reload lead to one more after it, never two at a time", async () => {
  const answers: (() => void)[] = [];
  const stop = onVisitsChanged(() => new Promise<void>((ok) => answers.push(ok)));
  visitsChanged();
  visitsChanged();
  mock.timers.tick(SPREAD_MS);
  assert.equal(answers.length, 1);
  for (let i = 0; i < 5; i++) {
    visitsChanged();
    mock.timers.tick(1000);
  }
  assert.equal(answers.length, 1, "the first is still on its way");
  answers[0]();
  await settle();
  mock.timers.tick(SPREAD_MS);
  assert.equal(answers.length, 2);
  answers[1]();
  await settle();
  mock.timers.tick(60_000);
  assert.equal(answers.length, 2);
  stop();
});

test("a failed reload does not stop the next one; nothing after stop", async () => {
  let n = 0;
  const stop = onVisitsChanged(async () => {
    n++;
    throw new Error("offline");
  });
  visitsChanged();
  mock.timers.tick(SPREAD_MS);
  await settle();
  visitsChanged();
  mock.timers.tick(SPREAD_MS);
  await settle();
  assert.equal(n, 2);
  visitsChanged();
  stop();
  visitsChanged();
  mock.timers.tick(SPREAD_MS);
  assert.equal(n, 2);
});

test("a change drops the kept days at once, before the calendar loads again", () => {
  signalUp(true);
  startKeeping("day")({ appointments: [], schedules: [] });
  const late = startKeeping("late");
  assert.ok(keptData("day"));
  visitsChanged();
  assert.equal(keptData("day"), null);
  late({ appointments: [], schedules: [] });
  assert.equal(keptData("late"), null, "an answer from before the change");
  signalUp(false);
});

test("a request reloads no calendar", () => {
  let n = 0;
  const stop = onVisitsChanged(() => n++);
  requestsChanged();
  mock.timers.tick(SPREAD_MS);
  assert.equal(n, 0);
  stop();
});
