// "Scal karty": the dialog that merges two cards of one person, the "Do scalenia" tab with the proposed pairs, the
// card's line with its merges (and "Cofnij scalenie"), and the warning about a card of the same name when a new
// patient is added.
import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Modal } from "@opus-magnum/dentaplus-ui/components/modal";
import { useEffect, useState } from "react";
import { api, type DuplicatePair, type MergeChoiceField, type MergeSide, type PatientMergeEntry, type PatientSummary } from "../lib/api.ts";
import { compareCards, FIELD_LABELS, fieldText, plural, REASON_LABELS, sameName } from "../lib/duplicates.ts";
import { usePatientLookup } from "../lib/patient-lookup.ts";
import { PatientPicker } from "./BookingDialog.tsx";

const dayFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "numeric", month: "short", year: "numeric" });
const day = (iso: string | null) => (iso ? dayFmt.format(new Date(iso)) : "—");

function visitsLine(c: { visits: number; firstVisit: string | null; lastVisit: string | null }) {
  if (!c.visits) return "bez wizyt";
  const span = c.firstVisit === c.lastVisit ? day(c.firstVisit) : `${day(c.firstVisit)} – ${day(c.lastVisit)}`;
  return `${plural(c.visits, "wizyta", "wizyty", "wizyt")} · ${span}`;
}

/**
 * Two cards side by side; reception picks which one stays and, where they differ, whose data wins. Everything else
 * on the other card moves to the one kept, medical notes are joined, and the other card leaves the list.
 */
