import { SEGMENTED, segment } from "@opus-magnum/dentaplus-ui/components/segmented";
import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { StatusBadge } from "@opus-magnum/dentaplus-ui/components/status";
import { Input, Label } from "@opus-magnum/dentaplus-ui/components/field";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, ApiError, type Appointment, type Patient, type PatientCardDetails, type PatientCounts, type PatientListView, type PatientPage, type Service, type Site, type Staff } from "../lib/api.ts";
import { ALL_SITES } from "../lib/sites.ts";
import { formatMinutes, toClinicTime, todayInClinic } from "../lib/time.ts";
import { BookingDialog } from "./BookingDialog.tsx";
import { AttentionEditor, AttentionSymbol } from "./AttentionMark.tsx";
import { Attachments } from "./CardExtras.tsx";
import { DentalChart } from "./DentalChart.tsx";
import { MedicalPanel } from "./MedicalPanel.tsx";
import { PatientHistory } from "./PatientHistory.tsx";
import { PatientNote } from "./PatientNote.tsx";
import { PatientPrint } from "./PatientPrint.tsx";
import { PhoneConsultationForm, PhoneConsultationItem } from "./PhoneConsultations.tsx";
import { CalendarNoteItem } from "./CalendarNoteItem.tsx";
import { VisitHistory } from "./VisitHistory.tsx";
import { splitVisits } from "../lib/visits.ts";
import { SmsLog } from "./SmsLog.tsx";
import { TreatmentPlansTab } from "./TreatmentPlans.tsx";
import { formatAddress } from "../lib/patient-print.ts";
import { usePageTitle } from "../lib/usePageTitle.ts";
import { MissingPage } from "./MissingPage.tsx";
import { suspectLabel } from "../lib/suspect.ts";
import { DuplicatePairs, MergedCards, MergeWithPicker, SameNameCards } from "./PatientMerge.tsx";

type PatientCard = Patient & PatientCardDetails & { appointments: Appointment[] };

interface Props {
  sites: Site[];
  staff: Staff[];
  services: Service[];
  /** The clinic picked in the calendar (or ALL_SITES): "Umów wizytę" books there, or asks when both. */
  site: string;
  canEdit: boolean;
  /** "Umów wizytę" on the card: reception, admins and doctors (who do not edit the card itself). */
  canBook?: boolean;
  canSeeHistory: boolean;
  /** Logins with hidden reports set where a patient came from (for "Pochodzenie klientów"). */
  canSetOrigin?: boolean;
  /** The logged-in person, named on the printed card. */
  userName?: string;
  /** The logged-in person's id: they add files to the card and may delete the ones they added. */
  userId?: number;
  /** Admins may delete any file added to a card. */
  isAdmin?: boolean;
  /** Doctors, hygienists and admins mark teeth on the dental chart. */
  canChart?: boolean;
  /** Jump to the calendar on the day and site of a visit, with that visit open. */
  onOpenDay: (site: string, date: string, appointmentId: number) => void;
  /** What the address shows: the list (null), a new patient's form, or a card. */
  selected: number | "new" | null;
  /** Opens a card or the new patient form (replace: swap the address instead of adding a step to "back"). */
  onSelect: (selected: number | "new", options?: { replace?: boolean }) => void;
  /** Which tab of the card is shown ("plan" from the "Plany leczenia" list, or /pacjenci/123/plan). */
  initialTab?: CardTab;
  /** The user switched the card's tab: the address follows. */
  onTab?: (tab: CardTab) => void;
  /** Doctors, hygienists and admins write and tick off treatment plans. */
  canPlan?: boolean;
  /** The logged-in doctor's staff card: a new plan is led by them. */
  myStaffId?: number | null;
  /** "Powróć": back where the card was opened from (calendar, treatment plans, the list…), else the list. */
  onBack: () => void;
  backLabel: string;
}

type CardTab = "card" | "plan";

const dateFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const formatDate = (iso: string) => dateFmt.format(new Date(`${iso.slice(0, 10)}T12:00:00Z`));
// The short month of May is "maj", which reads wrong in a date ("23 maj"): the card's header spells the month out.
const longDateFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });
const formatLongDate = (iso: string) => longDateFmt.format(new Date(`${iso.slice(0, 10)}T12:00:00Z`));

const PAGE_SIZE = 25;

const LIST_TABS: { view: PatientListView; label: string }[] = [
  { view: "all", label: "Pacjenci" },
  { view: "suspect", label: "Do archiwizacji" },
  { view: "archived", label: "Zarchiwizowani" },
  // Reception, hygienists and admins: the pairs of cards that look like one person ("Scal karty").
  { view: "duplicates", label: "Do scalenia" },
];

