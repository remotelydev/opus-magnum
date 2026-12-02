import assert from "node:assert/strict";
import { test } from "node:test";
import { daysBetween, parseTeeth, percent, stateLine } from "./treatment-plans.ts";

test("teeth typed as FDI numbers", () => {
  assert.deepEqual(parseTeeth("37, 36 36;46"), { teeth: ["36", "37", "46"], invalid: [] });
  assert.deepEqual(parseTeeth("19 x 55"), { teeth: ["55"], invalid: ["19", "x"] });
  assert.deepEqual(parseTeeth("  "), { teeth: [], invalid: [] });
});

test("progress and the line under the badge", () => {
  assert.equal(percent(1, 3), 33);
  assert.equal(percent(0, 0), 0);
  assert.equal(daysBetween("2026-01-01", "2026-03-02"), 60);
  assert.match(stateLine({ state: "stalled", dueOn: "2026-03-02", lastActivityOn: "2026-01-01" }, "2026-03-10"), /\(68 dni\)$/);
  assert.match(stateLine({ state: "on_break", dueOn: "2026-05-04", lastActivityOn: "2026-02-03" }, "2026-03-10"), /^Przerwa do 4 maj 2026/);
});
