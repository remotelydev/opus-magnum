import { MagnifyingGlassIcon } from "@heroicons/react/20/solid";
import { useEffect, useRef, useState } from "react";
import { api, STATUS_LABEL, type PatientLookup, type Site } from "../lib/api.ts";
import { siteColor, siteName } from "../lib/sites.ts";
import { toClinicTime } from "../lib/time.ts";

const visitFmt = new Intl.DateTimeFormat("pl-PL", {
  timeZone: "Europe/Warsaw",
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const dayFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "numeric", month: "short", year: "numeric" });

/**
 * The search box in the calendar bar's top right corner, as in Versum: type a name or a few digits of the
 * phone number while it rings, and see at once who it is and whether they have a visit booked. A visit
 * opens in the calendar, the name opens the patient's card.
 */
export function PatientSearch({
  sites,
  onOpenVisit,
  onOpenPatient,
}: {
  sites: Site[];
  onOpenVisit: (siteId: string, date: string, appointmentId: number) => void;
  onOpenPatient: (patientId: number) => void;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<PatientLookup[] | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) {
      setResults(null);
      setError(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      api
        .lookupPatients(text)
        .then((r) => {
          if (!live) return;
          setResults(r);
          setError(null);
        })
        .catch((e: Error) => live && setError(e.message));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);

  // A click anywhere else closes the list (the text stays, so a second look is one click away).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [open]);

  const done = () => {
    setOpen(false);
    input.current?.blur();
  };

  return (
    <div ref={box} className="relative max-sm:order-first max-sm:w-full sm:w-72 sm:max-2xl:order-2 sm:max-2xl:ml-auto" data-testid="patient-search">
      <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <input
        ref={input}
        type="search"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            if (q) setQ("");
            else done();
          } else if (e.key === "Enter" && results?.length === 1) {
            onOpenPatient(results[0]!.id);
            done();
          }
        }}
        placeholder="Szukaj pacjenta: nazwisko, telefon"
        aria-label="Szukaj pacjenta po nazwisku albo telefonie"
        autoComplete="off"
        className="h-8 w-full rounded-md border border-input bg-surface pr-2 pl-8 text-sm shadow-xs placeholder:text-muted-foreground pointer-coarse:h-10"
      />
      {open && q.trim().length >= 2 && (
        <div className="absolute right-0 z-50 mt-1.5 max-h-[70vh] w-full overflow-auto rounded-lg border border-border bg-surface text-sm shadow-lg sm:w-96" role="listbox" aria-label="Znalezieni pacjenci">
          {error && <p className="px-3 py-2 text-destructive">{error}</p>}
          {!error && results === null && <p className="px-3 py-2 text-muted-foreground">Szukam…</p>}
          {!error && results?.length === 0 && <p className="px-3 py-2 text-muted-foreground">Nie ma takiego pacjenta.</p>}
          {results && results.length > 0 && (
            <ul className="divide-y divide-border">
              {results.map((p) => (
                <li key={p.id} className="px-3 py-2" data-testid="patient-search-hit">
                  <button
                    type="button"
                    className="w-full text-left hover:underline"
                    onClick={() => {
                      onOpenPatient(p.id);
                      done();
                    }}
                    title="Otwórz kartę pacjenta"
                  >
                    <span className="font-medium">
                      {p.lastName} {p.firstName}
                    </span>
                    {p.phone && <span className="ml-2 text-muted-foreground tabular-nums">{p.phone}</span>}
                    {p.birthDate && <span className="ml-2 text-xs text-muted-foreground">ur. {p.birthDate.slice(0, 4)}</span>}
                  </button>
                  {p.upcoming.length ? (
                    <ul className="mt-1 space-y-0.5">
                      {p.upcoming.map((v) => (
                        <li key={v.id}>
                          <button
                            type="button"
                            onClick={() => {
                              onOpenVisit(v.siteId, toClinicTime(v.startsAt).date, v.id);
                              done();
                            }}
                            className="flex w-full items-center gap-1.5 rounded-sm px-1 py-0.5 text-left text-xs hover:bg-muted"
                            title="Pokaż wizytę w terminarzu"
                          >
                            <span className="size-2 shrink-0 rounded-full" style={{ background: siteColor(v.siteId) }} aria-label={siteName(sites, v.siteId)} />
                            <span className="font-medium">{visitFmt.format(new Date(v.startsAt))}</span>
                            <span className="min-w-0 truncate text-muted-foreground">
                              {v.staffName}
                              {v.serviceName ? ` · ${v.serviceName}` : ""}
                              {v.status !== "booked" ? ` · ${STATUS_LABEL[v.status]}` : ""}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Brak umówionych wizyt
                      {p.lastVisit ? ` · ostatnia wizyta ${dayFmt.format(new Date(p.lastVisit))}` : ""}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
