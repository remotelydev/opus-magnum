import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api, STATUS_LABEL, type Appointment, type Patient, type PatientCardDetails, type PhoneConsultation, type Site, type Staff } from "../lib/api.ts";
import { surfaceLabel } from "../lib/dental.ts";
import { formatMoney } from "../lib/money.ts";
import { DEFAULT_PRINT_OPTIONS, formatAddress, hasPayments, paidTotal, printVisits, type PrintOptions } from "../lib/patient-print.ts";
import { siteName } from "../lib/sites.ts";
import { formatMinutes, toClinicTime } from "../lib/time.ts";

type PrintCard = Patient & PatientCardDetails & { appointments: Appointment[] };

interface Props {
  patientId: number;
  staff: Staff[];
  sites: Site[];
  /** Who prints, for the footer. */
  printedBy: string;
  onClose: () => void;
}

const dayFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric" });
/** "06.03.2025" from a clinic date ("2025-03-06") or the start of an ISO date. */
const formatDate = (iso: string) => dayFmt.format(new Date(`${iso.slice(0, 10)}T12:00:00Z`));
const stampFmt = new Intl.DateTimeFormat("pl-PL", {
  timeZone: "Europe/Warsaw",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/**
 * The patient card as a printout (A4): personal details, the note, medical flags, the treatment history
 * with what was done at each visit and the doctor's description, the upcoming visits and Versum's dental
 * diagram. Shown first as a preview with a few options; "Drukuj" prints only the sheet.
 *
 * The card is loaded again from its own address, which the server logs as a printout (RODO: who took
 * a paper copy of which patient's data). Amounts appear only when the server sends them, i.e. for
 * admins and doctors, as on the card itself.
 */
export function PatientPrint({ patientId, staff, sites, printedBy, onClose }: Props) {
  const [card, setCard] = useState<PrintCard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opts, setOpts] = useState<PrintOptions>(DEFAULT_PRINT_OPTIONS);
  const [printedAt] = useState(() => new Date());

  useEffect(() => {
    let current = true;
    api
      .patientPrint(patientId)
      .then((c) => current && setCard(c))
      .catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [patientId]);

  // While the preview is open the rest of the app is left out of the printout (see styles.css).
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("printing-card");
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      root.classList.remove("printing-card");
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  // The browser offers the title as the PDF's file name.
  useEffect(() => {
    if (!card) return;
    const before = document.title;
    document.title = `Karta pacjenta ${card.lastName} ${card.firstName}`;
    return () => {
      document.title = before;
    };
  }, [card]);

  const paymentsSent = card ? hasPayments(card.appointments) : false;
  const toggle = (key: keyof PrintOptions, label: string) => (
    <label className="flex items-center gap-1.5">
      <input type="checkbox" checked={opts[key]} onChange={(e) => setOpts({ ...opts, [key]: e.target.checked })} />
      {label}
    </label>
  );

  return createPortal(
    <div className="patient-print fixed inset-0 z-50 overflow-auto bg-muted" role="dialog" aria-modal="true" aria-label="Wydruk karty pacjenta">
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-surface px-4 py-2 text-sm print:hidden">
        <span className="font-medium">Wydruk karty pacjenta</span>
        {card && (
          <>
            {toggle("withUpcoming", "Umówione wizyty")}
            {toggle("withCancelled", "Odwołane i nieodbyte")}
            {card.dentalEntries.length > 0 && toggle("withDental", "Diagram uzębienia")}
            {paymentsSent && toggle("withPayments", "Kwoty")}
          </>
        )}
        <div className="ml-auto flex gap-2">
          <Button size="sm" onClick={() => window.print()} disabled={!card} autoFocus>
            Drukuj
          </Button>
          <Button size="sm" variant="outline" onClick={onClose}>
            Zamknij
          </Button>
        </div>
      </div>
      <div className="print-sheet mx-auto my-6 w-[210mm] max-w-full bg-white p-[15mm] text-[10pt] leading-snug text-neutral-900 shadow-md">
        {error && <p className="text-red-700">{error}</p>}
        {!card && !error && <p className="text-neutral-500">Ładowanie…</p>}
        {card && (
          <Sheet
            card={card}
            staff={staff}
            sites={sites}
            opts={{ ...opts, withPayments: opts.withPayments && paymentsSent }}
            printedBy={printedBy}
            printedAt={printedAt}
          />
        )}
      </div>
    </div>,
    document.body,
  );
}

const NOT_HELD = new Set<Appointment["status"]>(["cancelled", "deleted", "no_show"]);
const GENDER = { female: "kobieta", male: "mężczyzna" } as const;

function Sheet({
  card,
  staff,
  sites,
  opts,
  printedBy,
  printedAt,
}: {
  card: PrintCard;
  staff: Staff[];
  sites: Site[];
  opts: PrintOptions;
  printedBy: string;
  printedAt: Date;
}) {
  const { past, upcoming } = useMemo(() => printVisits(card.appointments, printedAt.getTime(), opts), [card, opts, printedAt]);
  // Phone consultations are part of the record: always printed, among the visits by when the call took place.
  const calls = card.phoneConsultations ?? [];
  const address = formatAddress(card);
  const details: [string, ReactNode][] = [
    ["Imię i nazwisko", `${card.firstName} ${card.lastName}`],
    ["PESEL", card.pesel],
    ["Data urodzenia", card.birthDate ? formatDate(card.birthDate) : null],
    ["Płeć", card.gender ? GENDER[card.gender] : null],
    ["Telefon", card.phone],
    ["E-mail", card.email],
    ["Adres", address || null],
    ["Numer karty", card.cardNumber],
  ];
  const total = opts.withPayments ? paidTotal(past.flatMap((a) => a.payments ?? [])) : 0;

  return (
    <article className="space-y-5">
      <header className="flex items-end justify-between gap-4 border-b-2 border-neutral-900 pb-2">
        <div>
          <p className="text-[9pt] uppercase tracking-wide text-neutral-600">DentaPlus+</p>
          <h1 className="text-[16pt] font-semibold leading-tight">Karta pacjenta</h1>
        </div>
        <p className="text-right text-[9pt] text-neutral-600">
          Wydruk z dnia {stampFmt.format(printedAt)}
          {card.cardNumber && (
            <>
              <br />
              Nr karty: {card.cardNumber}
            </>
          )}
        </p>
      </header>

      <section>
        <h2 className="print-h2">Dane pacjenta</h2>
        <dl className="grid grid-cols-[max-content_1fr_max-content_1fr] gap-x-3 gap-y-0.5">
          {details
            .filter(([, value]) => Boolean(value))
            .map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-neutral-600">{label}</dt>
                <dd className={label === "Imię i nazwisko" ? "font-semibold" : ""}>{value}</dd>
              </div>
            ))}
        </dl>
      </section>

      {card.medicalFlags.length > 0 && (
        <section className="rounded border border-neutral-900 px-3 py-2">
          <h2 className="font-semibold">Uwagi medyczne</h2>
          <p>{card.medicalFlags.join(", ")}</p>
        </section>
      )}

      {(card.description || card.notes) && (
        <section className="space-y-2">
          {card.description && (
            <div>
              <h2 className="print-h2">Notatka o pacjencie</h2>
              <p className="whitespace-pre-line">{card.description}</p>
            </div>
          )}
          {card.notes && (
            <div>
              <h2 className="print-h2">Inne uwagi</h2>
              <p className="whitespace-pre-line">{card.notes}</p>
            </div>
          )}
        </section>
      )}

      <section>
        <h2 className="print-h2">
          Historia leczenia ({past.length}){calls.length > 0 && <> · porady telefoniczne ({calls.length})</>}
        </h2>
        {past.length || calls.length ? (
          <VisitTable visits={past} calls={calls} staff={staff} sites={sites} withPayments={opts.withPayments} total={total} />
        ) : (
          <p className="text-neutral-600">Brak wizyt.</p>
        )}
      </section>

      {opts.withUpcoming && (
        <section>
          <h2 className="print-h2">Umówione wizyty ({upcoming.length})</h2>
          {upcoming.length ? (
            <VisitTable visits={upcoming} staff={staff} sites={sites} withPayments={false} />
          ) : (
            <p className="text-neutral-600">Brak.</p>
          )}
        </section>
      )}

      {opts.withDental && card.dentalEntries.length > 0 && (
        <section>
          <h2 className="print-h2">Diagram uzębienia (Versum)</h2>
          <table className="print-table">
            <thead>
              <tr>
                <th className="w-[20mm]">Data</th>
                <th className="w-[22mm]">Ząb</th>
                <th>Rozpoznanie</th>
                <th>Leczenie</th>
                <th>Lekarz</th>
                <th>Opis</th>
              </tr>
            </thead>
            <tbody>
              {[...card.dentalEntries].reverse().map((e) => (
                <tr key={e.id}>
                  <td className="tabular-nums">{formatDate(toClinicTime(e.recordedAt).date)}</td>
                  <td>
                    {e.tooth}
                    {surfaceLabel(e.tooth, e.surface) && <span className="text-neutral-600"> · {surfaceLabel(e.tooth, e.surface)}</span>}
                  </td>
                  <td>{e.diagnosis ?? "—"}</td>
                  <td>{e.treatment ?? "—"}</td>
                  <td>{e.doctorName ?? "—"}</td>
                  <td className="whitespace-pre-line">{e.description ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <footer className="border-t border-neutral-400 pt-2 text-[8pt] text-neutral-600">
        Wydrukował(a): {printedBy}, {stampFmt.format(printedAt)}. Dokument zawiera dane osobowe i dane o stanie zdrowia
        pacjenta. Przechowywać i przekazywać zgodnie z zasadami ochrony danych (RODO); niepotrzebny wydruk zniszczyć.
      </footer>
    </article>
  );
}

function VisitTable({
  visits,
  calls = [],
  staff,
  sites,
  withPayments,
  total = 0,
}: {
  visits: Appointment[];
  /** Phone consultations, put among the visits oldest first. */
  calls?: PhoneConsultation[];
  staff: Staff[];
  sites: Site[];
  withPayments: boolean;
  total?: number;
}) {
  const doctor = (id: number) => staff.find((s) => s.id === id)?.name ?? "—";
  return (
    <table className="print-table">
      <thead>
        <tr>
          <th className="w-[24mm]">Data</th>
          <th className="w-[34mm]">Lekarz, placówka</th>
          <th>Usługi i opis</th>
          {withPayments && <th className="w-[24mm] text-right">Kwota</th>}
        </tr>
      </thead>
      <tbody>
        {[
          ...visits.map((visit) => ({ at: visit.startsAt, visit })),
          ...calls.map((call) => ({ at: call.calledAt, call })),
        ]
          .sort((x, y) => Date.parse(x.at) - Date.parse(y.at))
          .map((row) => {
            if ("call" in row) {
              const c = row.call;
              const t = toClinicTime(c.calledAt);
              return (
                <tr key={`phone-${c.id}`} data-testid="print-phone-consultation">
                  <td className="tabular-nums">
                    {formatDate(t.date)}
                    <br />
                    <span className="text-neutral-600">{formatMinutes(t.minutes)}</span>
                  </td>
                  <td>{c.staffName ?? "—"}</td>
                  <td className="space-y-0.5">
                    <p className="font-medium">Porada telefoniczna</p>
                    <p className="whitespace-pre-line">{c.description}</p>
                  </td>
                  {withPayments && <td />}
                </tr>
              );
            }
            const a = row.visit;
            const t = toClinicTime(a.startsAt);
            const what = a.services?.length ? a.services.join(", ") : (a.serviceName ?? a.title ?? "Wizyta");
            return (
              <tr key={a.id}>
                <td className="tabular-nums">
                  {formatDate(t.date)}
                  <br />
                  <span className="text-neutral-600">{formatMinutes(t.minutes)}</span>
                </td>
                <td>
                  {doctor(a.staffId)}
                  <br />
                  <span className="text-neutral-600">{siteName(sites, a.siteId)}</span>
                </td>
                <td className="space-y-0.5">
                  <p>
                    <span className="font-medium">{what}</span>
                    {NOT_HELD.has(a.status) && <span className="text-neutral-600"> · {STATUS_LABEL[a.status].toLowerCase()}</span>}
                  </p>
                  {a.treatmentNotes && <p className="whitespace-pre-line">{a.treatmentNotes}</p>}
                  {a.notes && <p className="whitespace-pre-line text-neutral-600">Notatka: {a.notes}</p>}
                </td>
                {withPayments && (
                  <td className="text-right tabular-nums">
                    {a.payments?.map((p, i) => (
                      <span key={i} className="block">
                        {formatMoney(p.amount)}
                        <span className="block text-[8pt] text-neutral-600">{p.methodLabel ?? p.method}</span>
                      </span>
                    ))}
                  </td>
                )}
              </tr>
            );
          })}
      </tbody>
      {withPayments && total > 0 && (
        <tfoot>
          <tr>
            <td colSpan={3} className="text-right font-medium">
              Razem
            </td>
            <td className="text-right font-semibold tabular-nums">{formatMoney(total)}</td>
          </tr>
        </tfoot>
      )}
    </table>
  );
}
