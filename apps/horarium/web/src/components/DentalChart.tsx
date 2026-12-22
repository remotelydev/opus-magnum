import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input, Select } from "@opus-magnum/dentaplus-ui/components/field";
import { useMemo, useState, type MouseEvent, type ReactElement } from "react";
import {
  codeColor,
  codeLabel,
  codesFor,
  currentMarks,
  DECIDUOUS_TEETH,
  DENTAL_CODES,
  effective,
  KIND_LABEL,
  PERMANENT_TEETH,
  resolvedBy,
  SURFACE_LABEL,
  SURFACES,
  type DentalKind,
  type Surface,
} from "../../../src/dental-chart.ts";
import { api, type DentalEntry } from "../lib/api.ts";
import {
  fieldSurfaces,
  marksToAdd,
  pickTooth,
  surfaceLabel,
  surfacesText,
  toggleSurfaceOnAll,
  toothLook,
  type ToothLook,
  type ToothPick,
} from "../lib/dental.ts";
import { toClinicTime } from "../lib/time.ts";

const dateFmt = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const formatDay = (iso: string) => dateFmt.format(new Date(`${toClinicTime(iso).date}T12:00:00Z`));

// Geometry of one tooth in the drawing (SVG units).
const CELL = 38; // width of a tooth's column
const SIZE = 28; // the crown square
const INSET = 9; // the occlusal field inside it
const ROOT = 22; // height of the root strip above (upper) or below (lower) the crown
const LABEL = 14;
const MID_GAP = 14; // between the patient's right and left side
const ROW_H = LABEL + ROOT + SIZE + 6;

const KIND_TONE: Record<DentalKind, string> = {
  pathology: "text-destructive",
  existing: "text-foreground",
  planned: "text-primary",
};

interface Props {
  patientId: number;
  entries: DentalEntry[];
  /** Doctors, hygienists and admins mark teeth; everyone else sees the chart. */
  canEdit: boolean;
  userId?: number;
  isAdmin?: boolean;
  /** After a change: reload the card. */
  onChanged: () => void;
}

/**
 * The dental chart (odontogram) on the patient card: every tooth with what is on it now (pathologies,
 * what is in the mouth, planned treatment hatched), drawn from the card's dental entries. Click a tooth
 * (or one of its surfaces) to see its marks and add one; Ctrl/⌘ or Shift adds teeth to the selection,
 * each with the surfaces clicked on it (lib/dental.ts, pickTooth).
 */
export function DentalChart({ patientId, entries, canEdit, userId, isAdmin = false, onChanged }: Props) {
  const [picks, setPicks] = useState<ToothPick[]>([]);
  const hasDeciduous = entries.some((e) => e.tooth >= 51);
  const [showDeciduous, setShowDeciduous] = useState(hasDeciduous);
  const planned = entries.filter((e) => e.kind === "planned" && !e.doneAt && !e.resolvedAt);
  const teeth = picks.map((p) => p.tooth).sort((a, b) => a - b);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold">Diagram zębowy</h2>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={showDeciduous} onChange={(e) => setShowDeciduous(e.target.checked)} />
          zęby mleczne
        </label>
      </div>
      <div className="overflow-x-auto">
        <ChartDrawing
          entries={entries}
          showDeciduous={showDeciduous}
          picks={picks}
          onPick={(tooth, surface, e) => setPicks((p) => pickTooth(p, tooth, surface, e.shiftKey || e.metaKey || e.ctrlKey))}
        />
      </div>
      <Legend />

      {picks.length > 0 ? (
        <ToothPanel
          key={teeth.join(",")}
          patientId={patientId}
          teeth={teeth}
          entries={entries}
          picks={picks}
          onPicks={setPicks}
          canEdit={canEdit}
          userId={userId}
          isAdmin={isAdmin}
          onClose={() => setPicks([])}
          onChanged={onChanged}
        />
      ) : (
        <p className="text-xs text-muted-foreground">
          {canEdit
            ? "Kliknij ząb albo jego powierzchnię, aby zobaczyć wpisy i dodać oznaczenie. Ctrl/⌘ + klik zaznacza kilka zębów: klik w powierzchnię dodaje tę powierzchnię, klik w numer zęba cały ząb (np. most)."
            : "Kliknij ząb, aby zobaczyć jego wpisy."}
        </p>
      )}

      {planned.length > 0 && (
        <div className="space-y-1">
          <h3 className="text-xs font-medium text-muted-foreground">Zaplanowane na diagramie ({planned.length})</h3>
          <ul className="flex flex-wrap gap-1.5 text-xs">
            {planned
              .sort((a, b) => a.tooth - b.tooth)
              .map((e) => (
                <li key={e.id}>
                  <button
                    type="button"
                    onClick={() => setPicks([{ tooth: e.tooth, surfaces: [] }])}
                    className="rounded-full border border-dashed border-primary px-2 py-0.5 hover:bg-muted"
                  >
                    {e.tooth} · {codeLabel(e.code)}
                    {e.surfaces?.length ? ` ${e.surfaces.join("")}` : ""}
                  </button>
                </li>
              ))}
          </ul>
        </div>
      )}

      <AllEntries entries={entries} />
    </div>
  );
}

