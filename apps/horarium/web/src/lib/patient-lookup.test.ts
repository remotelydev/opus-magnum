import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { PatientLookup } from "./api.ts";
import { LOOKUP_PAUSE_MS, lookupAfterPause, type LookupAnswer } from "./patient-lookup.ts";

const patient = (lastName: string) => ({ id: 1, lastName }) as PatientLookup;
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** A search field: every new text drops the one before it, as the hook's effect does. The test sends the answers. */
function field() {
  const asked = new Map<string, { answer: (rows: PatientLookup[]) => void; fail: (e: Error) => void }>();
  const shown: LookupAnswer[] = [];
  let drop = () => {};
  const type = (text: string) => {
    drop();
    drop = lookupAfterPause(
      text,
      (t) => new Promise((answer, fail) => asked.set(t, { answer, fail })),
      (a) => shown.push(a),
    );
  };
  return { asked, shown, type, drop: () => drop() };
}

test("patient search: a late answer to an older text never replaces the newer one", async (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const f = field();
  f.type("nowak");
  mock.timers.tick(LOOKUP_PAUSE_MS);
  f.type("bąk");
  mock.timers.tick(LOOKUP_PAUSE_MS);
  f.asked.get("bąk")!.answer([patient("Bąk")]);
  await settled();
  f.asked.get("nowak")!.answer([patient("Nowak")]);
  await settled();
  assert.deepEqual(f.shown, [{ text: "bąk", rows: [patient("Bąk")], error: null }]);
});

test("patient search: a late failure of an older text is dropped, a failure of the current one is told", async (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const f = field();
  f.type("nowak");
  mock.timers.tick(LOOKUP_PAUSE_MS);
  f.type("bąk");
  mock.timers.tick(LOOKUP_PAUSE_MS);
  f.asked.get("nowak")!.fail(new Error("old"));
  await settled();
  assert.deepEqual(f.shown, []);
  f.asked.get("bąk")!.fail(new Error("offline"));
  await settled();
  assert.deepEqual(f.shown, [{ text: "bąk", rows: [], error: "offline" }]);
});

test("patient search: letters typed faster than the pause send one request, a cleared field none", (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const f = field();
  for (const text of ["ko", "kow", "kowa", "kowal"]) {
    f.type(text);
    mock.timers.tick(LOOKUP_PAUSE_MS - 1);
  }
  assert.deepEqual([...f.asked.keys()], []);
  mock.timers.tick(1);
  assert.deepEqual([...f.asked.keys()], ["kowal"]);
  f.type("kowals");
  f.drop();
  mock.timers.tick(LOOKUP_PAUSE_MS * 2);
  assert.deepEqual([...f.asked.keys()], ["kowal"]);
});
