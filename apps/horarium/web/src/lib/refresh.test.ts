import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { ApiError } from "./api.ts";
import { HIDDEN_MS } from "./poll.ts";
import { createRefresher, FRESH_MS, REFRESH_MS, retryDelay, STUCK_MS, UNCONFIRMED, UNCONFIRMED_MS } from "./refresh.ts";

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 }));
afterEach(() => mock.timers.reset());

const settle = () => new Promise((r) => setImmediate(r));
const tick = async (ms: number) => {
  mock.timers.tick(ms);
  await settle();
};

/** A refresher whose loads are answered by hand: `calls[n].ok()` or `calls[n].fail(e)`. */
function setup() {
  const calls: { signal: AbortSignal; ok: () => void; fail: (e?: Error) => void }[] = [];
  const shown: number[] = [];
  const errors: string[] = [];
  const refresher = createRefresher(
    async (signal) => {
      const n = calls.length;
      await new Promise<void>((ok, fail) => calls.push({ signal, ok, fail: (e = new TypeError("Failed to fetch")) => fail(e) }));
      if (!signal.aborted) shown.push(n);
    },
    (e) => errors.push(e.message),
  );
  return { calls, shown, errors, refresher, live: () => calls.filter((c) => !c.signal.aborted).length };
}

test("loads at once, then every 30 s", async () => {
  const { calls, refresher } = setup();
  void refresher.run();
  calls[0].ok();
  await settle();
  await tick(REFRESH_MS - 1);
  assert.equal(calls.length, 1);
  await tick(1);
  assert.equal(calls.length, 2);
});

test("coming back loads old data now, fresh data once it is 3 s old", async () => {
  const { calls, refresher } = setup();
  void refresher.run();
  refresher.wake();
  assert.equal(calls.length, 1, "a load on its way is enough");
  calls[0].ok();
  await settle();
  await tick(FRESH_MS - 1);
  refresher.wake();
  refresher.wake();
  assert.equal(calls.length, 1);
  await tick(1);
  assert.equal(calls.length, 2);
  calls[1].ok();
  await settle();
  await tick(FRESH_MS);
  refresher.wake();
  assert.equal(calls.length, 3);
  await tick(STUCK_MS);
  refresher.wake();
  assert.equal(calls.length, 4, "a load that hangs is started again");
  assert.ok(calls[2].signal.aborted);
});

test("a failed load is tried again within seconds, and every 30 s once it works", async () => {
  const { calls, errors, refresher } = setup();
  void refresher.run();
  calls[0].fail();
  await settle();
  assert.deepEqual(errors, ["Failed to fetch"]);
  await tick(1_250);
  assert.equal(calls.length, 2);
  calls[1].fail(new ApiError(502, "Błąd 502"));
  await settle();
  await tick(1_625);
  assert.equal(calls.length, 3);
  calls[2].ok();
  await settle();
  await tick(REFRESH_MS - 1);
  assert.equal(calls.length, 3);
});

test("back after a long outage the retry is quick again", async () => {
  const { calls, refresher } = setup();
  void refresher.run();
  for (let i = 0; i < 12; i++) {
    calls[i].fail();
    await settle();
    await tick(6_250);
  }
  assert.equal(calls.length, 13);
  refresher.wake();
  calls[12].fail();
  await settle();
  await tick(1_250);
  assert.equal(calls.length, 14);
});

test("a load without an answer is started again, each time with more patience", async () => {
  const { calls, shown, refresher, live } = setup();
  void refresher.run();
  await tick(REFRESH_MS);
  assert.equal(calls.length, 2);
  assert.equal(live(), 1);
  await tick(REFRESH_MS * 2 - 1);
  assert.equal(calls.length, 2);
  calls[1].ok();
  await settle();
  assert.deepEqual(shown, [1]);
});

test("a refusal is not repeated sooner", async () => {
  const { calls, refresher } = setup();
  void refresher.run();
  calls[0].fail(new ApiError(403, "Brak dostępu"));
  await settle();
  await tick(REFRESH_MS - 1);
  assert.equal(calls.length, 1);
});

test("a reload after a change replaces the running load, whose answer is dropped", async () => {
  const { calls, shown, errors, refresher, live } = setup();
  void refresher.run();
  void refresher.run();
  assert.equal(live(), 1);
  calls[1].ok();
  await settle();
  calls[0].ok();
  await settle();
  assert.deepEqual(shown, [1]);
  void refresher.run();
  void refresher.run();
  calls[2].fail();
  await settle();
  assert.deepEqual(errors, []);
});

