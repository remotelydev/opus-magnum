// The dental chart (odontogram): what a mark on a tooth can say, shared by the API (validation, the Versum
// import) and the card that draws it. No imports, so the web app uses the same definitions.
//
// A mark is one row of patient_dental_entries: a tooth (FDI number), what is on it (`code`), whether it is a
// pathology found, something already in the mouth, or treatment planned, and the surfaces it covers.
// Surfaces: M mesial, D distal, O occlusal/incisal, B buccal/labial (przedsionkowa), L lingual/palatal.
// An empty list means the whole tooth; null means "a surface Versum did not tell us" (imported entries).

export type DentalKind = "pathology" | "existing" | "planned";
export type Surface = "M" | "O" | "D" | "B" | "L";

export const SURFACES: Surface[] = ["M", "O", "D", "B", "L"];
export const SURFACE_LABEL: Record<Surface, string> = {
  M: "przyśrodkowa",
  O: "żująca / sieczna",
  D: "dalsza",
  B: "przedsionkowa",
  L: "językowa / podniebienna",
};

export const KIND_LABEL: Record<DentalKind, string> = {
  pathology: "Patologia",
  existing: "Stan obecny",
  planned: "Plan leczenia",
};

export interface DentalCode {
  label: string;
  kinds: DentalKind[];
  /** Marked on surfaces (a filling, caries); otherwise it is about the whole tooth. */
  surfaces: boolean;
  color: string;
  /** What a planned treatment becomes once done (extraction leaves a missing tooth). */
  doneAs?: string;
}

export const DENTAL_CODES: Record<string, DentalCode> = {
  caries: { label: "Próchnica", kinds: ["pathology"], surfaces: true, color: "#b45309" },
  pulpitis: { label: "Choroba miazgi", kinds: ["pathology"], surfaces: false, color: "#dc2626" },
  periapical: { label: "Zmiana okołowierzchołkowa", kinds: ["pathology"], surfaces: false, color: "#dc2626" },
  fracture: { label: "Złamanie / pęknięcie", kinds: ["pathology"], surfaces: true, color: "#dc2626" },
  extract: { label: "Ząb do usunięcia", kinds: ["pathology"], surfaces: false, color: "#dc2626" },
  filling: { label: "Wypełnienie", kinds: ["existing", "planned"], surfaces: true, color: "#2563eb" },
  endo: { label: "Leczenie kanałowe", kinds: ["existing", "planned"], surfaces: false, color: "#7c3aed" },
  crown: { label: "Korona", kinds: ["existing", "planned"], surfaces: false, color: "#0891b2" },
  bridge: { label: "Most (filar / przęsło)", kinds: ["existing", "planned"], surfaces: false, color: "#0891b2" },
  implant: { label: "Implant", kinds: ["existing", "planned"], surfaces: false, color: "#0d9488" },
  veneer: { label: "Licówka", kinds: ["existing", "planned"], surfaces: false, color: "#0891b2" },
  missing: { label: "Brak zęba", kinds: ["existing"], surfaces: false, color: "#6b7280" },
  extraction: { label: "Usunięcie zęba", kinds: ["planned"], surfaces: false, color: "#dc2626", doneAs: "missing" },
  scaling: { label: "Usunięcie złogów", kinds: ["existing", "planned"], surfaces: false, color: "#16a34a" },
  other: { label: "Inne", kinds: ["pathology", "existing", "planned"], surfaces: true, color: "#6b7280" },
};

export const codesFor = (kind: DentalKind) => Object.entries(DENTAL_CODES).filter(([, c]) => c.kinds.includes(kind));

/** Quadrants as the chart draws them: patient's right on the left, upper row first. */
export const PERMANENT_TEETH = {
  upperRight: [18, 17, 16, 15, 14, 13, 12, 11],
  upperLeft: [21, 22, 23, 24, 25, 26, 27, 28],
  lowerRight: [48, 47, 46, 45, 44, 43, 42, 41],
  lowerLeft: [31, 32, 33, 34, 35, 36, 37, 38],
};
export const DECIDUOUS_TEETH = {
  upperRight: [55, 54, 53, 52, 51],
  upperLeft: [61, 62, 63, 64, 65],
  lowerRight: [85, 84, 83, 82, 81],
  lowerLeft: [71, 72, 73, 74, 75],
};

