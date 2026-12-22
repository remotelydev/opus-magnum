import assert from "node:assert/strict";
import { test } from "node:test";
import { ENDED_MS, formatCaller, formatDuration, lookupDigits, ringKey, shownCalls, UNANSWERED_MS, type LiveCall } from "./live-calls.ts";

const T = Date.parse("2026-12-22T10:00:00Z");
const iso = (ms: number) => new Date(T + ms).toISOString();
const call = (id: string, site: string, state: LiveCall["state"], ringAt = 0, endAt: number | null = null): LiveCall => ({
  id,
  site,
  caller: "+48600111222",
  state,
  ringingAt: iso(ringAt),
  answeredAt: null,
  endedAt: endAt === null ? null : iso(endAt),
});

test("only this clinic's calls, both on Wszystkie, newest first", () => {
  const calls = [call("a", "turek", "ringing", 0), call("b", "poddebice", "answered", 1000)];
  assert.deepEqual(shownCalls(calls, "poddebice", new Set(), T + 2000).map((c) => c.id), ["b"]);
  assert.deepEqual(shownCalls(calls, "all", new Set(), T + 2000).map((c) => c.id), ["b", "a"]);
});

test("a call nobody answered goes soon, a finished conversation stays a minute", () => {
  const calls = [call("a", "turek", "unanswered", 0, 5000), call("b", "turek", "ended", 0, 5000)];
  assert.deepEqual(shownCalls(calls, "turek", new Set(), T + 5000 + UNANSWERED_MS - 1).map((c) => c.id), ["a", "b"]);
  assert.deepEqual(shownCalls(calls, "turek", new Set(), T + 5000 + UNANSWERED_MS).map((c) => c.id), ["b"]);
  assert.deepEqual(shownCalls(calls, "turek", new Set(), T + 5000 + ENDED_MS), []);
});

test("closing hides that ring only: the bot passing the call on rings again", () => {
  const first = call("a", "turek", "unanswered", 0, 3000);
  const closed = new Set([ringKey(first)]);
  assert.deepEqual(shownCalls([first], "turek", closed, T + 4000), []);
  const again = call("a", "turek", "ringing", 60_000);
  assert.deepEqual(shownCalls([again], "turek", closed, T + 61_000).map((c) => c.id), ["a"]);
});

test("numbers", () => {
  assert.equal(formatCaller("+48690649589"), "690 649 589");
  assert.equal(formatCaller("690649589"), "690 649 589");
  assert.equal(formatCaller("+420123456789"), "+420123456789");
  assert.equal(lookupDigits("+48690649589"), "690649589");
  assert.equal(lookupDigits("+420123456789"), "420123456789");
  assert.equal(formatDuration(65_000), "1:05");
  assert.equal(formatDuration(3_723_000), "1:02:03");
});
