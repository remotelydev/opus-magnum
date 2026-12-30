import { segment } from "@opus-magnum/dentaplus-ui/components/segmented";
import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input, Label, Select } from "@opus-magnum/dentaplus-ui/components/field";
import { hourKeys, MinutesInput } from "./MinutesInput.tsx";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  api,
  EMPTY_PATIENT_FIELDS,
  isOverlap,
  type Patient,
  type ScheduleBlock,
  type Service,
  type Site,
  type Staff,
} from "../lib/api.ts";
import { usePatientLookup } from "../lib/patient-lookup.ts";
import { ALL_SITES, siteMismatch, siteName, suggestSite } from "../lib/sites.ts";
import { addDays, formatMinutes, fromClinicTime, parseHhmm, toClinicTime } from "../lib/time.ts";
import { Modal } from "@opus-magnum/dentaplus-ui/components/modal";
import { PatientNote } from "./PatientNote.tsx";
import { SameNameCards } from "./PatientMerge.tsx";

interface Props {
  /**
   * The clinic filled in at first: the one chosen in the calendar, or the visit's own for a second visit.
   * Null with "Wszystkie": filled in from the schedule when unambiguous, else reception picks one.
   */
  siteId: string | null;
  sites: Site[];
  date: string;
  staff: Staff[];
  services: Service[];
  initial: { staffId: number; startMin: number };
  /** Booking from the patient card: the patient is known and the day is chosen in the dialog. */
  initialPatient?: Patient | null;
  pickDate?: boolean;
  /** "Druga wizyta w tym czasie" from a visit's panel: booked as a double visit from the start. */
  double?: boolean;
  onClose: () => void;
  onBooked: (message: string) => void;
}

const CUSTOM = "custom";

const DAY_FMT = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", weekday: "short", day: "numeric", month: "long" });
const LAST_FMT = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "numeric", month: "short", year: "numeric" });