/**
 * The drawing alone: on the card (with `onPick`, clickable) and on the printed treatment plan (without:
 * nothing to click or hover; `emphasis` sets the plan's tooth numbers in bold).
 */
export function ChartDrawing({
  entries,
  showDeciduous,
  picks = [],
  onPick,
  emphasis = [],
  className = "min-w-[560px] w-full max-w-[820px] select-none",
}: {
  entries: DentalEntry[];
  showDeciduous: boolean;
  picks?: ToothPick[];
  onPick?: (tooth: number, surface: Surface | null, e: MouseEvent) => void;
  emphasis?: number[];
  className?: string;
}) {
  const looks = useMemo(() => {
    const map = new Map<number, ToothLook>();
    const all = [...Object.values(PERMANENT_TEETH), ...Object.values(DECIDUOUS_TEETH)].flat();
    for (const t of all) map.set(t, toothLook(entries, t));
    return map;
  }, [entries]);
  const rows: { teeth: number[][]; upper: boolean }[] = [
    { teeth: [PERMANENT_TEETH.upperRight, PERMANENT_TEETH.upperLeft], upper: true },
    ...(showDeciduous
      ? [
          { teeth: [DECIDUOUS_TEETH.upperRight, DECIDUOUS_TEETH.upperLeft], upper: true },
          { teeth: [DECIDUOUS_TEETH.lowerRight, DECIDUOUS_TEETH.lowerLeft], upper: false },
        ]
      : []),
    { teeth: [PERMANENT_TEETH.lowerRight, PERMANENT_TEETH.lowerLeft], upper: false },
  ];
  const width = 16 * CELL + MID_GAP;
  const height = rows.length * ROW_H + 10;
  const tooth = (t: number, x: number, y: number, upper: boolean) => {
    const pick = picks.find((p) => p.tooth === t);
    return (
      <Tooth
        key={t}
        tooth={t}
        x={x}
        y={y}
        upper={upper}
        look={looks.get(t)!}
        selected={pick ? (pick.surfaces.length ? "surfaces" : "whole") : null}
        picked={pick?.surfaces ?? []}
        emphasized={emphasis.includes(t)}
        onPick={onPick}
      />
    );
  };

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className={className} role="group" aria-label="Diagram zębowy">
      <defs>
        {[...new Set([...looks.values()].flatMap((l) => Object.values(l.planned)))].map((c) => (
          <pattern key={c} id={hatchId(c)} width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="4" stroke={c} strokeWidth="2.2" />
          </pattern>
        ))}
      </defs>
      {/* Midline and the line between the arches. */}
      <line x1={width / 2} y1={4} x2={width / 2} y2={height - 4} className="stroke-border" strokeDasharray="3 3" />
      {rows.map((row, r) => {
        const y = 5 + r * ROW_H;
        const [right, left] = row.teeth;
        const offset = (8 - right.length) * CELL; // deciduous rows sit next to the midline
        return (
          <g key={r}>
            {right.map((t, i) => tooth(t, offset + i * CELL, y, row.upper))}
            {left.map((t, i) => tooth(t, 8 * CELL + MID_GAP + i * CELL, y, row.upper))}
          </g>
        );
      })}
    </svg>
  );
}

