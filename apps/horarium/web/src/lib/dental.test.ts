import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChartMark } from "../../../src/dental-chart.ts";
import { fieldSurfaces, marksToAdd, pickTooth, surfaceLabel, surfacesText, toggleSurfaceOnAll, toothLook, type ToothPick } from "./dental.ts";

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

test("Ctrl-clicking a surface on several teeth picks those surfaces, not the whole teeth", () => {
  let picks: ToothPick[] = pickTooth([], 36, "O", false);
  picks = pickTooth(picks, 37, "O", true);
  picks = pickTooth(picks, 38, "O", true);
  assert.deepEqual(picks, [
    { tooth: 36, surfaces: ["O"] },
    { tooth: 37, surfaces: ["O"] },
    { tooth: 38, surfaces: ["O"] },
  ]);
  // Another surface on a picked tooth is added to it; its last surface takes the tooth off.
  picks = pickTooth(picks, 37, "M", true);
  assert.deepEqual(picks[1], { tooth: 37, surfaces: ["O", "M"] });
  picks = pickTooth(picks, 38, "O", true);
  assert.deepEqual(picks.map((p) => p.tooth), [36, 37]);
  assert.deepEqual(marksToAdd(picks, true), [
    { teeth: [36], surfaces: ["O"] },
    { teeth: [37], surfaces: ["M", "O"] },
  ]);
});

test("Ctrl-clicking a tooth outside its crown picks the whole tooth, or takes it off", () => {
  let picks = pickTooth([], 14, null, false);
  picks = pickTooth(picks, 15, null, true);
  assert.deepEqual(picks, [
    { tooth: 14, surfaces: [] },
    { tooth: 15, surfaces: [] },
  ]);
  assert.deepEqual(marksToAdd(picks, true), [{ teeth: [14, 15], surfaces: [] }]);
  assert.deepEqual(pickTooth(picks, 15, null, true), [{ tooth: 14, surfaces: [] }]);
  // A plain click starts again with that tooth; a second click on its surface toggles it.
  const one = pickTooth(picks, 16, "D", false);
  assert.deepEqual(one, [{ tooth: 16, surfaces: ["D"] }]);
  assert.deepEqual(pickTooth(one, 16, "O", false), [{ tooth: 16, surfaces: ["D", "O"] }]);
  assert.deepEqual(pickTooth(one, 16, "D", false), [{ tooth: 16, surfaces: [] }]);
});

test("the surface buttons set a surface on every picked tooth", () => {
  const picks: ToothPick[] = [
    { tooth: 36, surfaces: ["O"] },
    { tooth: 37, surfaces: [] },
  ];
  const on = toggleSurfaceOnAll(picks, "O");
  assert.deepEqual(on, [
    { tooth: 36, surfaces: ["O"] },
    { tooth: 37, surfaces: ["O"] },
  ]);
  assert.deepEqual(toggleSurfaceOnAll(on, "O"), [
    { tooth: 36, surfaces: [] },
    { tooth: 37, surfaces: [] },
  ]);
  // A whole-tooth code (a crown) ignores the surfaces picked.
  assert.deepEqual(marksToAdd(on, false), [{ teeth: [36, 37], surfaces: [] }]);
});