/** A real FDI tooth number: permanent 11–48, deciduous 51–85. */
export function isTooth(n: number): boolean {
  if (!Number.isInteger(n)) return false;
  const q = Math.floor(n / 10);
  const i = n % 10;
  return (q >= 1 && q <= 4 && i >= 1 && i <= 8) || (q >= 5 && q <= 8 && i >= 1 && i <= 5);
}
export const isUpper = (tooth: number) => [1, 2, 5, 6].includes(Math.floor(tooth / 10));
/** Quadrants 1, 4, 5, 8 sit on the left of the chart: their mesial side faces right. */
export const mesialOnRight = (tooth: number) => [1, 4, 5, 8].includes(Math.floor(tooth / 10));

/** Surfaces in chart order (M O D B L), each once; anything else is dropped. */
export function normalizeSurfaces(list: readonly string[]): Surface[] {
  const set = new Set(list.map((s) => s.toUpperCase()));
  return SURFACES.filter((s) => set.has(s));
}

/**
 * How an entry of Versum's diagram reads on this chart. Versum keeps a diagnosis ("Próchnica", "Wypełnienie",
 * "Ząb usunięty") and/or the treatment done; when a treatment is there, the tooth now has what it left.
 */
export function classifyVersum(diagnosis: string | null, treatment: string | null): { kind: DentalKind; code: string } {
  const t = treatment?.toLowerCase() ?? "";
  if (t) {
    if (t.includes("wypełn")) return { kind: "existing", code: "filling" };
    if (t.includes("usunięcie zęba") || t.includes("ekstrakc")) return { kind: "existing", code: "missing" };
    if (t.includes("miazg") || t.includes("kanał") || t.includes("endo")) return { kind: "existing", code: "endo" };
    if (t.includes("złog") || t.includes("skaling")) return { kind: "existing", code: "scaling" };
    if (t.includes("koron")) return { kind: "existing", code: "crown" };
    if (t.includes("implant")) return { kind: "existing", code: "implant" };
  }
  const d = diagnosis?.toLowerCase() ?? "";
  if (d.includes("próchnic")) return { kind: "pathology", code: "caries" };
  if (d.includes("do usunięcia")) return { kind: "pathology", code: "extract" };
  if (d.includes("usunięty") || d.includes("brak")) return { kind: "existing", code: "missing" };
  if (d.includes("miazg")) return { kind: "pathology", code: "pulpitis" };
  if (d.includes("wypełn")) return { kind: "existing", code: "filling" };
  if (d.includes("koron")) return { kind: "existing", code: "crown" };
  return { kind: t ? "existing" : "pathology", code: "other" };
}

/** Versum's surface code: "16kor" is the whole tooth ([]); its numbered fields ("16P5") are not mapped (null). */
export function versumSurfaces(tooth: number, surface: string | null): Surface[] | null {
  if (!surface) return [];
  const rest = surface.startsWith(String(tooth)) ? surface.slice(String(tooth).length) : surface;
  return rest === "kor" ? [] : null;
}

/** A mark as the chart needs it. */
export interface ChartMark {
  id: number;
  tooth: number;
  kind: DentalKind;
  code: string;
  surfaces: Surface[] | null;
  color: string | null;
  recordedAt: string;
  doneAt: string | null;
  resolvedAt: string | null;
}

/** What a mark shows as now: a planned treatment that was done is part of the current state. */
export function effective(m: ChartMark): { kind: DentalKind; code: string } {
  if (m.kind === "planned" && m.doneAt) return { kind: "existing", code: DENTAL_CODES[m.code]?.doneAs ?? m.code };
  return { kind: m.kind, code: m.code };
}

/** The marks still true for a tooth (not resolved), oldest first. */
export function currentMarks<T extends ChartMark>(marks: T[], tooth: number): T[] {
  return marks
    .filter((m) => m.tooth === tooth && !m.resolvedAt)
    .sort((a, b) => (a.recordedAt < b.recordedAt ? -1 : a.recordedAt > b.recordedAt ? 1 : a.id - b.id));
}

/**
 * The pathologies a finished treatment takes care of: same tooth, still current, and on a surface the
 * treatment covers (a whole-tooth treatment covers everything). Offered as ticked when a plan item is done.
 */
export function resolvedBy<T extends ChartMark>(marks: T[], done: ChartMark): T[] {
  const covers = (s: Surface[] | null) =>
    !done.surfaces || done.surfaces.length === 0 || !s || s.length === 0 || s.some((x) => done.surfaces!.includes(x));
  return marks.filter((m) => m.id !== done.id && m.tooth === done.tooth && m.kind === "pathology" && !m.resolvedAt && covers(m.surfaces));
}

export const codeLabel = (code: string) => DENTAL_CODES[code]?.label ?? code;
export const codeColor = (code: string) => DENTAL_CODES[code]?.color ?? "#6b7280";