const hatchId = (color: string) => `hatch-${color.replace("#", "")}`;

function Tooth({
  tooth,
  x,
  y,
  upper,
  look,
  selected,
  picked,
  emphasized,
  onPick,
}: {
  tooth: number;
  x: number;
  y: number;
  upper: boolean;
  look: ToothLook;
  /** Picked as a whole tooth, or only some of its surfaces (outlined, the tooth's box faint). */
  selected: "whole" | "surfaces" | null;
  picked: Surface[];
  emphasized: boolean;
  /** Without it (the printout) nothing reacts to the mouse. */
  onPick?: (tooth: number, surface: Surface | null, e: MouseEvent) => void;
}) {
  const fields = fieldSurfaces(tooth);
  const cx = x + (CELL - SIZE) / 2;
  // Upper: number, root, crown. Lower: crown, root, number.
  const labelY = upper ? y + LABEL - 3 : y + ROOT + SIZE + LABEL + 1;
  const crownY = upper ? y + LABEL + ROOT : y;
  const rootY = upper ? y + LABEL : y + SIZE;
  const S = SIZE;
  const i = INSET;
  const polys: Record<"top" | "right" | "bottom" | "left", string> = {
    top: `0,0 ${S},0 ${S - i},${i} ${i},${i}`,
    right: `${S},0 ${S},${S} ${S - i},${S - i} ${S - i},${i}`,
    bottom: `0,${S} ${S},${S} ${S - i},${S - i} ${i},${S - i}`,
    left: `0,0 0,${S} ${i},${S - i} ${i},${i}`,
  };
  const fillFor = (s: Surface) => {
    if (look.missing) return undefined;
    return look.fill[s];
  };
  const field = (s: Surface, shape: ReactElement) => (
    <g
      key={s}
      onClick={
        onPick &&
        ((e) => {
          e.stopPropagation();
          onPick(tooth, s, e);
        })
      }
      className={onPick ? "cursor-pointer" : undefined}
    >
      <title>{`${tooth} · ${SURFACE_LABEL[s]}`}</title>
      {shape}
    </g>
  );
  const fieldProps = (s: Surface) => {
    const fill = fillFor(s);
    const empty = picked.includes(s) ? "fill-primary/25" : onPick ? "fill-background hover:fill-muted" : "fill-background";
    return {
      className: `${fill ? "" : empty} stroke-muted-foreground/60`,
      style: fill ? { fill } : undefined,
      strokeWidth: picked.includes(s) ? 2.2 : 0.8,
      stroke: picked.includes(s) ? "var(--color-primary)" : undefined,
    };
  };
  const rootX = cx + S / 2;
  const rootTip = upper ? rootY + 2 : rootY + ROOT - 2;
  const rootBase = upper ? rootY + ROOT - 1 : rootY + 1;

  return (
    <g onClick={onPick && ((e) => onPick(tooth, null, e))} className={onPick ? "cursor-pointer" : undefined} aria-label={`Ząb ${tooth}`}>
      <rect
        x={x + 1}
        y={y}
        width={CELL - 2}
        height={ROW_H - 4}
        rx={4}
        strokeDasharray={selected === "surfaces" ? "3 2" : undefined}
        className={
          selected === "whole"
            ? "fill-primary/10 stroke-primary"
            : selected === "surfaces"
              ? "fill-transparent stroke-primary/60"
              : onPick
                ? "fill-transparent stroke-transparent hover:fill-muted/60"
                : "fill-transparent stroke-transparent"
        }
      />
      <text
        x={x + CELL / 2}
        y={labelY}
        textAnchor="middle"
        className={`text-[10px] tabular-nums ${selected ? "fill-primary font-semibold" : emphasized ? "fill-foreground font-bold" : "fill-muted-foreground"}`}
      >
        {tooth}
      </text>
      {/* Root strip: a faint outline, with endodontics, implants and apical lesions drawn in it. */}
      <path
        d={`M${cx + 8},${rootBase} Q${cx + 9},${rootTip} ${rootX},${rootTip} Q${cx + S - 9},${rootTip} ${cx + S - 8},${rootBase}`}
        className="fill-none stroke-border"
        strokeWidth={1}
        opacity={look.missing ? 0.25 : 0.6}
      />
      {look.overlays.map((o, k) => {
        const dash = o.planned ? "3 2" : undefined;
        if (o.type === "root")
          return <line key={k} x1={rootX} y1={rootBase} x2={rootX} y2={rootTip} stroke={o.color} strokeWidth={3} strokeDasharray={dash} />;
        if (o.type === "implant")
          return (
            <g key={k} stroke={o.color} strokeWidth={1.5} strokeDasharray={dash} fill="none">
              <rect x={rootX - 3.5} y={rootY + 2} width={7} height={ROOT - 4} rx={1.5} />
              {[0.3, 0.5, 0.7].map((f) => (
                <line key={f} x1={rootX - 5} x2={rootX + 5} y1={rootY + ROOT * f} y2={rootY + ROOT * f} />
              ))}
            </g>
          );
        if (o.type === "apex")
          return <circle key={k} cx={rootX} cy={rootTip} r={3.5} fill={o.planned ? "none" : o.color} stroke={o.color} strokeDasharray={dash} />;
        return null;
      })}
      <g transform={`translate(${cx},${crownY})`} opacity={look.missing ? 0.35 : 1}>
        {field(fields.top, <polygon points={polys.top} {...fieldProps(fields.top)} />)}
        {field(fields.right, <polygon points={polys.right} {...fieldProps(fields.right)} />)}
        {field(fields.bottom, <polygon points={polys.bottom} {...fieldProps(fields.bottom)} />)}
        {field(fields.left, <polygon points={polys.left} {...fieldProps(fields.left)} />)}
        {field("O", <rect x={i} y={i} width={S - 2 * i} height={S - 2 * i} {...fieldProps("O")} />)}
      </g>
      <g transform={`translate(${cx},${crownY})`} pointerEvents="none">
        {/* Planned treatment: hatched over whatever the surface shows now. */}
        {(["top", "right", "bottom", "left"] as const).map((f) => {
          const c = look.planned[fields[f]];
          return c ? <polygon key={f} points={polys[f]} fill={`url(#${hatchId(c)})`} stroke={c} strokeWidth={1} /> : null;
        })}
        {look.planned.O && (
          <rect x={i} y={i} width={S - 2 * i} height={S - 2 * i} fill={`url(#${hatchId(look.planned.O)})`} stroke={look.planned.O} strokeWidth={1} />
        )}
        {look.missing && (
          <g className="stroke-muted-foreground" strokeWidth={2}>
            <line x1={2} y1={2} x2={S - 2} y2={S - 2} />
            <line x1={S - 2} y1={2} x2={2} y2={S - 2} />
          </g>
        )}
        {look.overlays.map((o, k) => {
          const dash = o.planned ? "3 2" : undefined;
          if (o.type === "x")
            return (
              <g key={k} stroke={o.color} strokeWidth={2.5} strokeDasharray={dash}>
                <line x1={1} y1={1} x2={S - 1} y2={S - 1} />
                <line x1={S - 1} y1={1} x2={1} y2={S - 1} />
              </g>
            );
          if (o.type === "ring")
            return <rect key={k} x={-2.5} y={-2.5} width={S + 5} height={S + 5} rx={7} fill="none" stroke={o.color} strokeWidth={2.2} strokeDasharray={dash} />;
          if (o.type === "bridge")
            return (
              <line key={k} x1={-(CELL - S) / 2} x2={S + (CELL - S) / 2} y1={upper ? S + 3 : -3} y2={upper ? S + 3 : -3} stroke={o.color} strokeWidth={3} strokeDasharray={dash} />
            );
          return null;
        })}
        {look.overlays
          .filter((o) => o.type === "dot")
          .slice(0, 4)
          .map((o, k) => (
            <circle key={k} cx={S - 3 - k * 6} cy={upper ? -3 : S + 3} r={2.4} fill={o.planned ? "none" : o.color} stroke={o.color} />
          ))}
      </g>
    </g>
  );
}

