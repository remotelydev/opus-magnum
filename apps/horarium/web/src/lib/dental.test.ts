import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChartMark } from "../../../src/dental-chart.ts";
import { fieldSurfaces, surfaceLabel, surfacesText, toothLook } from "./dental.ts";

test("names Versum's tooth surfaces", () => {
  assert.equal(surfaceLabel(16, "16kor"), "korona");
  assert.equal(surfaceLabel(26, "26P1"), "pow. 1");
  assert.equal(surfaceLabel(26, null), null);
});

test("draws the vestibular side outwards and the mesial side towards the midline", () => {
  assert.deepEqual(fieldSurfaces(16), { top: "B", bottom: "L", right: "M", left: "D", center: "O" });
  assert.deepEqual(fieldSurfaces(26), { top: "B", bottom: "L", right: "D", left: "M", center: "O" });
  assert.deepEqual(fieldSurfaces(36), { top: "L", bottom: "B", right: "D", left: "M", center: "O" });
  assert.deepEqual(fieldSurfaces(46), { top: "L", bottom: "B", right: "M", left: "D", center: "O" });
  assert.deepEqual(fieldSurfaces(55), fieldSurfaces(16));
});

let n = 0;
const mark = (over: Partial<ChartMark>): ChartMark => ({
  id: ++n, tooth: 16, kind: "pathology", code: "caries", surfaces: ["O"], color: null,
  recordedAt: `2026-01-${String(10 + n).padStart(2, "0")}T10:00:00Z`, doneAt: null, resolvedAt: null, ...over,
});

test("the latest mark on a surface wins; planned treatment is drawn apart", () => {
  const look = toothLook(
    [
      mark({ surfaces: ["O", "M"] }),
      mark({ kind: "existing", code: "filling", surfaces: ["O"] }),
      mark({ kind: "planned", code: "filling", surfaces: ["M"] }),
      mark({ kind: "existing", code: "endo", surfaces: [] }),
      mark({ tooth: 17, code: "caries", surfaces: ["D"] }),
    ],
    16,
  );
  assert.equal(look.fill.O, "#2563eb");
  assert.equal(look.fill.M, "#b45309");
  assert.equal(look.planned.M, "#2563eb");
  assert.deepEqual(look.overlays, [{ type: "root", color: "#7c3aed", planned: false }]);
  assert.equal(look.count, 4);
});

test("a missing tooth hides what was on it, an implant brings it back; resolved marks are not drawn", () => {
  const missing = toothLook([mark({ surfaces: ["O"] }), mark({ kind: "existing", code: "missing", surfaces: [] })], 16);
  assert.equal(missing.missing, true);
  assert.deepEqual(missing.fill, {});
  const implant = toothLook(
    [mark({ kind: "existing", code: "missing", surfaces: [] }), mark({ kind: "existing", code: "implant", surfaces: [] })],
    16,
  );
  assert.equal(implant.missing, false);
  assert.equal(toothLook([mark({ resolvedAt: "2026-03-01T10:00:00Z" })], 16).count, 0);
  // Done extraction leaves a missing tooth; Versum entries without a known surface are a dot.
  assert.equal(toothLook([mark({ kind: "planned", code: "extraction", surfaces: [], doneAt: "2026-03-01T10:00:00Z" })], 16).missing, true);
  assert.deepEqual(toothLook([mark({ surfaces: null })], 16).overlays.map((o) => o.type), ["dot"]);
});

test("says where a mark is", () => {
  assert.equal(surfacesText(["M", "O", "D"], null, 16), "MOD");
  assert.equal(surfacesText([], null, 16), "cały ząb");
  assert.equal(surfacesText(null, "26P5", 26), "pow. 5");
});
