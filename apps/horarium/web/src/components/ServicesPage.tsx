import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input, Label } from "@opus-magnum/dentaplus-ui/components/field";
import { Modal } from "@opus-magnum/dentaplus-ui/components/modal";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { api, type Service, type ServiceInput } from "../lib/api.ts";
import { useLoad, useSubmit } from "../lib/useAsync.ts";

const EMPTY: ServiceInput = {
  category: "",
  name: "",
  description: null,
  durationMinutes: 30,
  priceMin: null,
  priceMax: null,
  priceNote: null,
  showOnline: true,
  sortOrder: 0,
  active: true,
  priced: true,
};

export function formatPrice(s: Pick<Service, "priceMin" | "priceMax" | "priceNote"> & { priced?: boolean }): string {
  if (s.priced === false) return "etap leczenia, bez ceny";
  const zl = (n: number) => `${n.toLocaleString("pl-PL")} zł`;
  const { priceMin: min, priceMax: max } = s;
  const text =
    min === null ? (max === null ? "—" : `do ${zl(max)}`) : max === null || max === min ? zl(min) : `${zl(min)}–${zl(max)}`;
  return s.priceNote ? `${text} ${s.priceNote}` : text;
}

function statusLabel(s: Service): string {
  if (!s.active) return "wyłączona";
  if (!s.priced) return "tylko terminarz";
  return s.showOnline ? "na stronie" : "tylko recepcja";
}

/** What the dialog is for. */
type Editing = { kind: "new" } | { kind: "edit"; service: Service };

