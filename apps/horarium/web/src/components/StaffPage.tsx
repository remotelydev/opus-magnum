import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input, Label, Select } from "@opus-magnum/dentaplus-ui/components/field";
import { Modal } from "@opus-magnum/dentaplus-ui/components/modal";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { api, type Site, type Staff, type StaffInput } from "../lib/api.ts";
import { staffColor } from "../lib/columns.ts";

/** Quick picks for a column colour; any other colour can be chosen in the picker next to them. */
const SWATCHES = ["#5b9bd5", "#5fc4ad", "#3a9ea5", "#b18cd9", "#7f95e0", "#5fb88a", "#e89ab5", "#c08a3e", "#e57373", "#e3b341", "#8bc34a", "#9c6b8e"];

const EMPTY: StaffInput = {
  name: "",
  kind: "person",
  title: null,
  phone: null,
  email: null,
  active: true,
  sortOrder: 0,
  color: null,
  sites: [],
};

/** Settings → staff: everyone who can have a column in the calendar. */
export function StaffPage({ onOpenSchedule }: { onOpenSchedule: (staffId: number) => void }) {
  const [staff, setStaff] = useState<Staff[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [filter, setFilter] = useState("");
  const [site, setSite] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<Staff | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    Promise.all([api.staff(), api.sites()])
      .then(([st, si]) => {
        setStaff(st);
        setSites(si);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const siteName = useMemo(() => new Map(sites.map((s) => [s.id, s.name])), [sites]);
  const list = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return staff.filter(
      (s) =>
        (showInactive || s.active) &&
        (!site || s.sites.includes(site)) &&
        (!q || `${s.name} ${s.title ?? ""}`.toLowerCase().includes(q)),
    );
  }, [staff, filter, site, showInactive]);

  return (
    <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-4 lg:px-6 lg:py-5">
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold tracking-tight">Pracownicy</h1>
          <div className="w-full sm:w-56">
            <Input
              className="h-8"
              placeholder="Szukaj pracownika"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label="Szukaj pracownika"
            />
          </div>
          <div className="w-full sm:w-48">
            <Select className="h-8" value={site} onChange={(e) => setSite(e.target.value)} aria-label="Placówka">
              <option value="">Wszystkie placówki</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </div>
          <label className="flex items-center gap-1 text-xs text-muted-foreground">
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
            Pokaż nieaktywnych
          </label>
          <Button className="ml-auto" size="sm" onClick={() => setEditing("new")}>
            + Dodaj pracownika
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Każda aktywna osoba lub kalendarz (np. Higienizacja) ma własną kolumnę w terminarzu swoich placówek. Jedna
          osoba może pracować w obu placówkach, bez dublowania wpisu.
        </p>
        {error && <p className="text-sm text-destructive">{error}</p>}

        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          <table className="w-full text-sm">
            <thead className="border-b border-border bg-muted text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-medium">Imię i nazwisko</th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Placówki</th>
                <th className="hidden px-4 py-2.5 font-medium md:table-cell">Kontakt</th>
                <th className="hidden px-4 py-2.5 font-medium lg:table-cell">Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id} className={`border-b border-border last:border-0 ${s.active ? "" : "opacity-50"}`}>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2 font-medium">
                      <span className="size-3 shrink-0 rounded-sm" style={{ background: staffColor(s) }} aria-hidden="true" />
                      {s.name}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {s.kind === "calendar" ? "kalendarz (nie osoba)" : s.title || "—"}
                      {s.specialties && ` · ${s.specialties}`}
                      {s.botOffers && s.botSpecialistOnly && " · bot: tylko wizyty specjalistyczne"}
                    </div>
                    {/* Phones: the columns hidden on the right, folded under the name. */}
                    <div className="text-xs text-muted-foreground sm:hidden">
                      {s.sites.map((id) => siteName.get(id) ?? id).join(", ")}
                      {!s.active && " · nieaktywny"}
                    </div>
                  </td>
                  <td className="hidden px-4 py-2.5 text-muted-foreground sm:table-cell">
                    {s.sites.map((id) => siteName.get(id) ?? id).join(", ")}
                  </td>
                  <td className="hidden px-4 py-2.5 text-xs text-muted-foreground md:table-cell">
                    {s.phone && <div>{s.phone}</div>}
                    {s.email && <div>{s.email}</div>}
                    {!s.phone && !s.email && "—"}
                  </td>
                  <td className="hidden w-28 px-4 py-2.5 text-xs text-muted-foreground lg:table-cell">{s.active ? "aktywny" : "nieaktywny"}</td>
                  <td className="px-2 py-2 text-right whitespace-nowrap sm:w-44 sm:px-3">
                    <Button variant="ghost" size="sm" onClick={() => onOpenSchedule(s.id)}>
                      Grafik
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setEditing(s)}>
                      Edytuj
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!list.length && <p className="p-3 text-sm text-muted-foreground">Brak pracowników.</p>}
        </div>
      </div>

      {editing && (
        <StaffForm
          member={editing === "new" ? null : editing}
          sites={sites}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function StaffForm({
  member,
  sites,
  onClose,
  onSaved,
}: {
  member: Staff | null;
  sites: Site[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const start = member ?? EMPTY;
  const [form, setForm] = useState({
    ...start,
    title: start.title ?? "",
    phone: start.phone ?? "",
    email: start.email ?? "",
    botOffers: start.botOffers ?? false,
    specialties: start.specialties ?? "",
    botSpecialistOnly: start.botSpecialistOnly ?? false,
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm({ ...form, [key]: value });
  const toggleSite = (id: string) =>
    set("sites", form.sites.includes(id) ? form.sites.filter((s) => s !== id) : [...form.sites, id]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.sites.length) return setError("Wybierz co najmniej jedną placówkę.");
    const body: Partial<StaffInput> = {
      name: form.name.trim(),
      kind: form.kind,
      title: form.title.trim() || null,
      phone: form.phone.trim() || null,
      email: form.email.trim() || null,
      active: form.active,
      sortOrder: form.sortOrder,
      sites: form.sites,
      botOffers: form.botOffers,
      specialties: form.specialties.trim() || null,
      botSpecialistOnly: form.botSpecialistOnly,
      ...(form.color ? { color: form.color } : {}),
    };
    setBusy(true);
    setError(null);
    try {
      if (member) await api.updateStaff(member.id, body);
      else await api.createStaff(body);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal title={member ? "Edytuj pracownika" : "Nowy pracownik"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <div className="space-y-1">
          <Label htmlFor="st-name">Imię i nazwisko (tak, jak w terminarzu)</Label>
          <Input id="st-name" value={form.name} onChange={(e) => set("name", e.target.value)} required autoFocus />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="st-kind">Rodzaj</Label>
            <Select id="st-kind" value={form.kind} onChange={(e) => set("kind", e.target.value as StaffInput["kind"])}>
              <option value="person">Osoba</option>
              <option value="calendar">Kalendarz (np. Higienizacja)</option>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="st-title">Stanowisko</Label>
            <Input
              id="st-title"
              placeholder="np. lekarz dentysta"
              value={form.title}
              onChange={(e) => set("title", e.target.value)}
            />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="st-phone">Telefon</Label>
            <Input id="st-phone" type="tel" value={form.phone} onChange={(e) => set("phone", e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="st-email">E-mail</Label>
            <Input id="st-email" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} />
          </div>
        </div>
        {form.kind === "person" && (
          <div className="space-y-1">
            <Label htmlFor="st-specialties">Specjalizacje (mówi o nich Recepcja AI)</Label>
            <Input
              id="st-specialties"
              placeholder="np. implantologia, protetyka"
              value={form.specialties}
              onChange={(e) => set("specialties", e.target.value)}
              maxLength={200}
            />
          </div>
        )}
        <fieldset className="space-y-1">
          <legend className="text-xs font-medium text-muted-foreground">Placówki</legend>
          <div className="flex gap-4 text-sm">
            {sites.map((s) => (
              <label key={s.id} className="flex items-center gap-2">
                <input type="checkbox" checked={form.sites.includes(s.id)} onChange={() => toggleSite(s.id)} />
                {s.name}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="space-y-1">
          <legend className="text-xs font-medium text-muted-foreground">Kolor w terminarzu</legend>
          <div className="flex flex-wrap items-center gap-1.5">
            {SWATCHES.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => set("color", c)}
                aria-label={`Kolor ${c}`}
                aria-pressed={form.color === c}
                className={`size-6 rounded-md pointer-coarse:size-8 ${form.color === c ? "ring-2 ring-ring ring-offset-2 ring-offset-surface" : ""}`}
                style={{ background: c }}
              />
            ))}
            <input
              type="color"
              value={form.color ?? (member ? staffColor(member) : SWATCHES[0])}
              onChange={(e) => set("color", e.target.value)}
              aria-label="Inny kolor"
              title="Inny kolor"
              className="h-6 w-8 cursor-pointer rounded border border-input bg-surface pointer-coarse:h-8"
            />
            {!member && !form.color && <span className="text-xs text-muted-foreground">bez wyboru: kolejny z palety</span>}
          </div>
        </fieldset>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={form.active} onChange={(e) => set("active", e.target.checked)} />
            Aktywny (widoczny w terminarzu)
          </label>
          <label className="flex items-center gap-2" title="Recepcja AI może proponować dzwoniącym wolne terminy tej osoby (lekarz albo higienizacja)">
            <input type="checkbox" checked={form.botOffers} onChange={(e) => set("botOffers", e.target.checked)} data-testid="staff-bot-offers" />
            Bot proponuje terminy
          </label>
          {form.kind === "person" && form.botOffers && (
            <label className="flex items-center gap-2" title="Recepcja AI nie zapisuje do tej osoby zwykłych wizyt (przegląd, plomba), tylko wizyty z jej specjalizacji">
              <input
                type="checkbox"
                checked={form.botSpecialistOnly}
                onChange={(e) => set("botSpecialistOnly", e.target.checked)}
                data-testid="staff-bot-specialist-only"
              />
              Tylko wizyty specjalistyczne
            </label>
          )}
          <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
            Kolejność kolumn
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
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Zapisywanie…" : "Zapisz"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
