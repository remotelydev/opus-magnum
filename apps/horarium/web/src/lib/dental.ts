import {
  codeColor,
  currentMarks,
  DENTAL_CODES,
  effective,
  isUpper,
  mesialOnRight,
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
