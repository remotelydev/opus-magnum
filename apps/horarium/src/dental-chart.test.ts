import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyVersum, effective, isTooth, normalizeSurfaces, resolvedBy, versumSurfaces, type ChartMark } from "./dental-chart.js";

test("knows real FDI tooth numbers, permanent and deciduous", () => {
  for (const t of [11, 18, 28, 38, 48, 51, 55, 65, 85]) assert.ok(isTooth(t), String(t));
  for (const t of [0, 10, 19, 49, 56, 86, 91, 16.5]) assert.ok(!isTooth(t), String(t));
});

test("keeps surfaces in chart order, once each", () => {
  assert.deepEqual(normalizeSurfaces(["d", "O", "M", "O", "X"]), ["M", "O", "D"]);
});

test("reads Versum's diagnoses and treatments as chart marks", () => {
  assert.deepEqual(classifyVersum("Próchnica", null), { kind: "pathology", code: "caries" });
  assert.deepEqual(classifyVersum("Próchnica", "Wypełnienie ubytku ostateczne"), { kind: "existing", code: "filling" });
  assert.deepEqual(classifyVersum("Wypełnienie", null), { kind: "existing", code: "filling" });
  assert.deepEqual(classifyVersum("Ząb usunięty", null), { kind: "existing", code: "missing" });
  assert.deepEqual(classifyVersum("Ząb do usunięcia", null), { kind: "pathology", code: "extract" });
  assert.deepEqual(classifyVersum("Ząb do usunięcia", "Usunięcie zęba"), { kind: "existing", code: "missing" });
  assert.deepEqual(classifyVersum("Choroba miazgi", "Ekstyrpacja miazgi"), { kind: "existing", code: "endo" });
  assert.deepEqual(classifyVersum(null, "Usunięcie złogów nazębnych"), { kind: "existing", code: "scaling" });
  assert.deepEqual(classifyVersum(null, null), { kind: "pathology", code: "other" });
  // "kor" is the whole tooth; Versum's numbered fields are not guessed.
  assert.deepEqual(versumSurfaces(16, "16kor"), []);
  assert.equal(versumSurfaces(26, "26P5"), null);
});

const mark = (over: Partial<ChartMark>): ChartMark => ({
  id: 1, tooth: 16, kind: "pathology", code: "caries", surfaces: ["O"], color: null,
  recordedAt: "2026-01-01T10:00:00Z", doneAt: null, resolvedAt: null, ...over,
});

test("a planned treatment that was done counts as what it left", () => {
  assert.deepEqual(effective(mark({ kind: "planned", code: "filling", doneAt: "2026-02-01T10:00:00Z" })), { kind: "existing", code: "filling" });
  assert.deepEqual(effective(mark({ kind: "planned", code: "extraction", doneAt: "2026-02-01T10:00:00Z" })), { kind: "existing", code: "missing" });
  assert.deepEqual(effective(mark({ kind: "planned", code: "extraction" })), { kind: "planned", code: "extraction" });
});

test("a finished treatment offers the pathologies on its surfaces", () => {
  const marks = [
    mark({ id: 1, surfaces: ["O"] }),
    mark({ id: 2, surfaces: ["B"] }),
    mark({ id: 3, tooth: 17 }),
    mark({ id: 4, code: "pulpitis", surfaces: [] }),
    mark({ id: 5, resolvedAt: "2026-01-05T10:00:00Z" }),
    mark({ id: 6, kind: "existing", code: "filling", surfaces: ["O"] }),
  ];
  const filling = mark({ id: 9, kind: "planned", code: "filling", surfaces: ["M", "O"] });
  assert.deepEqual(resolvedBy(marks, filling).map((m) => m.id), [1, 4]);
  const extraction = mark({ id: 10, kind: "planned", code: "extraction", surfaces: [] });
  assert.deepEqual(resolvedBy(marks, extraction).map((m) => m.id), [1, 2, 4]);
});