export function PatientsPage({
  sites,
  staff,
  services,
  site,
  canEdit,
  canBook = canEdit,
  canSeeHistory,
  canSetOrigin = false,
  userName = "",
  userId,
  isAdmin = false,
  canChart = false,
  onOpenDay,
  selected,
  onSelect,
  initialTab = "card",
  onTab,
  canPlan = false,
  myStaffId = null,
  onBack,
  backLabel,
}: Props) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<PatientPage | null>(null);
  const [counts, setCounts] = useState<PatientCounts | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [view, setView] = useState<PatientListView>("all");
  const [busy, setBusy] = useState<number | null>(null);

  // "Archiwizuj" / "Przywróć" on a row of the two extra tabs (admins); the list and the tab counts reload.
  const toggleArchive = async (id: number, archive: boolean) => {
    setBusy(id);
    try {
      await (archive ? api.archivePatient(id) : api.restorePatient(id));
      setReloadKey((k) => k + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  // Typing narrows the list after a short pause and starts again from page 1.
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(q.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);

  // A card opened straight away (from a visit or a link) does not load the list nobody sees. Once shown, the list
  // stays and follows changes made on a card, so coming back to it shows it at once.
  const [listShown, setListShown] = useState(selected === null);
  if (selected === null && !listShown) setListShown(true);

  useEffect(() => {
    if (!listShown || view === "duplicates") return;
    let current = true;
    setLoading(true);
    api
      .listPatients(query, page, PAGE_SIZE, view)
      .then((r) => {
        if (!current) return;
        setResult(r);
        setError(null);
      })
      .catch((e: Error) => current && setError(e.message))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [listShown, query, page, view, reloadKey]);

  // The numbers on the tabs: the same for every search and page, and slower than the list, so they come on their own.
  // If they fail, the tabs simply go without (the list reports its own errors).
  useEffect(() => {
    if (!listShown) return;
    let current = true;
    api
      .patientCounts()
      .then((c) => current && setCounts(c))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [listShown, view, reloadKey]);

  // The list and the card share one scroll area: a card opens at its top, and the list comes back where it was.
  const scroller = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const openCard = (id: number | "new") => {
    listScroll.current = scroller.current?.scrollTop ?? 0;
    onSelect(id);
  };
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = selected === null ? listScroll.current : 0;
  }, [selected]);

  if (selected !== null) {
    return (
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto p-3 sm:p-4 lg:px-6 lg:py-5">
        <div className="mx-auto mb-4 max-w-6xl">
          {/* "Powróć": back where the card was opened from (calendar, treatment plans…), else the patient list. */}
          <Button size="sm" variant="outline" onClick={onBack} data-testid="card-back">
            ← {backLabel}
          </Button>
        </div>
        {selected === "new" ? (
          <PatientForm
            onCancel={onBack}
            onSaved={(id) => {
              setReloadKey((k) => k + 1);
              onSelect(id, { replace: true });
            }}
          />
        ) : (
          <PatientCardView
            key={selected}
            id={selected}
            sites={sites}
            staff={staff}
            services={services}
            site={site}
            canEdit={canEdit}
            canBook={canBook}
            canSeeHistory={canSeeHistory}
            canSetOrigin={canSetOrigin}
            userName={userName}
            userId={userId}
            isAdmin={isAdmin}
            canChart={canChart}
            onOpenDay={onOpenDay}
            initialTab={initialTab}
            onTab={onTab}
            onList={onBack}
            onOpenCard={(other) => onSelect(other, { replace: true })}
            canPlan={canPlan}
            myStaffId={myStaffId}
            onChanged={() => setReloadKey((k) => k + 1)}
          />
        )}
      </div>
    );
  }

  const total = result?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const from = total ? (page - 1) * PAGE_SIZE + 1 : 0;
  const to = Math.min(page * PAGE_SIZE, total);

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-auto p-3 sm:p-4 lg:px-6 lg:py-5">
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-1 basis-64 space-y-1">
            <Label htmlFor="patient-search">Szukaj pacjenta</Label>
            <Input
              id="patient-search"
              type="search"
              placeholder="Nazwisko, imię albo numer telefonu"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              autoFocus
              autoComplete="off"
            />
          </div>
          {canEdit && (
            <Button variant="outline" onClick={() => openCard("new")}>
              + Nowy pacjent
            </Button>
          )}
        </div>

        <div className={SEGMENTED} role="tablist" aria-label="Lista pacjentów">
          {LIST_TABS.filter((t) => t.view !== "duplicates" || canEdit).map((t) => {
            return (
              <button
                key={t.view}
                role="tab"
                aria-selected={view === t.view}
                data-testid={`patients-tab-${t.view}`}
                onClick={() => {
                  setView(t.view);
                  setPage(1);
                }}
                className={segment(view === t.view)}
              >
                {t.label}
                {/* Keeps its room while the number is on its way, so the tabs do not move. */}
                {t.view !== "all" && <span className="min-w-[6ch] text-left tabular-nums">{counts && ` (${counts[t.view]})`}</span>}
              </button>
            );
          })}
        </div>
        {view === "suspect" && (
          <p className="text-sm text-muted-foreground">
            Karty bez imienia, nazwiska, numeru telefonu albo bez żadnej wizyty. Archiwizacja zdejmuje pacjenta z listy, ale niczego nie
            usuwa: karta, wizyty i cała historia zostają, a pacjenta można przywrócić w zakładce „Zarchiwizowani”.
            {!isAdmin && " Archiwizuje administrator."}
          </p>
        )}
        {view === "archived" && (
          <p className="text-sm text-muted-foreground">
            Pacjenci zdjęci z listy. Ich karty i historia są zachowane; „Przywróć” wraca pacjenta na listę.
          </p>
        )}

        {view === "duplicates" ? (
          <DuplicatePairs onOpenCard={openCard} onChanged={() => setReloadKey((k) => k + 1)} />
        ) : (
        <>
        {error && <p className="text-sm text-destructive">{error}</p>}

        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          <table className="w-full table-fixed text-sm">
            <thead className="bg-muted text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-medium">Nazwisko i imię</th>
                <th className="w-36 px-4 py-2.5 font-medium sm:w-44">Telefon</th>
                <th className="hidden w-40 px-4 py-2.5 font-medium sm:table-cell">Data urodzenia</th>
                {isAdmin && view !== "all" && <th className="w-32 px-4 py-2.5 font-medium" aria-label="Akcja" />}
              </tr>
            </thead>
            <tbody className={`divide-y divide-border ${loading ? "opacity-60" : ""}`}>
              {result?.items.map((p) => (
                <tr
                  key={p.id}
                  tabIndex={0}
                  data-suspect={p.suspect.length ? "true" : undefined}
                  className={`cursor-pointer hover:bg-muted focus:bg-muted focus:outline-none ${view === "all" && p.suspect.length ? "bg-amber-50/60 dark:bg-amber-950/20" : ""}`}
                  onClick={() => openCard(p.id)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openCard(p.id);
                    }
                  }}
                >
                  <td className="px-4 py-2.5">
                    <span className="font-medium">
                      {p.lastName.trim() || p.firstName.trim() ? (
                        `${p.lastName} ${p.firstName}`
                      ) : (
                        <span className="text-muted-foreground">(bez imienia i nazwiska)</span>
                      )}
                    </span>
                    {p.suspect.length > 0 && (
                      <span
                        className="mt-0.5 block text-xs text-amber-700 dark:text-amber-400"
                        title="Podejrzana karta: kandydat do archiwizacji"
                        data-testid="suspect-reasons"
                      >
                        ⚠ {suspectLabel(p.suspect)}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 tabular-nums">
                    {p.phone ?? <span className="text-muted-foreground">brak</span>}
                  </td>
                  <td className="hidden px-4 py-2.5 tabular-nums sm:table-cell">
                    {p.birthDate ? formatDate(p.birthDate) : <span className="text-muted-foreground">—</span>}
                  </td>
                  {isAdmin && view !== "all" && (
                    <td className="px-4 py-2.5 text-right">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy === p.id}
                        data-testid={view === "suspect" ? "archive-patient" : "restore-patient"}
                        onClick={(e) => {
                          e.stopPropagation();
                          void toggleArchive(p.id, view === "suspect");
                        }}
                      >
                        {view === "suspect" ? "Archiwizuj" : "Przywróć"}
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
              {result && result.items.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-3 py-6 text-center text-muted-foreground">
                    {query
                      ? `Nikogo nie znaleziono dla „${query}”.`
                      : view === "suspect"
                        ? "Brak podejrzanych kart."
                        : view === "archived"
                          ? "Nikt nie jest zarchiwizowany."
                          : "Brak pacjentów."}
                  </td>
                </tr>
              )}
              {!result && !error && (
                <tr>
                  <td colSpan={4} className="px-3 py-6 text-center text-muted-foreground">
                    Ładowanie…
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <nav className="flex flex-wrap items-center justify-between gap-2 text-sm" aria-label="Strony listy pacjentów">
          <span className="text-muted-foreground">{total ? `${from}–${to} z ${total}` : "0 pacjentów"}</span>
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
        </>
        )}
      </div>
    </div>
  );
}

function PatientCardView({
  id,
  sites,
  staff,
  services,
  site,
  canEdit,
  canBook = canEdit,
  canSeeHistory,
  canSetOrigin = false,
  userName = "",
  userId,
  isAdmin = false,
  canChart = false,
  onOpenDay,
  onChanged,
  initialTab = "card",
  onTab,
  onList,
  onOpenCard,
  canPlan = false,
  myStaffId = null,
}: Omit<Props, "onOpenDay" | "selected" | "onSelect" | "onBack" | "backLabel"> & {
  id: number;
  /** Another card in this card's place: the card kept after a merge. */
  onOpenCard: (id: number) => void;
  onOpenDay: Props["onOpenDay"];
  onChanged: (name: string) => void;
  /** "Do listy pacjentów" under "Nie ma takiego pacjenta". */
  onList: () => void;
}) {
  const [card, setCard] = useState<PatientCard | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [historyKey, setHistoryKey] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [smsOpen, setSmsOpen] = useState(false);
  const smsBox = useRef<HTMLDetailsElement>(null);
  const [booking, setBooking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const [merging, setMerging] = useState(false);
  const [tab, setTab] = useState<CardTab>(initialTab);
  // Back and forward between /pacjenci/123 and /pacjenci/123/plan switch the tab too.
  useEffect(() => setTab(initialTab), [initialTab]);
  const [missing, setMissing] = useState(false);
  /** The phone consultation being written: "new", or the id of one being corrected. */
  const [phoneForm, setPhoneForm] = useState<"new" | number | null>(null);
  const [activePlans, setActivePlans] = useState<number | null>(null);
  // The tab shows how many plans are in progress before it is opened.
  useEffect(() => {
    api
      .treatmentPlans(id)
      .then((plans) => setActivePlans(plans.filter((p) => p.status === "active").length))
      .catch(() => setActivePlans(null));
  }, [id]);

  const load = useCallback(() => {
    api
      .patient(id)
      .then(setCard)
      .catch((e: Error) => (e instanceof ApiError && e.status === 404 ? setMissing(true) : setError(e.message)));
  }, [id]);
  useEffect(load, [load]);
  // A card merged into another one: the card kept opens in its place (an old link, the history of a visit…).
  const mergedInto = card?.mergedIntoId ?? null;
  useEffect(() => {
    if (mergedInto) onOpenCard(mergedInto);
  }, [mergedInto, onOpenCard]);
  usePageTitle(card ? `${card.lastName} ${card.firstName}` : missing ? "Nie ma takiego pacjenta" : "Pacjenci");

  if (missing) {
    return (
      <MissingPage
        title="Nie ma takiego pacjenta"
        text={`W bazie nie ma pacjenta o numerze ${id}. Mógł zostać usunięty albo adres jest błędny.`}
        action="Do listy pacjentów"
        onAction={onList}
      />
    );
  }
  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!card) return <p className="text-sm text-muted-foreground">Ładowanie…</p>;

  if (editing) {
    return (
      <PatientForm
        patient={card}
        onCancel={() => setEditing(false)}
        onSaved={(_, name) => {
          setEditing(false);
          setHistoryKey((k) => k + 1);
          onChanged(name);
          load();
        }}
      />
    );
  }

  const now = Date.now();
  const split = splitVisits(card.appointments, now);
  const upcoming = split.upcoming.reverse();
  const past = split.past;
  const all = site === ALL_SITES;
  const bookable = staff.filter((s) => s.active && (all || s.sites.includes(site)));
  const calls = card.phoneConsultations ?? [];
  const phoneSaved = () => {
    setPhoneForm(null);
    setHistoryKey((k) => k + 1);
    load();
  };
  // Phone consultations among the earlier visits, by when the call took place; its author or an admin corrects it.
  const callEntries = calls.map((c) => ({
    at: c.calledAt,
    key: `phone-${c.id}`,
    node:
      phoneForm === c.id ? (
        <PhoneConsultationForm
          patientId={card.id}
          staff={staff}
          myStaffId={myStaffId}
          call={c}
          onCancel={() => setPhoneForm(null)}
          onSaved={phoneSaved}
        />
      ) : (
        <PhoneConsultationItem
          call={c}
          canChange={isAdmin || (userId !== undefined && c.createdById === userId)}
          onEdit={() => setPhoneForm(c.id)}
          onRemove={() => {
            if (!window.confirm("Usunąć poradę telefoniczną zapisaną przez pomyłkę?")) return;
            api
              .removePhoneConsultation(card.id, c.id)
              .then(phoneSaved)
              .catch((e: Error) => setNotice(e.message));
          }}
        />
      ),
  }));
  // Calendar notes about the patient (a remote check-up): among the visits, ahead or earlier, in the note's colour.
  const notes = card.calendarNotes ?? [];
  const noteEntry = (n: Appointment) => ({
    at: n.startsAt,
    key: `note-${n.id}`,
    node: <CalendarNoteItem note={n} staff={staff} sites={sites} onOpen={onOpenDay} />,
  });
  const notesAhead = notes.filter((n) => Date.parse(n.endsAt) > now).map(noteEntry);
  const notesBefore = notes.filter((n) => Date.parse(n.endsAt) <= now).map(noteEntry);
  const visitList = (list: Appointment[]) => (
    <VisitHistory visits={list} staff={staff} sites={sites} onOpenVisit={onOpenDay} extra={notesAhead} order="soonest" />
  );

  if (card.mergedIntoId) return <p className="text-sm text-muted-foreground">Ta karta jest scalona z inną. Otwieram kartę pacjenta…</p>;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {card.merges && card.merges.length > 0 && (
        <MergedCards
          merges={card.merges}
          canUndo={canEdit}
          onUndone={() => {
            load();
            onChanged(`${card.firstName} ${card.lastName}`);
          }}
        />
      )}
      {card.archivedAt && (
        <div
          className="flex flex-wrap items-center gap-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm dark:border-amber-800 dark:bg-amber-950/30"
          data-testid="archived-banner"
        >
          <span className="flex-1">
            Pacjent zarchiwizowany {formatDate(card.archivedAt)}: nie ma go na liście pacjentów. Karta i historia są zachowane.
          </span>
          {isAdmin && (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                api
                  .restorePatient(card.id)
                  .then(() => {
                    setCard({ ...card, archivedAt: null });
                    onChanged(`${card.firstName} ${card.lastName}`);
                  })
                  .catch((e: Error) => setError(e.message))
              }
            >
              Przywróć na listę
            </Button>
          )}
        </div>
      )}
      <section className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 gap-4">
        <span
          className="flex size-14 shrink-0 items-center justify-center rounded-full bg-primary-soft text-xl font-semibold text-primary max-sm:hidden"
          aria-hidden="true"
        >
          {`${card.firstName.trim()[0] ?? ""}${card.lastName.trim()[0] ?? ""}`.toUpperCase() || "?"}
        </span>
        <div className="min-w-0 space-y-1 text-sm">
          <h1 className="text-2xl font-semibold tracking-tight">
            {card.firstName} {card.lastName}
            <AttentionSymbol codes={card.attention} note={card.attentionNote} className="ml-1" />
          </h1>
          <p>
            Tel.: {card.phone ? <a href={`tel:${card.phone}`}>{card.phone}</a> : "brak"}
            {card.smsConsent ? " · zgoda na SMS" : " · bez zgody na SMS"}
            {card.phone && (
              <>
                {" · "}
                <button
                  type="button"
                  className="text-primary underline-offset-2 hover:underline"
                  onClick={() => {
                    setSmsOpen(true);
                    requestAnimationFrame(() => smsBox.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
                  }}
                  data-testid="open-sms"
                >
                  Wyślij SMS
                </button>
              </>
            )}
          </p>
          {card.previousPhones && card.previousPhones.length > 0 && (
            <p className="text-muted-foreground" data-testid="previous-phones">
              Poprzedni tel.: <span className="tabular-nums">{card.previousPhones.join(", ")}</span>
            </p>
          )}
          {card.email && <p>E-mail: {card.email}</p>}
          {card.birthDate && <p>Data urodzenia: {formatLongDate(card.birthDate)}</p>}
          {card.notes && <p className="whitespace-pre-line text-muted-foreground">{card.notes}</p>}
          <div className="pt-1">
            <PatientNote note={card.description} noReminders={card.noReminders} />
          </div>
          <div className="pt-1">
            <AttentionEditor
              patientId={card.id}
              codes={card.attention}
              note={card.attentionNote}
              onSaved={(attention, attentionNote) => setCard({ ...card, attention, attentionNote })}
            />
          </div>
        </div>
        </div>
        <div className="flex gap-2">
          {canBook && bookable.length > 0 && (
            <Button size="sm" onClick={() => setBooking(true)}>
              Umów wizytę
            </Button>
          )}
          {canEdit && (
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
              Edytuj dane
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => setPrinting(true)} title="Wydruk karty pacjenta (A4)">
            Drukuj
          </Button>
          {canEdit && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setMerging(true)}
              title="Ten sam pacjent ma drugą kartę: połącz je w jedną"
              data-testid="merge-card"
            >
              Scal z inną kartą
            </Button>
          )}
        </div>
      </section>
      <div className="flex gap-1 border-b border-border" role="tablist" aria-label="Karta pacjenta">
        {(["card", "plan"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => {
              setTab(t);
              onTab?.(t);
            }}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          >
            {t === "card" ? "Karta pacjenta" : `Plan leczenia${activePlans ? ` (${activePlans})` : ""}`}
          </button>
        ))}
      </div>
      {merging && (
        <MergeWithPicker
          patientId={card.id}
          onClose={() => setMerging(false)}
          onMerged={(keptId) => {
            setMerging(false);
            onChanged(`${card.firstName} ${card.lastName}`);
            if (keptId === card.id) load();
            else onOpenCard(keptId);
          }}
        />
      )}
      {printing && (
        <PatientPrint patientId={card.id} staff={staff} sites={sites} printedBy={userName} onClose={() => setPrinting(false)} />
      )}
      {notice && (
        <button className="text-sm underline-offset-2 hover:underline" onClick={() => setNotice(null)}>
          {notice} ✕
        </button>
      )}
      {booking && (
        <BookingDialog
          siteId={all ? null : site}
          sites={sites}
          date={todayInClinic()}
          pickDate
          staff={bookable}
          services={services}
          initial={{ staffId: bookable[0]!.id, startMin: 8 * 60 }}
          initialPatient={card}
          onClose={() => setBooking(false)}
          onBooked={(message) => {
            setBooking(false);
            setNotice(message);
            load();
          }}
        />
      )}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        {/* Always in view: first on a phone, a sticky column beside the card on a wide screen, with the upcoming
            visits under the medical panel. The column scrolls on its own when a long list does not fit the screen. */}
        <aside className="order-first space-y-6 lg:order-last lg:sticky lg:top-0 lg:max-h-dvh lg:self-start lg:overflow-y-auto">
          <MedicalPanel
            patientId={card.id}
            medical={card.medical}
            flags={card.medicalFlags}
            canEdit
            onSaved={(medical) => setCard({ ...card, medical })}
          />
          <section className="space-y-2" data-testid="upcoming-visits">
            <h2 className="text-[15px] font-semibold">Nadchodzące wizyty</h2>
            {upcoming.length || notesAhead.length ? visitList(upcoming) : <p className="text-sm text-muted-foreground">Brak.</p>}
          </section>
        </aside>
        {/* "Plan leczenia" in the main column, the medical panel staying beside it. */}
        {tab === "plan" && (
          <div className="min-w-0">
            <TreatmentPlansTab
              patientId={card.id}
              staff={staff}
              services={services}
              appointments={card.appointments}
              canPlan={canPlan}
              myStaffId={myStaffId}
              printedBy={userName}
              onCountChange={setActivePlans}
            />
          </div>
        )}
        {/* The card's own content, kept mounted (and its open sections) while the plan tab is shown. */}
        <div hidden={tab !== "card"} className="min-w-0 space-y-6">
          <PatientDetails card={card} canSetOrigin={canSetOrigin} onOriginSaved={(origin) => setCard({ ...card, origin })} />

          <section>
            <DentalChart
              patientId={card.id}
              entries={card.dentalEntries}
              canEdit={canChart}
              userId={userId}
              isAdmin={isAdmin}
              onChanged={() => {
                setHistoryKey((k) => k + 1);
                load();
              }}
            />
          </section>

          {(card.attachments.length > 0 || userId !== undefined) && (
            <section className="space-y-3">
              <Attachments
                patientId={card.id}
                items={card.attachments}
                userId={userId}
                isAdmin={isAdmin}
                onChanged={() => {
                  setHistoryKey((k) => k + 1);
                  load();
                }}
              />
            </section>
          )}

          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold">
                Wcześniejsze wizyty ({past.length})
                {calls.length > 0 && <span className="font-normal text-muted-foreground"> · porady telefoniczne ({calls.length})</span>}
                {notesBefore.length > 0 && <span className="font-normal text-muted-foreground"> · notatki w grafiku ({notesBefore.length})</span>}
              </h2>
              {phoneForm !== "new" && (
                <Button size="sm" variant="outline" onClick={() => setPhoneForm("new")} data-testid="add-phone-consultation">
                  + Porada telefoniczna
                </Button>
              )}
            </div>
            {phoneForm === "new" && (
              <PhoneConsultationForm
                patientId={card.id}
                staff={staff}
                myStaffId={myStaffId}
                onCancel={() => setPhoneForm(null)}
                onSaved={phoneSaved}
              />
            )}
            {past.length || calls.length || notesBefore.length ? (
              <VisitHistory visits={past} staff={staff} sites={sites} onOpenVisit={onOpenDay} extra={[...callEntries, ...notesBefore]} />
            ) : (
              <p className="text-sm text-muted-foreground">Brak.</p>
            )}
          </section>

          {/* Everyone texts a patient (reception, hygienists, doctors), as the clinic asked. */}
          <details ref={smsBox} open={smsOpen} className="border-t border-border pt-3" onToggle={(e) => setSmsOpen(e.currentTarget.open)}>
            <summary className="cursor-pointer text-sm font-medium">Łączność (SMS-y)</summary>
            <div className="mt-2">{smsOpen && <SmsLog patientId={card.id} canSend sites={sites} siteId={site} />}</div>
          </details>

          {canSeeHistory && (
            <details className="border-t border-border pt-3" onToggle={(e) => setHistoryOpen(e.currentTarget.open)}>
              <summary className="cursor-pointer text-sm font-medium">Historia zmian</summary>
              <div className="mt-2">{historyOpen && <PatientHistory key={historyKey} patientId={card.id} />}</div>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}

const MONTHS = ["stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca", "lipca", "sierpnia", "września", "października", "listopada", "grudnia"];

/** Personal details, consents and where the card came from. Rows without a value are left out. */
function PatientDetails({
  card,
  canSetOrigin,
  onOriginSaved,
}: {
  card: PatientCard;
  canSetOrigin: boolean;
  onOriginSaved: (origin: string | null) => void;
}) {
  const address = formatAddress(card);
  const nameDay = card.nameDay ? `${Number(card.nameDay.slice(3))} ${MONTHS[Number(card.nameDay.slice(0, 2)) - 1]}` : null;
  const consents = [
    card.smsConsent && "przypomnienia SMS",
    card.emailConsent && "przypomnienia e-mail",
    card.marketingConsent && "informacje handlowe",
  ].filter(Boolean);
  const rows: [string, ReactNode][] = [
    ["Płeć", card.gender === "female" ? "kobieta" : card.gender === "male" ? "mężczyzna" : null],
    ["PESEL", card.pesel],
    ["Numer karty", card.cardNumber],
    ["Adres", address || null],
    ["NIP", card.taxId],
    ["Imieniny", nameDay],
    ["Grupy", card.groups.length ? card.groups.join(", ") : null],
    ["Pochodzenie", canSetOrigin ? <OriginField patientId={card.id} value={card.origin} onSaved={onOriginSaved} /> : card.origin],
    ["Polecił(a)", card.referredBy?.name ?? null],
    ["Zgody", consents.length ? consents.join(", ") : "brak"],
    [
      card.importedFrom === "versum" ? "Karta z Versum, dodana" : "Karta założona",
      card.createdAt ? formatDate(toClinicTime(card.createdAt).date) : null,
    ],
  ];
  return (
    <section className="space-y-2">
      <h2 className="text-[15px] font-semibold">Dane osobowe</h2>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
        {rows
          .filter(([, value]) => Boolean(value))
          .map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
    </section>
  );
}

/** Where the patient came from, set by logins with hidden reports; offers the origins already in use. */
function OriginField({ patientId, value, onSaved }: { patientId: number; value: string | null; onSaved: (origin: string | null) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value ?? "");
  const [options, setOptions] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const open = () => {
    setText(value ?? "");
    setEditing(true);
    api.origins().then((list) => setOptions(list.map((o) => o.origin))).catch(() => {});
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.setOrigin(patientId, text.trim() || null);
      onSaved(res.origin);
      setEditing(false);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  if (!editing) {
    return (
      <span className="flex items-center gap-2">
        {value ?? <span className="text-muted-foreground">nie wpisano</span>}
        <Button type="button" variant="link" size="sm" className="h-auto px-0" onClick={open}>
          Zmień
        </Button>
      </span>
    );
  }
  return (
    <form onSubmit={save} className="flex max-w-md flex-wrap items-center gap-2">
      <Input aria-label="Pochodzenie" list="origin-options" value={text} onChange={(e) => setText(e.target.value)} autoFocus className="h-8 min-w-0 flex-1" />
      <datalist id="origin-options">
        {options.map((o) => (
          <option key={o} value={o} />
        ))}
      </datalist>
      <Button type="submit" size="sm">
        Zapisz
      </Button>
      <Button type="button" size="sm" variant="outline" onClick={() => setEditing(false)}>
        Anuluj
      </Button>
      {error && <span role="alert" className="text-destructive">{error}</span>}
    </form>
  );
}

function PatientForm({
  patient,
  onCancel,
  onSaved,
}: {
  patient?: Patient;
  onCancel: () => void;
  onSaved: (id: number, name: string) => void;
}) {
  const [form, setForm] = useState({
    firstName: patient?.firstName ?? "",
    lastName: patient?.lastName ?? "",
    phone: patient?.phone ?? "",
    email: patient?.email ?? "",
    birthDate: patient?.birthDate?.slice(0, 10) ?? "",
    medicalFlags: patient?.medicalFlags.join(", ") ?? "",
    notes: patient?.notes ?? "",
    smsConsent: patient?.smsConsent ?? false,
    noReminders: patient?.noReminders ?? false,
    description: patient?.description ?? "",
    gender: patient?.gender ?? "",
    pesel: patient?.pesel ?? "",
    cardNumber: patient?.cardNumber ?? "",
    taxId: patient?.taxId ?? "",
    street: patient?.street ?? "",
    houseNumber: patient?.houseNumber ?? "",
    unitNumber: patient?.unitNumber ?? "",
    postalCode: patient?.postalCode ?? "",
    city: patient?.city ?? "",
    emailConsent: patient?.emailConsent ?? false,
    marketingConsent: patient?.marketingConsent ?? false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (value: string | boolean) => setForm({ ...form, [key]: value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.firstName.trim() || !form.lastName.trim()) return setError("Podaj imię i nazwisko.");
    const body = {
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      phone: form.phone.trim() || null,
      email: form.email.trim() || null,
      birthDate: form.birthDate || null,
      medicalFlags: form.medicalFlags
        .split(",")
        .map((f) => f.trim())
        .filter(Boolean),
      notes: form.notes.trim() || null,
      smsConsent: form.smsConsent,
      noReminders: form.noReminders,
      description: form.description.trim() || null,
      gender: (form.gender || null) as Patient["gender"],
      pesel: form.pesel.replace(/\s/g, "") || null,
      cardNumber: form.cardNumber.trim() || null,
      taxId: form.taxId.trim() || null,
      street: form.street.trim() || null,
      houseNumber: form.houseNumber.trim() || null,
      unitNumber: form.unitNumber.trim() || null,
      postalCode: form.postalCode.trim() || null,
      city: form.city.trim() || null,
      emailConsent: form.emailConsent,
      marketingConsent: form.marketingConsent,
    };
    if (body.pesel && !/^\d{11}$/.test(body.pesel)) return setError("PESEL ma 11 cyfr.");
    setBusy(true);
    setError(null);
    try {
      if (patient) {
        // Send only what changed, so the change log names the fields really edited.
        const before: Record<string, unknown> = { ...patient, birthDate: patient.birthDate?.slice(0, 10) ?? null };
        const changed = Object.fromEntries(
          Object.entries(body).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(before[k] ?? null)),
        );
        if (Object.keys(changed).length) await api.updatePatient(patient.id, changed);
        onSaved(patient.id, body.lastName);
      } else {
        onSaved((await api.createPatient(body)).id, body.lastName);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  type TextKey =
    | "firstName" | "lastName" | "phone" | "email" | "birthDate" | "pesel" | "cardNumber" | "taxId"
    | "street" | "houseNumber" | "unitNumber" | "postalCode" | "city";
  const field = (key: TextKey, label: string, type = "text") => (
    <div className="space-y-1">
      <Label htmlFor={`pf-${key}`}>{label}</Label>
      <Input id={`pf-${key}`} type={type} value={form[key]} onChange={(e) => set(key)(e.target.value)} />
    </div>
  );

  return (
    <form onSubmit={submit} className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-xl font-semibold tracking-tight">{patient ? "Edycja danych pacjenta" : "Nowy pacjent"}</h1>
      <div className="grid gap-3 sm:grid-cols-2">
        {field("firstName", "Imię")}
        {field("lastName", "Nazwisko")}
        {!patient && <SameNameCards firstName={form.firstName} lastName={form.lastName} />}
        {field("phone", "Telefon", "tel")}
        {field("email", "E-mail", "email")}
        {field("birthDate", "Data urodzenia", "date")}
        <div className="space-y-1">
          <Label htmlFor="pf-gender">Płeć</Label>
          <select
            id="pf-gender"
            value={form.gender}
            onChange={(e) => set("gender")(e.target.value)}
            className="h-9 w-full rounded-md border border-input bg-surface px-3 text-sm"
          >
            <option value="">nie podano</option>
            <option value="female">kobieta</option>
            <option value="male">mężczyzna</option>
          </select>
        </div>
        {field("pesel", "PESEL")}
        {field("cardNumber", "Numer karty")}
        {field("street", "Ulica")}
        <div className="grid grid-cols-2 gap-3">
          {field("houseNumber", "Nr domu")}
          {field("unitNumber", "Nr lokalu")}
        </div>
        {field("postalCode", "Kod pocztowy")}
        {field("city", "Miasto")}
        {field("taxId", "NIP")}
      </div>
      <div className="space-y-1">
        <Label htmlFor="pf-description">Notatka o pacjencie</Label>
        <p className="text-xs text-muted-foreground">
          Dowolny tekst, np. „nie umawiać do dr X”, „dojeżdża autobusem, nie wcześniej niż 9:00”. Widać ją na karcie,
          przy wizycie w kalendarzu i przy umawianiu.
        </p>
        <textarea
          id="pf-description"
          rows={3}
          value={form.description}
          onChange={(e) => set("description")(e.target.value)}
          className="w-full rounded-md border border-input bg-surface px-3 py-2 text-sm shadow-xs"
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="pf-flags">Flagi medyczne (po przecinku, np. alergia na penicylinę, cukrzyca)</Label>
        <Input id="pf-flags" value={form.medicalFlags} onChange={(e) => set("medicalFlags")(e.target.value)} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="pf-notes">Inne uwagi (m.in. odpowiedzi z ankiety)</Label>
        <textarea
          id="pf-notes"
          rows={3}
          value={form.notes}
          onChange={(e) => set("notes")(e.target.value)}
          className="w-full rounded-md border border-input bg-surface px-3 py-2 text-sm shadow-xs"
        />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.noReminders} onChange={(e) => set("noReminders")(e.target.checked)} />
        <span>
          <span className="font-medium">Brak przypomnienia</span>
          <span className="text-muted-foreground"> · nie wysyłać SMS-ów z przypomnieniem o wizycie</span>
        </span>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.smsConsent} onChange={(e) => set("smsConsent")(e.target.checked)} />
        Zgoda na przypomnienia SMS
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.emailConsent} onChange={(e) => set("emailConsent")(e.target.checked)} />
        Zgoda na przypomnienia e-mail
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.marketingConsent} onChange={(e) => set("marketingConsent")(e.target.checked)} />
        Zgoda na informacje handlowe (SMS, e-mail)
      </label>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {patient ? "Zapisz zmiany" : "Dodaj pacjenta"}
        </Button>
        <Button variant="outline" onClick={onCancel} disabled={busy}>
          Anuluj
        </Button>
      </div>
    </form>
  );
}