export function BookingDialog({
  siteId,
  sites,
  date: initialDate,
  staff,
  services,
  initial,
  initialPatient = null,
  pickDate = false,
  double: initialDouble = false,
  onClose,
  onBooked,
}: Props) {
  // The clinic is always in the form and reception can always change it (29.12.2026: Higieny clicked in the
  // Turek week went to Poddębice with no way to see or change it). It starts as the calendar's clinic. With
  // "Wszystkie" it is filled in from the schedule when the column works in one clinic at that time; when the
  // schedule names both clinics then (Higieny on a Friday afternoon) or none, it stays empty and must be picked.
  const pickSite = siteId === null;
  const [site, setSite] = useState(siteId ?? "");
  const [siteTouched, setSiteTouched] = useState(false);
  const [date, setDate] = useState(initialDate);
  const [staffId, setStaffId] = useState(initial.staffId);
  const [start, setStart] = useState(formatMinutes(initial.startMin));
  const [dayBlocks, setDayBlocks] = useState<ScheduleBlock[] | null>(null);

  useEffect(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    let current = true;
    setDayBlocks(null);
    const from = fromClinicTime(date, 0).toISOString();
    const to = fromClinicTime(addDays(date, 1), 0).toISOString();
    api
      .schedules(ALL_SITES, from, to)
      .then((blocks) => current && setDayBlocks(blocks))
      .catch(() => current && setDayBlocks([]));
    return () => {
      current = false;
    };
  }, [date]);

  const member = staff.find((s) => s.id === staffId);
  const startMin = parseHhmm(start);
  const hint = useMemo(
    () =>
      dayBlocks && member && startMin !== null && /^\d{4}-\d{2}-\d{2}$/.test(date)
        ? suggestSite(dayBlocks, member, date, startMin)
        : null,
    [dayBlocks, member, startMin, date],
  );
  useEffect(() => {
    if (pickSite && !siteTouched && hint) setSite(hint.siteId ?? "");
  }, [pickSite, siteTouched, hint]);
  // The chosen clinic has no hours then but the other one has: said under the field, the choice stays.
  const mismatch = siteMismatch(site, hint);
  // Only people working at the chosen clinic, plus whoever is already picked, so the choice never vanishes.
  const staffOptions = site ? staff.filter((s) => s.sites.includes(site) || s.id === staffId) : staff;
  // Starts empty: a preselected first item of the price list ("Ekstrakcja zęba") went through unnoticed.
  const [serviceId, setServiceId] = useState<string>("");
  const [customTitle, setCustomTitle] = useState("");
  const [customMinutes, setCustomMinutes] = useState(30);
  const [notes, setNotes] = useState("");
  const [patient, setPatient] = useState<Patient | null>(initialPatient);
  const [creatingPatient, setCreatingPatient] = useState(false);
  const [newPatient, setNewPatient] = useState({ firstName: "", lastName: "", phone: "", smsConsent: true });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // "Podwójna wizyta": two visits at once with one person (two chairs, an assistant), as Versum allowed.
  const [double, setDouble] = useState(initialDouble);
  // The doctor already has a visit then: reception may save it as a double visit instead.
  const [conflict, setConflict] = useState(false);
  // "Bez SMS": the visit is already confirmed (e.g. by phone), so no SMS reminder goes out for it.
  const [noSms, setNoSms] = useState(false);
  // "Notatka": a note in the doctor's column with no patient, so no SMS goes out for it. Anyone who books
  // visits can add one (doctors and hygienists too, as they asked).
  const canNote = !initialDouble && !initialPatient;
  const [mode, setMode] = useState<"visit" | "note" | "block">("visit");
  const [noteText, setNoteText] = useState("");
  const [noteMinutes, setNoteMinutes] = useState(15);
  // "Blokada": the time closed for visits until a chosen day and hour (an hour later by default).
  const [blockToDate, setBlockToDate] = useState(initialDate);
  const [blockToTime, setBlockToTime] = useState(formatMinutes(Math.min(initial.startMin + 60, 23 * 60 + 59)));
  // A patient added here is saved once, even when the visit needs a second try (e.g. as a double visit).
  const createdPatientId = useRef<number | null>(null);

  const byCategory = useMemo(() => {
    // The price list first, then the treatment stages that are not on it (fittings, removing stitches…).
    const groups = new Map<string, Service[]>();
    for (const s of [...services.filter((s) => s.priced !== false), ...services.filter((s) => s.priced === false)]) {
      const key = s.priced === false ? `${s.category} (poza cennikiem)` : s.category;
      groups.set(key, [...(groups.get(key) ?? []), s]);
    }
    return [...groups.entries()];
  }, [services]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save(double);
  };

  const save = async (asDouble: boolean) => {
    setError(null);
    setConflict(false);
    const startMin = parseHhmm(start);
    if (startMin === null) return setError("Godzina w formacie GG:MM, np. 9:15.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return setError("Wybierz dzień.");
    if (!site) return setError("Wybierz klinikę.");
    if (mode === "note") return saveNote(startMin);
    if (mode === "block") return saveBlock(startMin);
    setBusy(true);
    try {
      let patientId = patient?.id ?? createdPatientId.current;
      if (!patientId && creatingPatient) {
        const created = await api.createPatient({
          firstName: newPatient.firstName.trim(),
          lastName: newPatient.lastName.trim(),
          phone: newPatient.phone.trim() || null,
          smsConsent: newPatient.smsConsent,
        });
        patientId = created.id;
        createdPatientId.current = created.id;
      }
      if (!patientId) {
        setBusy(false);
        return setError("Wybierz pacjenta albo dodaj nowego.");
      }
      if (!serviceId) {
        setBusy(false);
        return setError("Wybierz usługę lub etap leczenia.");
      }
      const startsAt = fromClinicTime(date, startMin);
      const custom = serviceId === CUSTOM;
      const res = await api.createAppointment({
        siteId: site,
        staffId,
        patientId,
        serviceId: custom ? null : Number(serviceId),
        title: custom ? customTitle.trim() || "Usługa spoza cennika" : null,
        startsAt: startsAt.toISOString(),
        endsAt: custom ? new Date(startsAt.getTime() + customMinutes * 60_000).toISOString() : undefined,
        notes: notes.trim() || null,
        ...(asDouble ? { allowOverlap: true } : {}),
        ...(noSms ? { noSms: true } : {}),
      });
      const where = ` (${siteName(sites, site)})`;
      const what = asDouble ? "Umówiono podwójną wizytę" : "Umówiono wizytę";
      onBooked(res.warnings.length ? `${what}${where}. Uwaga: ${res.warnings.join(" ")}` : `${what}${where}.`);
    } catch (err) {
      setConflict(isOverlap(err));
      setError(isOverlap(err) ? "Ten lekarz ma już wizytę w tym czasie." : (err as Error).message);
      setBusy(false);
    }
  };

  const saveNote = async (startMin: number) => {
    if (!noteText.trim()) return setError("Wpisz treść notatki.");
    if (!(noteMinutes >= 5)) return setError("Czas notatki co najmniej 5 min.");
    setBusy(true);
    try {
      const startsAt = fromClinicTime(date, startMin);
      await api.createAppointment({
        kind: "note",
        siteId: site,
        staffId,
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + noteMinutes * 60_000).toISOString(),
        notes: noteText.trim(),
        ...(patient ? { notePatientId: patient.id } : {}),
      });
      const where = ` (${siteName(sites, site)})`;
      onBooked(patient ? `Dodano notatkę w grafiku${where}. Jest też na karcie pacjenta.` : `Dodano notatkę w grafiku${where}.`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const saveBlock = async (startMin: number) => {
    const toMin = parseHhmm(blockToTime);
    if (toMin === null) return setError("Godzina końca w formacie GG:MM, np. 18:00.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(blockToDate)) return setError("Wybierz dzień końca blokady.");
    const startsAt = fromClinicTime(date, startMin);
    const endsAt = fromClinicTime(blockToDate, toMin);
    if (endsAt <= startsAt) return setError("Koniec blokady musi być po jej początku.");
    setBusy(true);
    try {
      const res = await api.createAppointment({
        kind: "block",
        siteId: site,
        staffId,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        notes: noteText.trim() || null,
      });
      const where = ` (${siteName(sites, site)})`;
      onBooked(res.warnings.length ? `Dodano blokadę${where}. Uwaga: ${res.warnings.join(" ")}` : `Dodano blokadę${where}.`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const block = mode === "block";
  // A note and a block both skip the patient, the service and the SMS.
  const note = mode === "note" || block;
  // The day and clinic stay in view while booking, so a visit never lands on the wrong day or in the wrong clinic.
  const siteLabel = sites.find((s) => s.id === site)?.name ?? null;
  const dayLabel = /^\d{4}-\d{2}-\d{2}$/.test(date) ? DAY_FMT.format(fromClinicTime(date, 12 * 60)) : null;

  return (
    <Modal title={initialDouble ? "Druga wizyta w tym czasie" : block ? "Blokada terminarza" : note ? "Notatka w grafiku" : "Nowa wizyta"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {(dayLabel || siteLabel) && (
          <p className="-mt-2 text-sm font-medium text-muted-foreground" data-testid="booking-when">
            {[dayLabel, siteLabel].filter(Boolean).join(" · ")}
          </p>
        )}
        {canNote && (
          <div role="radiogroup" aria-label="Co dodać" className="grid grid-cols-3 gap-0.5 rounded-md bg-muted p-0.5 ring-1 ring-inset ring-border">
            {(["visit", "note", "block"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                onClick={() => {
                  setMode(m);
                  setError(null);
                }}
                className={`${segment(mode === m)} justify-center`}
                data-testid={`booking-mode-${m}`}
              >
                {m === "visit" ? "Wizyta pacjenta" : m === "note" ? "Notatka" : "Blokada"}
              </button>
            ))}
          </div>
        )}
        {block && (
          <div className="space-y-1">
            <Label htmlFor="b-block-note">Notatka (nieobowiązkowa)</Label>
            <textarea
              id="b-block-note"
              rows={2}
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              placeholder="np. Szkolenie, serwis unitu"
              className="w-full rounded-md border border-input bg-surface px-3 py-2 text-sm shadow-xs"
            />
            <p className="text-xs text-muted-foreground">W tym czasie nie da się umówić wizyty, a bot nie proponuje tych godzin. Wizyty już umówione zostają.</p>
          </div>
        )}
        {note && !block && (
          <div className="space-y-1">
            <Label htmlFor="b-note">Treść notatki</Label>
            <textarea
              id="b-note"
              rows={3}
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              autoFocus
              placeholder="np. Oddzwonić do p. Nowak w sprawie terminu"
              className="w-full rounded-md border border-input bg-surface px-3 py-2 text-sm shadow-xs"
            />
            <p className="text-xs text-muted-foreground">
              To nie wizyta: nie wysyła się SMS, nie liczy się w statystykach, a termin zostaje wolny do umówienia wizyty.
            </p>
          </div>
        )}
        {note && !block && (
          <div data-testid="note-patient">
            <PatientPicker
              patient={patient}
              onPick={(p) => {
                setPatient(p);
                setCreatingPatient(false);
              }}
              label="Dotyczy pacjenta (nieobowiązkowo)"
              autoFocus={false}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Np. kontrola zdalna. Notatka pokaże się na karcie pacjenta, ale nie jest jego wizytą.
            </p>
          </div>
        )}
        {!note && (
          <PatientPicker
            patient={patient}
            onPick={(p) => {
              setPatient(p);
              setCreatingPatient(false);
            }}
            creating={creatingPatient}
            onCreate={() => {
              setPatient(null);
              setCreatingPatient(true);
            }}
          />
        )}
        {!note && creatingPatient && (
          <fieldset className="grid grid-cols-2 gap-2 rounded-md border border-border p-3">
            <legend className="px-1 text-xs text-muted-foreground">Nowy pacjent</legend>
            <Input
              placeholder="Imię"
              value={newPatient.firstName}
              onChange={(e) => setNewPatient({ ...newPatient, firstName: e.target.value })}
              required
            />
            <Input
              placeholder="Nazwisko"
              value={newPatient.lastName}
              onChange={(e) => setNewPatient({ ...newPatient, lastName: e.target.value })}
              required
            />
            <Input
              placeholder="Telefon"
              value={newPatient.phone}
              onChange={(e) => setNewPatient({ ...newPatient, phone: e.target.value })}
            />
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={newPatient.smsConsent}
                onChange={(e) => setNewPatient({ ...newPatient, smsConsent: e.target.checked })}
              />
              Zgoda na SMS
            </label>
            {/* A card of this name already exists: book on it instead of setting up a second one. */}
            <SameNameCards
              firstName={newPatient.firstName}
              lastName={newPatient.lastName}
              onPick={(p) =>
                api
                  .patient(p.id)
                  .then((full) => {
                    setPatient(full);
                    setCreatingPatient(false);
                  })
                  .catch((e: Error) => setError(e.message))
              }
            />
          </fieldset>
        )}

        <div className="space-y-1">
          <Label htmlFor="b-site">Klinika</Label>
          <Select
            id="b-site"
            value={site}
            onChange={(e) => {
              setSite(e.target.value);
              setSiteTouched(true);
            }}
            required
          >
            <option value="" disabled>
              Wybierz klinikę…
            </option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
          {pickSite && hint?.siteId === null && !siteTouched && (
            <p className="text-xs text-muted-foreground" data-testid="site-hint">
              {hint.reason === "both"
                ? "O tej godzinie grafik jest w obu klinikach. Wybierz, w której jest wizyta."
                : "O tej godzinie nie ma grafiku. Wybierz klinikę."}
            </p>
          )}
          {mismatch && (
            <p className="text-xs font-medium text-amber-700 dark:text-amber-400" data-testid="site-mismatch">
              Wg grafiku o tej godzinie: {mismatch.map((id) => siteName(sites, id)).join(" i ")}. Sprawdź klinikę.
            </p>
          )}
        </div>
        {pickDate && (
          <div className="space-y-1">
            <Label htmlFor="b-date">Dzień</Label>
            <Input id="b-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label htmlFor="b-staff">Lekarz</Label>
            <Select
              id="b-staff"
              value={staffId}
              onChange={(e) => setStaffId(Number(e.target.value))}
            >
              {staffOptions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="b-start">{block ? "Od godziny" : "Godzina"}</Label>
            <Input id="b-start" value={start} onChange={(e) => setStart(e.target.value)} inputMode="numeric" {...hourKeys(start, setStart)} />
          </div>
        </div>

        {block && (
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="b-block-to-date">Do dnia</Label>
              <Input id="b-block-to-date" type="date" value={blockToDate} onChange={(e) => setBlockToDate(e.target.value)} min={date} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="b-block-to">Do godziny</Label>
              <Input id="b-block-to" value={blockToTime} onChange={(e) => setBlockToTime(e.target.value)} inputMode="numeric" {...hourKeys(blockToTime, setBlockToTime)} />
            </div>
          </div>
        )}
        {note && !block && (
          <div className="space-y-1">
            <Label htmlFor="b-note-len">Czas (min)</Label>
            <MinutesInput id="b-note-len" value={noteMinutes} onChange={setNoteMinutes} />
          </div>
        )}
        {!note && (
          <>
            <div className="space-y-1">
              <Label htmlFor="b-service">Usługa lub etap leczenia</Label>
              <Select
                id="b-service"
                className="h-8 w-full border border-border bg-background px-2 text-sm"
                value={serviceId}
                onChange={(e) => setServiceId(e.target.value)}
                required
              >
                <option value="" disabled>
                  Wybierz usługę…
                </option>
                {byCategory.map(([category, list]) => (
                  <optgroup key={category} label={category}>
                    {list.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} · {s.durationMinutes} min
                      </option>
                    ))}
                  </optgroup>
                ))}
                <option value={CUSTOM}>Usługa spoza cennika…</option>
              </Select>
            </div>
            {serviceId === CUSTOM && (
              <div className="grid grid-cols-[1fr_9.5rem] gap-2">
                <Input placeholder="Opis" value={customTitle} onChange={(e) => setCustomTitle(e.target.value)} />
                <MinutesInput value={customMinutes} onChange={setCustomMinutes} aria-label="Czas w minutach" />
              </div>
            )}

            <div className="space-y-1">
              <Label htmlFor="b-notes">Notatka</Label>
              <Input id="b-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>

            {!patient?.noReminders && (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5" checked={noSms} onChange={(e) => setNoSms(e.target.checked)} data-testid="booking-no-sms" />
                <span>
                  Nie wysyłaj SMS o tej wizycie
                  <span className="block text-xs text-muted-foreground">
                    Np. pacjent potwierdził wizytę telefonicznie. Można to zmienić później w szczegółach wizyty.
                  </span>
                </span>
              </label>
            )}

            {(double || conflict) && (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5" checked={double} onChange={(e) => setDouble(e.target.checked)} />
                <span>
                  Podwójna wizyta
                  <span className="block text-xs text-muted-foreground">
                    Zapisz obok innej wizyty tego lekarza w tym samym czasie (np. drugi fotel, asystentka).
                  </span>
                </span>
              </label>
            )}
          </>
        )}
        {error && (
          <div role="alert" className="space-y-2 text-sm text-destructive">
            <p>{error}</p>
            {conflict && !double && (
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => {
                setDouble(true);
                void save(true);
              }}>
                Zapisz jako podwójną wizytę
              </Button>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Zapisywanie…" : block ? "Zablokuj" : note ? "Dodaj notatkę" : "Umów"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Finds a patient by name or phone; also "Zamień pacjenta" in a visit's panel (without "+ Nowy pacjent"). */
export function PatientPicker({
  patient,
  onPick,
  creating = false,
  onCreate,
  label = "Pacjent",
  autoFocus = true,
}: {
  patient: Patient | null;
  onPick: (p: Patient | null) => void;
  creating?: boolean;
  onCreate?: () => void;
  label?: string;
  /** Off where another field comes first (the note's text). */
  autoFocus?: boolean;
}) {
  const [q, setQ] = useState("");
  // The same lookup as the calendar search, so people with the same name can be told apart.
  const { answer, stale } = usePatientLookup(q);
  const results = answer?.rows;

  if (patient) {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-sm">
          <span>
            <strong>
              {patient.firstName} {patient.lastName}
            </strong>{" "}
            <span className="text-muted-foreground">{patient.phone}</span>
            {patient.medicalFlags.length > 0 && (
              <span className="ml-2 text-xs text-destructive">{patient.medicalFlags.join(", ")}</span>
            )}
          </span>
          <Button type="button" variant="link" size="sm" onClick={() => {
              setQ("");
              onPick(null);
            }}>
            Zmień
          </Button>
        </div>
        <PatientNote note={patient.description} noReminders={patient.noReminders} />
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <Label htmlFor="b-patient">{label}</Label>
      <Input
        id="b-patient"
        placeholder="Nazwisko albo telefon"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        autoFocus={autoFocus}
        autoComplete="off"
      />
      {stale && !results?.length && q.trim().length >= 2 && <p className="px-1 text-xs text-muted-foreground">Szukam…</p>}
      {!stale && answer?.error && <p className="px-1 text-xs text-destructive">Nie udało się wyszukać pacjentów.</p>}
      {!stale && !answer?.error && results?.length === 0 && (
        <p className="px-1 text-xs text-muted-foreground">Nie ma takiego pacjenta.</p>
      )}
      {results && results.length > 0 && (
        <ul
          className="max-h-64 divide-y divide-border overflow-auto rounded-md border border-border text-sm transition-opacity inert:opacity-60 inert:delay-200"
          inert={stale}
        >
          {results.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="w-full px-3 py-1.5 text-left hover:bg-muted"
                data-testid="picker-hit"
                // Pick loads the full card, so reception sees medical flags before booking.
                onClick={() =>
                  api
                    .patient(p.id)
                    .then(onPick)
                    .catch(() => onPick({ ...p, ...EMPTY_PATIENT_FIELDS }))
                }
              >
                <span className="font-medium">
                  {p.lastName} {p.firstName}
                </span>
                {p.phone && <span className="ml-2 text-muted-foreground tabular-nums">{p.phone}</span>}
                {p.birthDate && <span className="ml-2 text-xs text-muted-foreground">ur. {p.birthDate.slice(0, 4)}</span>}
                <span className="block text-xs text-muted-foreground">
                  {p.upcoming[0]
                    ? `Następna wizyta ${LAST_FMT.format(new Date(p.upcoming[0].startsAt))} · ${p.upcoming[0].staffName}`
                    : p.lastVisit
                      ? `Ostatnia wizyta ${LAST_FMT.format(new Date(p.lastVisit))}`
                      : "Bez wcześniejszych wizyt"}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!creating && onCreate && (
        <Button type="button" variant="link" size="sm" className="px-0" onClick={onCreate}>
          + Nowy pacjent
        </Button>
      )}
    </div>
  );
}