export function ServicesPage() {
  const { load, data, reload } = useLoad(api.allServices);
  const services = useMemo(() => data ?? [], [data]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [filter, setFilter] = useState("");
  const [showInactive, setShowInactive] = useState(false);

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    // Not Map.groupBy: the clinic's iPads may run a Safari older than it.
    const map = new Map<string, Service[]>();
    for (const s of services) {
      if ((showInactive || s.active) && `${s.category} ${s.name}`.toLowerCase().includes(q)) map.set(s.category, [...(map.get(s.category) ?? []), s]);
    }
    return [...map];
  }, [services, filter, showInactive]);

  const categories = useMemo(() => [...new Set(services.map((s) => s.category))].sort(), [services]);

  return (
    <div className="relative min-h-0 flex-1 overflow-auto p-3 sm:p-4 lg:px-6 lg:py-5">
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold tracking-tight">Usługi i cennik</h1>
          <div className="w-full sm:w-60">
            <Input
              className="h-8"
              placeholder="Szukaj usługi"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label="Szukaj usługi"
            />
          </div>
          <label className="flex items-center gap-1 text-xs text-muted-foreground">
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
            Pokaż wyłączone
          </label>
          <Button className="ml-auto" size="sm" onClick={() => setEditing({ kind: "new" })}>
            + Dodaj usługę
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Ta lista zasila terminarz, bota i cennik na stronie kliniki. Usługi bez „Na stronie” widzi tylko recepcja. Etapy leczenia
          (np. przymiarka protezy, usunięcie szwów) można umawiać w terminarzu, ale nie mają ceny i nie trafiają do cennika.
        </p>
        {load.status === "failed" && <p className="text-sm text-destructive">{load.error}</p>}

        {groups.map(([category, list]) => (
          <section key={category} className="overflow-hidden rounded-lg border border-border bg-surface">
            <h2 className="border-b border-border bg-muted px-4 py-2 text-[13px] font-semibold text-foreground">
              {category}
            </h2>
            <table className="w-full text-sm">
              <thead className="sr-only">
                <tr>
                  <th>Usługa</th>
                  <th>Czas</th>
                  <th>Cena</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((s) => (
                  <tr key={s.id} className={`border-b border-border last:border-0 ${s.active ? "" : "opacity-50"}`}>
                    <td className="px-4 py-2.5">
                      <div className="font-medium">{s.name}</div>
                      {s.description && <div className="text-xs text-muted-foreground">{s.description}</div>}
                      {/* Phones: time, price and status folded under the name. */}
                      <div className="text-xs text-muted-foreground sm:hidden">
                        {s.durationMinutes} min · <span className="text-foreground">{formatPrice(s)}</span>
                        {" · "}
                        {statusLabel(s)}
                      </div>
                    </td>
                    <td className="hidden w-24 px-4 py-2.5 whitespace-nowrap text-muted-foreground sm:table-cell">{s.durationMinutes} min</td>
                    <td className="hidden w-48 px-4 py-2.5 sm:table-cell">{formatPrice(s)}</td>
                    <td className="hidden w-36 px-4 py-2.5 text-xs text-muted-foreground md:table-cell">
                      {statusLabel(s)}
                    </td>
                    <td className="w-20 px-2 py-2 text-right sm:px-3">
                      <Button variant="ghost" size="sm" onClick={() => setEditing({ kind: "edit", service: s })}>
                        Edytuj
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
        {load.status === "ready" && !groups.length && <p className="text-sm text-muted-foreground">Brak usług.</p>}
      </div>

      {editing && (
        <ServiceForm
          editing={editing}
          categories={categories}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function numberOrNull(text: string): number | null {
  const t = text.replace(",", ".").trim();
  return t === "" ? null : Number(t);
}

function Field({ id, label, className = "", children }: { id: string; label: string; className?: string; children: ReactNode }) {
  return (
    <div className={`space-y-1 ${className}`}>
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

function ServiceForm({
  editing,
  categories,
  onClose,
  onSaved,
}: {
  editing: Editing;
  categories: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const start = editing.kind === "edit" ? editing.service : EMPTY;
  const [form, setForm] = useState({
    ...start,
    priceMin: start.priceMin?.toString() ?? "",
    priceMax: start.priceMax?.toString() ?? "",
    description: start.description ?? "",
    priceNote: start.priceNote ?? "",
  });
  const { state, run, fail } = useSubmit();
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm({ ...form, [key]: value });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const priceMin = numberOrNull(form.priceMin);
    const priceMax = numberOrNull(form.priceMax);
    if (Number.isNaN(priceMin) || Number.isNaN(priceMax)) return fail("Cena musi być liczbą.");
    const common = {
      category: form.category.trim(),
      name: form.name.trim(),
      description: form.description.trim() || null,
      durationMinutes: form.durationMinutes,
      sortOrder: form.sortOrder,
      active: form.active,
    };
    const body: ServiceInput = form.priced
      ? { ...common, priced: true, priceMin, priceMax: priceMax ?? priceMin, priceNote: form.priceNote.trim() || null, showOnline: form.showOnline }
      : { ...common, priced: false, priceMin: null, priceMax: null, priceNote: null, showOnline: false };
    void run(async () => {
      if (editing.kind === "edit") await api.updateService(editing.service.id, body);
      else await api.createService(body);
      onSaved();
    });
  };

  return (
    <Modal title={editing.kind === "edit" ? "Edytuj usługę" : "Nowa usługa"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <div className="grid grid-cols-[1fr_6rem] gap-3 sm:grid-cols-2">
          <Field id="s-cat" label="Kategoria">
            <Input id="s-cat" list="s-cats" value={form.category} onChange={(e) => set("category", e.target.value)} required />
            <datalist id="s-cats">
              {categories.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </Field>
          <Field id="s-dur" label="Czas (min)">
            <Input
              id="s-dur"
              type="number"
              min={5}
              max={480}
              step={5}
              value={form.durationMinutes}
              onChange={(e) => set("durationMinutes", Number(e.target.value))}
              required
            />
          </Field>
        </div>
        <Field id="s-name" label="Nazwa">
          <Input id="s-name" value={form.name} onChange={(e) => set("name", e.target.value)} required />
        </Field>
        <Field id="s-desc" label="Opis na stronę (opcjonalnie)">
          <Input id="s-desc" value={form.description} onChange={(e) => set("description", e.target.value)} />
        </Field>
        <label className="flex items-start gap-2 rounded-md border border-border p-2 text-sm">
          <input type="checkbox" className="mt-0.5" checked={!form.priced} onChange={(e) => set("priced", !e.target.checked)} />
          <span>
            Etap leczenia, poza cennikiem
            <span className="block text-xs text-muted-foreground">
              Np. wzorniki zwarciowe, przymiarka protezy, usunięcie szwów. Umawia się go w terminarzu jak usługę, ale nie ma ceny,
              nie ma go na stronie kliniki i nie dolicza się go przy zamykaniu wizyty.
            </span>
          </span>
        </label>
        {form.priced && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Field id="s-pmin" label="Cena od (zł)">
            <Input id="s-pmin" inputMode="decimal" value={form.priceMin} onChange={(e) => set("priceMin", e.target.value)} />
          </Field>
          <Field id="s-pmax" label="Cena do (zł)">
            <Input
              id="s-pmax"
              inputMode="decimal"
              placeholder="jak „od”"
              value={form.priceMax}
              onChange={(e) => set("priceMax", e.target.value)}
            />
          </Field>
          <Field id="s-pnote" label="Dopisek" className="col-span-2  sm:col-span-1">
            <Input id="s-pnote" placeholder="np. za ząb" value={form.priceNote} onChange={(e) => set("priceNote", e.target.value)} />
          </Field>
        </div>
        )}
        <div className="flex flex-wrap items-center gap-4 text-sm">
          {form.priced && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={form.showOnline} onChange={(e) => set("showOnline", e.target.checked)} />
              Na stronie kliniki
            </label>
          )}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={form.active} onChange={(e) => set("active", e.target.checked)} />
            Aktywna
          </label>
          <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
            Kolejność
            <span className="w-16">
              <Input
                type="number"
                className="h-7"
                value={form.sortOrder}
                onChange={(e) => set("sortOrder", Number(e.target.value))}
              />
            </span>
          </label>
        </div>
        {state.status === "failed" && (
          <p role="alert" className="text-sm text-destructive">
            {state.error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button type="submit" disabled={state.status === "saving"}>
            {state.status === "saving" ? "Zapisywanie…" : "Zapisz"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