export function Legend() {
  const item = (label: string, el: ReactElement) => (
    <span className="inline-flex items-center gap-1">
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
        {el}
      </svg>
      {label}
    </span>
  );
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {item("próchnica", <rect width="14" height="14" rx="2" fill={codeColor("caries")} />)}
      {item("wypełnienie", <rect width="14" height="14" rx="2" fill={codeColor("filling")} />)}
      {item("planowane (kreskowane / przerywane)", <rect x="1" y="1" width="12" height="12" rx="2" fill="none" stroke={codeColor("filling")} strokeDasharray="3 2" strokeWidth="2" />)}
      {item("korona / licówka", <rect x="1" y="1" width="12" height="12" rx="4" fill="none" stroke={codeColor("crown")} strokeWidth="2" />)}
      {item("leczenie kanałowe", <line x1="7" y1="1" x2="7" y2="13" stroke={codeColor("endo")} strokeWidth="3" />)}
      {item("do usunięcia", <path d="M2 2L12 12M12 2L2 12" stroke={codeColor("extract")} strokeWidth="2.5" />)}
      {item("brak zęba", <path d="M2 2L12 12M12 2L2 12" className="stroke-muted-foreground" strokeWidth="2" />)}
      {item("wpis z Versum bez powierzchni", <circle cx="7" cy="7" r="3" fill={codeColor("filling")} />)}
    </div>
  );
}

