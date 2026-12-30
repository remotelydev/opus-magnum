/** One choice of a `Combobox`. */
export interface ComboboxOption {
  value: string;
  label: string;
  /** Shown as a heading above its options; options of one group should come one after another. */
  group?: string;
  /** Short text on the right, e.g. the length of a visit. Not searched. */
  hint?: string;
  /** Shown whatever is typed, e.g. "Usługa spoza cennika…" as a way out when nothing fits. */
  always?: boolean;
}

/** Lower case without Polish (and other) accents, so "zab" finds "ząb" and "LECZENIE" finds "leczenie". */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/ł/g, "l")
    .replace(/Ł/g, "L")
    .toLowerCase();
}

function words(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean);
}

/**
 * The options that fit what was typed: every word of it must appear somewhere in the name or the group,
 * in any order ("zab ekstr" finds "Ekstrakcja zęba"). Within a group, options whose name starts with the first
 * word come first; the groups keep their order and stay together, so each heading is shown once.
 */
export function filterOptions<T extends ComboboxOption>(options: readonly T[], query: string): T[] {
  const q = words(query);
  if (q.length === 0) return [...options];
  const groupRank = new Map<string | undefined, number>();
  for (const o of options) if (!groupRank.has(o.group)) groupRank.set(o.group, groupRank.size);
  const hits: { o: T; group: number; first: boolean; i: number }[] = [];
  options.forEach((o, i) => {
    if (o.always) return;
    const name = fold(o.label);
    const hay = `${name} ${fold(o.group ?? "")}`;
    if (q.every((w) => hay.includes(w))) hits.push({ o, group: groupRank.get(o.group)!, first: name.startsWith(q[0]!), i });
  });
  hits.sort((a, b) => a.group - b.group || Number(b.first) - Number(a.first) || a.i - b.i);
  return [...hits.map((h) => h.o), ...options.filter((o) => o.always)];
}

/**
 * Where the typed words are in `label`, as [start, end) ranges for bold text. Accents are ignored as in
 * the search: folding keeps the length of Polish letters, so the ranges fit the original text.
 */
export function matchRanges(label: string, query: string): [number, number][] {
  const name = fold(label);
  if (name.length !== label.length) return [];
  const ranges: [number, number][] = [];
  for (const w of words(query)) {
    const at = name.indexOf(w);
    if (at >= 0) ranges.push([at, at + w.length]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

/** The option highlighted after an arrow key: wraps around at both ends, -1 when the list is empty. */
export function moveActive(active: number, count: number, step: 1 | -1): number {
  if (count === 0) return -1;
  if (active < 0) return step === 1 ? 0 : count - 1;
  return (active + step + count) % count;
}
