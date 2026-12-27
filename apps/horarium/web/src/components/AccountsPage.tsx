import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { useCallback, useEffect, useState } from "react";
import { api, isClinical, type Account, type Staff, type User } from "../lib/api.ts";
import { sharedCards, suggestCard } from "../lib/staff-cards.ts";

const ROLE_LABEL: Record<User["role"], string> = {
  admin: "Administrator",
  reception: "Recepcja",
  doctor: "Lekarz",
  hygienist: "Higienistka",
};

const dateTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("pl-PL", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Warsaw" }) : "nigdy";

/** Admins: approve accounts asked for on clinic computers, tie doctors to their staff card, block, reset 2FA. */
export function AccountsPage({ me }: { me: User }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  // Every card, inactive too, so a tie to an old card still shows its name. Shared calendars ("Higieny") are
  // cards too: hygienists work in one column together, so their accounts are tied to it.
  const [cards, setCards] = useState<Staff[]>([]);
  // Card picked for an account waiting for approval, before it is approved.
  const [picks, setPicks] = useState<Record<number, number | null>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(() => {
    Promise.all([api.accounts(), api.staff()])
      .then(([a, s]) => {
        setAccounts(a);
        setCards(s);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const act = async (id: number, run: () => Promise<unknown>) => {
    setBusy(id);
    setError(null);
    try {
      await run();
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const pending = accounts.filter((a) => a.pending);
  const others = accounts.filter((a) => !a.pending);

  const activeCards = cards.filter((c) => c.active && c.kind === "person");
  const calendars = cards.filter((c) => c.active && c.kind === "calendar");
  const isCalendar = (id: number | null) => cards.some((c) => c.id === id && c.kind === "calendar");
  const shared = new Map([...sharedCards(accounts)].filter(([id]) => !isCalendar(id)));
  const tiedTo = new Map(
    accounts.filter((a) => a.staffId !== null && !a.pending && !isCalendar(a.staffId)).map((a) => [a.staffId!, a.name]),
  );
  const needsCard = (a: Account) => isClinical(a.role) && a.staffId === null;
  const missing = others.filter((a) => a.active && needsCard(a));
  // A pending doctor gets the card that fits their name, until the admin picks another.
  const pickFor = (a: Account) =>
    a.id in picks
      ? picks[a.id]
      : (a.staffId ??
        suggestCard(a, activeCards, accounts)?.id ??
        (a.role === "hygienist" && calendars.length === 1 ? calendars[0].id : null));

  const staffSelect = (a: Account, value: number | null, onPick: (id: number | null) => void) => {
    const current = cards.find((c) => c.id === value);
    const choices = a.role === "hygienist" ? [...calendars, ...activeCards] : activeCards;
    const options = current && !choices.includes(current) ? [...choices, current] : choices;
    return (
      <select
        className={`h-8 max-w-56 rounded-md border bg-surface px-2 text-sm ${value === null && isClinical(a.role) ? "border-destructive" : "border-input"}`}
        value={value ?? ""}
        disabled={busy === a.id || a.id === me.id}
        onChange={(e) => onPick(e.target.value ? Number(e.target.value) : null)}
        aria-label={`Karta pracownika: ${a.name}`}
      >
        <option value="">bez karty pracownika</option>
        {options.map((c) => {
          const owner = tiedTo.get(c.id);
          return (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.kind === "calendar" ? " (wspólny kalendarz)" : ""}
              {!c.active ? " (nieaktywna)" : ""}
              {owner && c.id !== value ? ` · konto: ${owner}` : ""}
            </option>
          );
        })}
      </select>
    );
  };
  const saveCard = (a: Account) => (id: number | null) => act(a.id, () => api.updateAccount(a.id, { staffId: id }));

  /** What is wrong with an account's card, in words, or null. */
  const cardProblem = (a: Account): string | null => {
    if (needsCard(a)) return "Bez karty: nie zamknie swoich wizyt i nie zobaczy swoich statystyk.";
    if (a.staffId !== null && shared.has(a.staffId))
      return `Ta sama karta co: ${shared
        .get(a.staffId)!
        .filter((n) => n !== a.name)
        .join(", ")}.`;
    if (a.staffId !== null && cards.some((c) => c.id === a.staffId && !c.active))
      return "Karta jest nieaktywna (osoba nie ma kolumny w terminarzu).";
    return null;
  };

  return (
    <div className="relative min-h-0 flex-1 overflow-auto p-3 sm:p-4 lg:px-6 lg:py-5">
      <div className="mx-auto max-w-5xl space-y-4">
        <h1 className="text-xl font-semibold tracking-tight">Konta</h1>
        <p className="text-xs text-muted-foreground">
          Recepcja i lekarze zakładają konto sami, z dowolnego miejsca („Nie masz konta? Załóż je” na ekranie logowania). Konto działa po
          zatwierdzeniu. Lekarza i higienistkę połącz z ich kartą pracownika, żeby widzieli swoje wizyty i statystyki. Administratorów
          zakłada się na serwerze.
        </p>
        {error && <p className="text-sm text-destructive">{error}</p>}
        {missing.length > 0 && (
          <p role="status" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
            {missing.length === 1 ? "1 lekarz lub higienistka nie ma" : `${missing.length} lekarzy lub higienistek nie ma`} karty
            pracownika: {missing.map((a) => a.name).join(", ")}. Wybierz ją poniżej, inaczej nie zamkną swoich wizyt. Jeśli kogoś brakuje na
            liście kart, dodaj go w „Pracownicy”.
          </p>
        )}

        {pending.length > 0 && (
          <section className="overflow-hidden rounded-lg border border-primary/40 bg-surface">
            <h2 className="border-b border-border bg-muted px-4 py-2 text-[13px] font-semibold text-foreground">
              Czekają na zatwierdzenie ({pending.length})
            </h2>
            <ul>
              {pending.map((a) => {
                const pick = pickFor(a);
                const clinical = isClinical(a.role);
                return (
                  <li key={a.id} className="flex flex-wrap items-center gap-3 border-b border-border px-3 py-2 last:border-0">
                    <div className="min-w-48 flex-1">
                      <div className="font-medium">{a.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {a.login} · {ROLE_LABEL[a.role]} · prośba {dateTime(a.requestedAt)}
                      </div>
                      {clinical && pick === null && (
                        <div className="text-xs text-destructive">Wybierz kartę pracownika, żeby mógł zamykać swoje wizyty.</div>
                      )}
                    </div>
                    {clinical && staffSelect(a, pick, (id) => setPicks((p) => ({ ...p, [a.id]: id })))}
                    <Button
                      size="sm"
                      disabled={busy === a.id}
                      onClick={() =>
                        act(a.id, () => api.updateAccount(a.id, clinical ? { active: true, staffId: pick } : { active: true }))
                      }
                    >
                      Zatwierdź
                    </Button>
                    <Button variant="ghost" size="sm" disabled={busy === a.id} onClick={() => act(a.id, () => api.rejectAccount(a.id))}>
                      Odrzuć
                    </Button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <section className="overflow-hidden rounded-lg border border-border bg-surface">
          <table className="w-full text-sm">
            <thead className="border-b border-border bg-muted text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-medium">Osoba</th>
                <th className="hidden px-4 py-2.5 font-medium md:table-cell">Karta pracownika</th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">2FA</th>
                <th className="hidden px-4 py-2.5 font-medium lg:table-cell">Ostatnie logowanie</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {others.map((a) => (
                <tr key={a.id} className={`border-b border-border last:border-0 ${a.active ? "" : "opacity-50"}`}>
                  <td className="px-4 py-2.5">
                    <div className="font-medium">
                      {a.name}
                      {a.id === me.id && <span className="text-xs font-normal text-muted-foreground"> (Ty)</span>}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {a.login} · {ROLE_LABEL[a.role]}
                      {!a.active && " · zablokowane"}
                    </div>
                    {a.role !== "admin" && a.role !== "reception" && (
                      <div className="mt-1 md:hidden">{staffSelect(a, a.staffId, (staffId) => void saveCard(a)(staffId))}</div>
                    )}
                    {a.active && cardProblem(a) && <div className="mt-0.5 text-xs text-destructive">{cardProblem(a)}</div>}
                  </td>
                  <td className="hidden px-4 py-2.5 md:table-cell">
                    {a.role === "admin" || a.role === "reception" ? "—" : staffSelect(a, a.staffId, (staffId) => void saveCard(a)(staffId))}
                  </td>
                  <td className="hidden px-4 py-2.5 text-xs sm:table-cell">{a.twoFactor ? "włączone" : "przy następnym logowaniu"}</td>
                  <td className="hidden px-4 py-2.5 text-xs text-muted-foreground lg:table-cell">{dateTime(a.lastLoginAt)}</td>
                  <td className="px-2 py-2 text-right whitespace-nowrap">
                    {a.id !== me.id && (
                      <>
                        {a.twoFactor && a.active && (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busy === a.id}
                            onClick={() => act(a.id, () => api.resetTwoFactor(a.id))}
                          >
                            Resetuj 2FA
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy === a.id}
                          onClick={() => act(a.id, () => api.updateAccount(a.id, { active: !a.active }))}
                        >
                          {a.active ? "Zablokuj" : "Odblokuj"}
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </div>
  );
}