export function MergeDialog({
  keptId: initialKept,
  otherId: initialOther,
  onClose,
  onMerged,
}: {
  keptId: number;
  otherId: number;
  onClose: () => void;
  /** Done: the id of the card kept. */
  onMerged: (keptId: number) => void;
}) {
  const [ids, setIds] = useState({ kept: initialKept, other: initialOther });
  const [preview, setPreview] = useState<{ kept: MergeSide; other: MergeSide } | null>(null);
  const [take, setTake] = useState<Set<MergeChoiceField>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    setPreview(null);
    setTake(new Set());
    api
      .mergePreview(ids.kept, ids.other)
      .then((p) => current && setPreview(p))
      .catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [ids]);

  const merge = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.mergePatients(ids.kept, ids.other, [...take]);
      onMerged(ids.kept);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const name = (s: MergeSide) => `${s.fields.firstName ?? ""} ${s.fields.lastName ?? ""}`.trim() || "(bez nazwiska)";
  const header = (s: MergeSide, kept: boolean) => (
    <div className={`rounded-md border p-3 text-sm ${kept ? "border-primary bg-primary-soft/40" : "border-border"}`}>
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{kept ? "Zostaje" : "Zostanie dołączona"}</p>
      <p className="font-semibold">{name(s)}</p>
      <p className="tabular-nums">{s.fields.phone ? String(s.fields.phone) : "bez telefonu"}</p>
      <p className="text-xs text-muted-foreground">{visitsLine(s)}</p>
      {s.createdAt && <p className="text-xs text-muted-foreground">Karta założona {day(s.createdAt)}</p>}
      <a className="text-xs text-primary underline-offset-2 hover:underline" href={`/pacjenci/${s.id}`} target="_blank" rel="noreferrer">
        Otwórz kartę
      </a>
    </div>
  );

  const blocked = preview && (preview.kept.mergedIntoId || preview.other.mergedIntoId);
  const { choose, filled } = preview ? compareCards(preview.kept, preview.other) : { choose: [], filled: [] };
  const o = preview?.other;
  const moving = o
    ? [
        o.visits && plural(o.visits, "wizyta", "wizyty", "wizyt"),
        o.dentalEntries && plural(o.dentalEntries, "wpis w diagramie", "wpisy w diagramie", "wpisów w diagramie"),
        o.files && plural(o.files, "plik lub zdjęcie", "pliki lub zdjęcia", "plików lub zdjęć"),
        o.plans && plural(o.plans, "plan leczenia", "plany leczenia", "planów leczenia"),
        o.phoneConsultations && plural(o.phoneConsultations, "porada telefoniczna", "porady telefoniczne", "porad telefonicznych"),
      ].filter(Boolean)
    : [];

  return (
    <Modal title="Scal karty pacjenta" onClose={onClose} wide>
      {!preview && !error && <p className="text-sm text-muted-foreground">Ładowanie…</p>}
      {preview && (
        <div className="space-y-4 text-sm" data-testid="merge-dialog">
          <div className="grid gap-3 sm:grid-cols-2">
            {header(preview.kept, true)}
            {header(preview.other, false)}
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => setIds({ kept: ids.other, other: ids.kept })}
            data-testid="merge-swap"
          >
            ⇄ Zostaw drugą kartę
          </Button>

          {blocked ? (
            <p className="text-destructive">Jedna z tych kart jest już scalona z inną.</p>
          ) : (
            <>
              {choose.length > 0 && (
                <div className="space-y-2">
                  <p className="font-medium">Karty różnią się. Zaznacz, co ma zostać:</p>
                  <table className="w-full table-fixed text-sm">
                    <tbody className="divide-y divide-border">
                      {choose.map((field) => (
                        <tr key={field}>
                          <th scope="row" className="w-32 py-1.5 pr-2 text-left font-normal text-muted-foreground">
                            {FIELD_LABELS[field]}
                          </th>
                          {(["kept", "other"] as const).map((which) => (
                            <td key={which} className="py-1.5 pr-2">
                              <label className="flex items-start gap-2">
                                <input
                                  type="radio"
                                  name={`merge-${field}`}
                                  className="mt-1"
                                  checked={which === "other" ? take.has(field) : !take.has(field)}
                                  onChange={() => {
                                    const next = new Set(take);
                                    if (which === "other") next.add(field);
                                    else next.delete(field);
                                    setTake(next);
                                  }}
                                  data-testid={`merge-${field}-${which}`}
                                />
                                <span className="break-words">{fieldText(field, preview[which].fields[field])}</span>
                              </label>
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {choose.includes("phone") && (
                    <p className="text-xs text-muted-foreground">
                      Drugi numer zostanie zapisany na karcie jako poprzedni i dalej będzie można po nim wyszukać pacjenta.
                    </p>
                  )}
                </div>
              )}
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  {moving.length ? `Na kartę, która zostaje, przejdą: ${moving.join(", ")}.` : "Druga karta nie ma wizyt ani wpisów do przeniesienia."}
                </li>
                {filled.length > 0 && (
                  <li>Puste pola uzupełnią się z drugiej karty: {filled.map((f) => FIELD_LABELS[f].toLowerCase()).join(", ")}.</li>
                )}
                {(preview.kept.hasMedical || preview.other.hasMedical) && (
                  <li>Wywiad medyczny (choroby, leki, alergie) z obu kart zostanie połączony: nic z niego nie zginie.</li>
                )}
                <li>Druga karta zniknie z listy pacjentów. Scalenie można cofnąć na karcie, która zostaje.</li>
              </ul>
            </>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {!blocked && (
              <Button disabled={busy} onClick={() => void merge()} data-testid="merge-confirm">
                Scal karty
              </Button>
            )}
            <Button variant="outline" disabled={busy} onClick={onClose}>
              Anuluj
            </Button>
          </div>
        </div>
      )}
      {!preview && error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </Modal>
  );
}

/** "Scal z inną kartą" on a card: find the other card, then the merge dialog. */
export function MergeWithPicker({ patientId, onClose, onMerged }: { patientId: number; onClose: () => void; onMerged: (keptId: number) => void }) {
  const [otherId, setOtherId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (otherId) return <MergeDialog keptId={patientId} otherId={otherId} onClose={onClose} onMerged={onMerged} />;
  return (
    <Modal title="Scal z inną kartą" onClose={onClose}>
      <div className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Znajdź drugą kartę tego samego pacjenta (np. założoną pod starym numerem telefonu). Przed scaleniem zobaczysz obie karty obok siebie.
        </p>
        <PatientPicker
          patient={null}
          label="Druga karta"
          onPick={(p) => {
            if (!p) return;
            if (p.id === patientId) return setError("To ta sama karta.");
            setOtherId(p.id);
          }}
        />
        {error && <p className="text-destructive">{error}</p>}
      </div>
    </Modal>
  );
}

/** The card's merges that can still be undone: "Scalono z kartą …" with "Cofnij scalenie". */
export function MergedCards({ merges, canUndo, onUndone }: { merges: PatientMergeEntry[]; canUndo: boolean; onUndone: () => void }) {
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!merges.length) return null;
  const undo = async (m: PatientMergeEntry) => {
    if (!window.confirm(`Cofnąć scalenie z kartą „${m.mergedName}”? Jej wizyty i dane wrócą na tamtą kartę.`)) return;
    setBusy(m.id);
    setError(null);
    try {
      await api.undoMerge(m.id);
      onUndone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-sm" data-testid="merged-cards">
      {merges.map((m) => (
        <div key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="flex-1">
            {/* No link: that card opens this one now. */}
            Scalono z kartą <span className="font-medium">{m.mergedName}</span>
            {m.mergedPhone && <span className="tabular-nums"> ({m.mergedPhone})</span>} · {day(m.mergedAt)}
            {m.mergedByName && ` · ${m.mergedByName}`}
          </span>
          {canUndo && (
            <Button size="sm" variant="outline" disabled={busy === m.id} onClick={() => void undo(m)} data-testid="undo-merge">
              Cofnij scalenie
            </Button>
          )}
        </div>
      ))}
      {error && <p className="text-destructive">{error}</p>}
    </div>
  );
}

const PAGE_SIZE = 25;

/** "Do scalenia": the proposed pairs, each with "Porównaj i scal" and "To różne osoby". */
export function DuplicatePairs({ onOpenCard, onChanged }: { onOpenCard: (id: number) => void; onChanged: () => void }) {
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ items: DuplicatePair[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [merging, setMerging] = useState<DuplicatePair | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    api
      .duplicatePairs(page, PAGE_SIZE)
      .then((r) => {
        if (!current) return;
        setResult(r);
        setError(null);
      })
      .catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [page, reload]);

  const changed = () => {
    setReload((r) => r + 1);
    onChanged();
  };
  const dismiss = async (p: DuplicatePair) => {
    const key = `${p.keep.id}-${p.other.id}`;
    setBusy(key);
    try {
      await api.dismissDuplicate(p.keep.id, p.other.id);
      changed();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const total = result?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const person = (c: DuplicatePair["keep"]) => (
    <button
      type="button"
      className="block w-full text-left hover:underline"
      onClick={() => onOpenCard(c.id)}
      data-testid="pair-card"
    >
      <span className="font-medium">
        {c.lastName} {c.firstName}
      </span>
      <span className="ml-2 tabular-nums text-muted-foreground">{c.phone ?? "bez telefonu"}</span>
      <span className="block text-xs text-muted-foreground">{visitsLine(c)}</span>
    </button>
  );

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Karty, które wyglądają na tego samego pacjenta, np. drugą kartę założoną po zmianie numeru telefonu. Nic nie scala się samo:
        porównaj karty i scal je albo oznacz jako różne osoby. Wspólny numer telefonu w rodzinie nie jest tu brany pod uwagę.
      </p>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="overflow-hidden rounded-lg border border-border bg-surface">
        <ul className="divide-y divide-border text-sm" data-testid="duplicate-pairs">
          {result?.items.map((p) => {
            const key = `${p.keep.id}-${p.other.id}`;
            return (
              <li key={key} className="space-y-2 px-4 py-3" data-reason={p.reason}>
                <p className={`text-xs ${p.reason === "name" ? "text-muted-foreground" : "text-amber-700 dark:text-amber-400"}`}>
                  {p.reason === "name" ? "Do sprawdzenia" : "Prawie pewne"}: {REASON_LABELS[p.reason]}
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {person(p.keep)}
                  {person(p.other)}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => setMerging(p)} data-testid="pair-merge">
                    Porównaj i scal
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy === key} onClick={() => void dismiss(p)} data-testid="pair-dismiss">
                    To różne osoby
                  </Button>
                </div>
              </li>
            );
          })}
          {result && result.items.length === 0 && <li className="px-3 py-6 text-center text-muted-foreground">Brak kart do scalenia.</li>}
          {!result && !error && <li className="px-3 py-6 text-center text-muted-foreground">Ładowanie…</li>}
        </ul>
      </div>
      <nav className="flex flex-wrap items-center justify-between gap-2 text-sm" aria-label="Strony listy do scalenia">
        <span className="text-muted-foreground">{plural(total, "para kart", "pary kart", "par kart")}</span>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            ← Poprzednia
          </Button>
          <span className="tabular-nums">
            Strona {page} z {pages}
          </span>
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Następna →
          </Button>
        </div>
      </nav>
      {merging && (
        <MergeDialog
          keptId={merging.keep.id}
          otherId={merging.other.id}
          onClose={() => setMerging(null)}
          onMerged={() => {
            setMerging(null);
            changed();
          }}
        />
      )}
    </div>
  );
}

/**
 * Under the name of a new patient: cards that already exist with the same first name and surname, so a second card
 * is not set up by mistake. `onPick` takes one of them instead (the booking form); without it they only open.
 */
export function SameNameCards({
  firstName,
  lastName,
  onPick,
}: {
  firstName: string;
  lastName: string;
  onPick?: (p: PatientSummary) => void;
}) {
  const ready = firstName.trim().length >= 2 && lastName.trim().length >= 2;
  const { answer, stale } = usePatientLookup(ready ? `${lastName.trim()} ${firstName.trim()}` : "");
  const hits = !stale ? (answer?.rows ?? []).filter((p) => sameName(p, { firstName, lastName })) : [];
  if (!ready || !hits.length) return null;
  return (
    <div
      className="col-span-full space-y-1 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm dark:border-amber-800 dark:bg-amber-950/30"
      data-testid="same-name-cards"
    >
      <p className="font-medium">Jest już karta o tym imieniu i nazwisku. Czy to ten pacjent?</p>
      <ul className="space-y-1">
        {hits.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-x-2">
            <span>
              {p.lastName} {p.firstName}
              <span className="ml-2 tabular-nums text-muted-foreground">{p.phone ?? "bez telefonu"}</span>
              <span className="ml-2 text-xs text-muted-foreground">
                {p.lastVisit ? `ostatnia wizyta ${day(p.lastVisit)}` : "bez wcześniejszych wizyt"}
              </span>
            </span>
            {onPick ? (
              <Button type="button" size="sm" variant="link" className="h-auto px-0" onClick={() => onPick(p)} data-testid="same-name-pick">
                To ten pacjent
              </Button>
            ) : (
              <a className="text-primary underline-offset-2 hover:underline" href={`/pacjenci/${p.id}`} target="_blank" rel="noreferrer">
                Otwórz kartę
              </a>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">Jeśli pacjent zmienił numer, popraw go na istniejącej karcie zamiast zakładać nową.</p>
    </div>
  );
}
