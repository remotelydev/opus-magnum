// Test helper: copies of an export record that each differ from it in one place.

/** Every value inside the record, at any depth, once replaced by each near miss and once left out. */
export function* oneChangeEach<T extends object>(record: T): Generator<{ change: string; record: T }> {
  const paths: string[][] = [];
  const walk = (value: unknown, path: string[]) => {
    if (path.length) paths.push(path);
    if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, [...path, k]);
  };
  walk(record, []);
  for (const path of paths) {
    if (path.join() === "id") continue; // another id is another record
    const key = path.at(-1)!;
    const parentOf = (r: unknown) => path.slice(0, -1).reduce((o, k) => (o as Record<string, unknown>)[k], r) as Record<string, unknown>;
    const old = parentOf(record)[key];
    const near: unknown[] = [null, "", " ", false, 0, [], {}, { extra: null }];
    if (typeof old === "string") near.push(`${old} `, ` ${old}`, `${old}\u00a0`, old.toUpperCase(), Number(old) || 1, { value: old });
    if (typeof old === "number") near.push(String(old), old + 1, old + 0.01);
    if (typeof old === "boolean") near.push(!old, String(old));
    for (const value of [...near, undefined]) {
      const copy = structuredClone(record);
      if (value === undefined && !Array.isArray(parentOf(copy))) delete parentOf(copy)[key];
      else parentOf(copy)[key] = value ?? null;
      if (JSON.stringify(copy) !== JSON.stringify(record)) yield { change: `${path.join(".")} = ${JSON.stringify(value)}`, record: copy };
    }
  }
}