function ToothPanel({
  patientId,
  teeth,
  entries,
  picks,
  onPicks,
  canEdit,
  userId,
  isAdmin,
  onClose,
  onChanged,
}: {
  patientId: number;
  teeth: number[];
  entries: DentalEntry[];
  picks: ToothPick[];
  onPicks: (p: ToothPick[]) => void;
  canEdit: boolean;
  userId?: number;
  isAdmin: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [kind, setKind] = useState<DentalKind>("pathology");
  const [code, setCode] = useState("caries");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [finishing, setFinishing] = useState<DentalEntry | null>(null);
  const single = teeth.length === 1 ? teeth[0] : null;
  const current = single !== null ? currentMarks(entries, single).reverse() : [];
  const past = single !== null ? entries.filter((e) => e.tooth === single && e.resolvedAt) : [];
  const def = DENTAL_CODES[code];

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onChanged();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  // A surface is lit under the chart when every picked tooth has it.
  const onAll = (s: Surface) => picks.length > 0 && picks.every((p) => p.surfaces.includes(s));
  const someSurfaces = picks.some((p) => p.surfaces.length);

  async function add() {
    if (def?.surfaces) {
      const whole = picks.filter((p) => !p.surfaces.length).map((p) => p.tooth);
      const ask =
        whole.length === picks.length
          ? picks.length > 1
            ? "Nie wybrano powierzchni. Oznaczyć całe zęby?"
            : "Nie wybrano powierzchni. Oznaczyć cały ząb?"
          : whole.length
            ? `Na zębach ${whole.sort((a, b) => a - b).join(", ")} nie wybrano powierzchni. Oznaczyć je w całości?`
            : null;
      if (ask && !window.confirm(ask)) return;
    }
    const groups = marksToAdd(picks, Boolean(def?.surfaces));
    const ok = await run(async () => {
      for (const g of groups) {
        await api.addDentalMarks(patientId, { teeth: g.teeth, kind, code, surfaces: g.surfaces, description: description.trim() || null });
      }
    });
    if (ok) {
      setDescription("");
      onPicks(picks.map((p) => ({ tooth: p.tooth, surfaces: [] })));
    }
  }

  const canRemove = (e: DentalEntry) => !e.imported && (isAdmin || e.createdById === userId);

  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-medium">{single !== null ? `Ząb ${single}` : `Zęby ${teeth.join(", ")}`}</h3>
        <button type="button" onClick={onClose} className="text-xs text-muted-foreground hover:underline">
          zamknij ✕
        </button>
      </div>

      {single !== null && (
        <div className="space-y-1">
          {current.length === 0 && <p className="text-sm text-muted-foreground">Brak oznaczeń na tym zębie.</p>}
          <ul className="space-y-1.5">
            {current.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-2 text-sm">
                <MarkLine e={e} />
                {canEdit && (
                  <span className="flex gap-2 text-xs">
                    {e.kind === "planned" && !e.doneAt && (
                      <button type="button" disabled={busy} onClick={() => setFinishing(e)} className="text-primary hover:underline">
                        wykonane
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => run(() => api.dentalResolve(patientId, e.id))}
                      className="text-muted-foreground hover:underline"
                      title="Już nieaktualne (np. wyleczone), zostaje w historii zęba"
                    >
                      nieaktualne
                    </button>
                    {canRemove(e) && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => window.confirm("Usunąć oznaczenie dodane przez pomyłkę?") && run(() => api.dentalRemove(patientId, e.id))}
                        className="text-destructive hover:underline"
                      >
                        usuń
                      </button>
                    )}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {finishing && (
            <FinishPlanned
              entry={finishing}
              pathologies={resolvedBy(entries, finishing)}
              busy={busy}
              onCancel={() => setFinishing(null)}
              onConfirm={async (resolve) => {
                if (await run(() => api.dentalDone(patientId, finishing.id, resolve))) setFinishing(null);
              }}
            />
          )}
          {past.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer text-xs text-muted-foreground">Historia zęba ({past.length})</summary>
              <ul className="mt-1 space-y-1 text-muted-foreground">
                {past.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-baseline gap-x-2">
                    <MarkLine e={e} />
                    <span className="text-xs">nieaktualne od {formatDay(e.resolvedAt!)}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {canEdit && (
        <div className="space-y-2 border-t border-border pt-3">
          <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Rodzaj oznaczenia">
            {(Object.keys(KIND_LABEL) as DentalKind[]).map((k) => (
              <Button
                key={k}
                size="sm"
                variant={kind === k ? "primary" : "outline"}
                role="radio"
                aria-checked={kind === k}
                onClick={() => {
                  setKind(k);
                  if (!DENTAL_CODES[code]?.kinds.includes(k)) setCode(codesFor(k)[0][0]);
                }}
              >
                {KIND_LABEL[k]}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-56 max-w-full">
              <Select value={code} onChange={(e) => setCode(e.target.value)} aria-label="Oznaczenie" className="h-8">
                {codesFor(kind).map(([c, d]) => (
                  <option key={c} value={c}>
                    {d.label}
                  </option>
                ))}
              </Select>
            </div>
            {def?.surfaces && (
              <div className="flex gap-1" aria-label="Powierzchnie">
                {SURFACES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    title={SURFACE_LABEL[s]}
                    aria-pressed={onAll(s)}
                    onClick={() => onPicks(toggleSurfaceOnAll(picks, s))}
                    className={`size-8 rounded-md border text-xs font-medium ${
                      onAll(s) ? "border-primary bg-primary text-primary-foreground" : "border-input hover:bg-muted"
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-80 max-w-full">
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Opis (nieobowiązkowy)"
                maxLength={2000}
                className="h-8"
                aria-label="Opis oznaczenia"
              />
            </div>
            <Button size="sm" disabled={busy} onClick={add}>
              {teeth.length > 1 ? `Dodaj na ${teeth.length} zęby` : "Dodaj"}
            </Button>
          </div>
          {def?.surfaces && teeth.length > 1 && someSurfaces && (
            <p className="text-xs">
              Powierzchnie:{" "}
              {[...picks]
                .sort((a, b) => a.tooth - b.tooth)
                .map((p) => `${p.tooth} ${surfacesText(SURFACES.filter((s) => p.surfaces.includes(s)), null, p.tooth)}`)
                .join(" · ")}
            </p>
          )}
          {def?.surfaces && (
            <p className="text-xs text-muted-foreground">
              {teeth.length > 1
                ? "Przycisk powierzchni ustawia ją na wszystkich zaznaczonych zębach. Ctrl/⌘ + klik w powierzchnię na rysunku zmienia tylko ten ząb."
                : "Powierzchnie można też klikać na rysunku zęba."}
            </p>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function MarkLine({ e }: { e: DentalEntry }) {
  const now = effective(e);
  const where = surfacesText(e.surfaces, e.surface, e.tooth);
  return (
    <>
      <span aria-hidden className="inline-block size-2.5 shrink-0 rounded-sm" style={{ backgroundColor: codeColor(now.code) }} />
      <span className={`text-xs ${KIND_TONE[e.kind]}`}>{e.kind === "planned" && e.doneAt ? "Wykonane" : KIND_LABEL[e.kind]}</span>
      <span className="font-medium">{codeLabel(e.code)}</span>
      {where && <span className="text-muted-foreground">{where}</span>}
      <span className="text-xs text-muted-foreground">
        {[formatDay(e.doneAt ?? e.recordedAt), e.doctorName, e.imported && "z Versum"].filter(Boolean).join(" · ")}
      </span>
      {e.description && <span className="basis-full whitespace-pre-line pl-4 text-xs">{e.description}</span>}
    </>
  );
}

function FinishPlanned({
  entry,
  pathologies,
  busy,
  onCancel,
  onConfirm,
}: {
  entry: DentalEntry;
  pathologies: DentalEntry[];
  busy: boolean;
  onCancel: () => void;
  onConfirm: (resolve: number[]) => void;
}) {
  const [resolve, setResolve] = useState<number[]>(pathologies.map((p) => p.id));
  return (
    <div className="space-y-2 rounded-md bg-muted p-2 text-sm">
      <p>
        Oznaczyć <strong>{codeLabel(entry.code)}</strong> na zębie {entry.tooth} jako wykonane?
      </p>
      {pathologies.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">Zdjąć z zęba to, co zostało wyleczone:</p>
          {pathologies.map((p) => (
            <label key={p.id} className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={resolve.includes(p.id)}
                onChange={(e) => setResolve(e.target.checked ? [...resolve, p.id] : resolve.filter((id) => id !== p.id))}
              />
              {codeLabel(p.code)} {surfacesText(p.surfaces, p.surface, p.tooth)} ({formatDay(p.recordedAt)})
            </label>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <Button size="sm" disabled={busy} onClick={() => onConfirm(resolve)}>
          Wykonane
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          Anuluj
        </Button>
      </div>
    </div>
  );
}

/** Every entry of the chart, newest first, as a table (what Versum's diagram history showed). */
function AllEntries({ entries }: { entries: DentalEntry[] }) {
  if (!entries.length) return null;
  return (
    <details>
      <summary className="cursor-pointer text-xs text-muted-foreground">Wszystkie wpisy diagramu ({entries.length})</summary>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-1 pr-3 font-normal">Data</th>
              <th className="py-1 pr-3 font-normal">Ząb</th>
              <th className="py-1 pr-3 font-normal">Wpis</th>
              <th className="py-1 pr-3 font-normal">Lekarz</th>
              <th className="py-1 font-normal">Opis</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id} className={`border-t border-border align-top ${e.resolvedAt ? "text-muted-foreground" : ""}`}>
                <td className="whitespace-nowrap py-1 pr-3">{formatDay(e.recordedAt)}</td>
                <td className="whitespace-nowrap py-1 pr-3">
                  {e.tooth}
                  {(e.surfaces?.length || surfaceLabel(e.tooth, e.surface)) && (
                    <span className="text-muted-foreground"> · {surfacesText(e.surfaces, e.surface, e.tooth)}</span>
                  )}
                </td>
                <td className="py-1 pr-3">
                  {e.imported
                    ? [e.diagnosis, e.treatment].filter(Boolean).join(" → ") || codeLabel(e.code)
                    : `${KIND_LABEL[e.kind]}: ${codeLabel(e.code)}`}
                  {e.doneAt && <span className="text-muted-foreground"> · wykonane {formatDay(e.doneAt)}</span>}
                  {e.resolvedAt && <span> · nieaktualne</span>}
                </td>
                <td className="py-1 pr-3">{e.doctorName ?? "—"}</td>
                <td className="whitespace-pre-line py-1">{e.description ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
