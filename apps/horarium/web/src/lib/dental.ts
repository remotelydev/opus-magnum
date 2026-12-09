import {
  codeColor,
  currentMarks,
  DENTAL_CODES,
  effective,
  isUpper,
  mesialOnRight,
  SURFACES,
  type ChartMark,
  type Surface,
} from "../../../src/dental-chart.ts";

/** Versum's surface code ("16kor", "26P1") in words; unknown codes are shown as they are. */
export function surfaceLabel(tooth: number, surface: string | null): string | null {
  if (!surface) return null;
  const rest = surface.startsWith(String(tooth)) ? surface.slice(String(tooth).length) : surface;
  if (rest === "kor") return "korona";
  const m = rest.match(/^P(\d)$/);
  return m ? `pow. ${m[1]}` : rest || null;
}

/** The five fields of a tooth as drawn: which surface sits on top, right, bottom and left of the square. */
export function fieldSurfaces(tooth: number): { top: Surface; right: Surface; bottom: Surface; left: Surface; center: Surface } {
  const upper = isUpper(tooth);
  const mRight = mesialOnRight(tooth);
  return {
    top: upper ? "B" : "L",
    bottom: upper ? "L" : "B",
    right: mRight ? "M" : "D",
    left: mRight ? "D" : "M",
    center: "O",
  };
}

export type Overlay = "missing" | "x" | "ring" | "bridge" | "root" | "implant" | "apex" | "dot";

/** How one tooth is drawn from its current marks: filled surfaces, planned (hatched) surfaces and symbols. */
export interface ToothLook {
  fill: Partial<Record<Surface, string>>;
  planned: Partial<Record<Surface, string>>;
  overlays: { type: Overlay; color: string; planned: boolean }[];
  missing: boolean;
  count: number;
}

const WHOLE_TOOTH: Record<string, Overlay> = {
  missing: "missing",
  extract: "x",
  extraction: "x",
  crown: "ring",
  veneer: "ring",
  bridge: "bridge",
  endo: "root",
  implant: "implant",
  pulpitis: "apex",
  periapical: "apex",
};

export function toothLook(marks: ChartMark[], tooth: number): ToothLook {
  const look: ToothLook = { fill: {}, planned: {}, overlays: [], missing: false, count: 0 };
  for (const m of currentMarks(marks, tooth)) {
    look.count++;
    const now = effective(m);
    const planned = now.kind === "planned";
    const color = codeColor(now.code);
    // Versum did not say which of its fields this is: a dot, not a guess at the surface.
    if (m.surfaces === null) {
      look.overlays.push({ type: "dot", color, planned });
      continue;
    }
    const def = DENTAL_CODES[now.code];
    if (m.surfaces.length && def?.surfaces !== false) {
      for (const s of m.surfaces) (planned ? look.planned : look.fill)[s] = color;
      continue;
    }
    const overlay = WHOLE_TOOTH[now.code];
    if (overlay === "missing" && !planned) {
      // A missing tooth clears what was drawn on it before (an implant can still come after).
      look.missing = true;
      look.fill = {};
      look.planned = {};
      look.overlays = [];
      continue;
    }
    if (overlay) look.overlays.push({ type: overlay, color, planned });
    else if (def?.surfaces) {
      // A surface code marked without surfaces (e.g. "Inne" on the whole tooth): every field.
      for (const s of ["M", "O", "D", "B", "L"] as Surface[]) (planned ? look.planned : look.fill)[s] = color;
    } else look.overlays.push({ type: "dot", color, planned });
  }
  if (look.overlays.some((o) => o.type === "implant" && !o.planned)) look.missing = false;
  return look;
}

/** "MOD", "B", or "cały ząb" for a mark's surfaces. */
export function surfacesText(surfaces: Surface[] | null, versumCode: string | null, tooth: number): string {
  if (surfaces === null) return surfaceLabel(tooth, versumCode) ?? "";
  return surfaces.length ? surfaces.join("") : "cały ząb";
}

/**
 * The teeth picked on the chart, each with the surfaces picked on it (none: the whole tooth). With
 * Ctrl/⌘ or Shift several teeth are picked, each keeping its own surfaces: Ctrl-clicking the occlusal
 * field of 36, 37 and 38 picks those three surfaces, not the three whole teeth.
 */
export type ToothPick = { tooth: number; surfaces: Surface[] };

const toggled = <T>(list: T[], x: T) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);

/**
 * A click on the chart. `surface` is null for a click on the tooth outside its crown (number, root).
 * Without `add`: that tooth alone (a second click on a surface of the only picked tooth adds or takes off
 * that surface). With `add`: a surface is added to or taken off that tooth (the tooth leaves the picks
 * with its last surface); a click outside the crown adds or takes off the whole tooth.
 */
export function pickTooth(picks: ToothPick[], tooth: number, surface: Surface | null, add: boolean): ToothPick[] {
  const mine = picks.find((p) => p.tooth === tooth);
  if (!add) {
    if (surface && picks.length === 1 && mine) return [{ tooth, surfaces: toggled(mine.surfaces, surface) }];
    return [{ tooth, surfaces: surface ? [surface] : [] }];
  }
  if (!mine) return [...picks, { tooth, surfaces: surface ? [surface] : [] }];
  if (!surface) return picks.filter((p) => p.tooth !== tooth);
  const surfaces = toggled(mine.surfaces, surface);
  if (!surfaces.length && mine.surfaces.length) return picks.filter((p) => p.tooth !== tooth);
  return picks.map((p) => (p.tooth === tooth ? { tooth, surfaces } : p));
}

/** A surface button under the chart: on every picked tooth, or off all of them when all have it. */
export function toggleSurfaceOnAll(picks: ToothPick[], surface: Surface): ToothPick[] {
  const all = picks.every((p) => p.surfaces.includes(surface));
  return picks.map((p) => ({
    tooth: p.tooth,
    surfaces: all ? p.surfaces.filter((s) => s !== surface) : p.surfaces.includes(surface) ? p.surfaces : [...p.surfaces, surface],
  }));
}

/**
 * The picks as the marks to save, one per set of surfaces (the server takes teeth and the surfaces they
 * share): 36 O and 37 O together, 46 MO apart. Surfaces in the usual order (M, O, D, B, L).
 */
export function marksToAdd(picks: ToothPick[], withSurfaces: boolean): { teeth: number[]; surfaces: Surface[] }[] {
  const groups = new Map<string, { teeth: number[]; surfaces: Surface[] }>();
  for (const p of [...picks].sort((a, b) => a.tooth - b.tooth)) {
    const surfaces = withSurfaces ? SURFACES.filter((s) => p.surfaces.includes(s)) : [];
    const key = surfaces.join("");
    const g = groups.get(key) ?? { teeth: [], surfaces };
    g.teeth.push(p.tooth);
    groups.set(key, g);
  }
  return [...groups.values()];
}