test("a burst of changes that waits for each reload gets its answers, however slow they are", async () => {
  const { calls, shown, refresher } = setup();
  // A change every second, each load answered after 4 s; the listener waits for one reload before the next.
  let loading = false;
  let dirty = false;
  const changed = async () => {
    dirty = true;
    if (loading) return;
    loading = true;
    while (dirty) {
      dirty = false;
      await refresher.run();
    }
    loading = false;
  };
  for (let s = 1; s <= 20; s++) {
    void changed();
    await tick(1_000);
    if (s % 4 === 0) {
      calls.at(-1)!.ok();
      await settle();
    }
  }
  assert.deepEqual(shown, [0, 1, 2, 3, 4]);
  assert.ok(calls.every((c) => !c.signal.aborted));
});

test("a reload that is replaced or stopped still ends for whoever waits for it", async () => {
  const refresher = createRefresher(
    (signal) => new Promise((_, fail) => signal.addEventListener("abort", () => fail(new Error("aborted")))),
    () => assert.fail("a cancelled load is not an error"),
  );
  const first = refresher.run();
  const second = refresher.run();
  await first;
  refresher.stop();
  await second;
});

test("switching tabs all the time does not keep a slow load from finishing", async () => {
  const { calls, shown, refresher } = setup();
  void refresher.run();
  // Every load needs 12 s; the tab is looked at again every 2 s.
  const started = [0];
  for (let s = 2; s <= 40; s += 2) {
    await tick(2_000);
    calls.forEach((c, i) => {
      if (!c.signal.aborted && s - started[i] >= 12) c.ok();
    });
    await settle();
    if (shown.length) break;
    refresher.wake();
    while (started.length < calls.length) started.push(s);
  }
  assert.equal(shown.length, 1);
  assert.equal(calls.length, 3, "restarted after about 5 and 10 s, then left alone");
});

test("nothing after stop", async () => {
  const { calls, shown, refresher } = setup();
  void refresher.run();
  refresher.stop();
  calls[0].ok();
  await settle();
  await tick(REFRESH_MS * 3);
  assert.equal(calls.length, 1);
  assert.deepEqual(shown, []);
});

/** Runs `body` with a page that says it is hidden until `shown()`. */
async function hidden(body: (shown: () => void) => Promise<void>) {
  const page = { visibilityState: "hidden" };
  Object.assign(globalThis, { document: page });
  try {
    await body(() => (page.visibilityState = "visible"));
  } finally {
    delete (globalThis as { document?: unknown }).document;
  }
}

test("a hidden tab loads every 5 minutes, and at once when looked at again", () =>
  hidden(async (shown) => {
    const { calls, errors, refresher } = setup();
    void refresher.run();
    calls[0].ok();
    await settle();
    await tick(HIDDEN_MS - 1);
    assert.equal(calls.length, 1);
    await tick(1);
    assert.equal(calls.length, 2);
    calls[1].ok();
    await settle();
    await tick(60_000);
    shown();
    refresher.wake();
    assert.equal(calls.length, 3);
    calls[2].ok();
    await settle();
    await tick(UNCONFIRMED_MS);
    assert.deepEqual(errors, [], "an answer in time: nothing to warn about");
    await tick(REFRESH_MS - UNCONFIRMED_MS);
    assert.equal(calls.length, 4, "every 30 s again");
  }));

test("old data says so when the reload after coming back hangs", () =>
  hidden(async (shown) => {
    const { calls, errors, refresher } = setup();
    void refresher.run();
    calls[0].ok();
    await settle();
    await tick(120_000);
    shown();
    refresher.wake();
    await tick(UNCONFIRMED_MS - 1);
    assert.deepEqual(errors, []);
    await tick(1);
    assert.deepEqual(errors, [UNCONFIRMED]);
  }));

test("a refusal in a hidden tab (the session ended) is asked again in 5 minutes", () =>
  hidden(async () => {
    const { calls, refresher } = setup();
    void refresher.run();
    calls[0].fail(new ApiError(401, "Zaloguj się"));
    await settle();
    await tick(HIDDEN_MS - 1);
    assert.equal(calls.length, 1);
    await tick(1);
    assert.equal(calls.length, 2);
  }));

test("the waits grow from about 1 s to about 5 s", () => {
  assert.equal(retryDelay(1, 0.5), 1_000);
  assert.equal(retryDelay(50, 0), 3_750);
  assert.equal(retryDelay(50, 1), 6_250);
});
