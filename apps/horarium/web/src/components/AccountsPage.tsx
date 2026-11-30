import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { useCallback, useEffect, useState } from "react";
import { api, type Account, type Staff, type User } from "../lib/api.ts";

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
  const [staff, setStaff] = useState<Staff[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(() => {
    Promise.all([api.accounts(), api.staff()])
      .then(([a, s]) => {
        setAccounts(a);
        setStaff(s.filter((x) => x.kind === "person" && x.active));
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

  const staffSelect = (a: Account) => (
    <select
      className="h-8 max-w-48 rounded-md border border-input bg-surface px-2 text-sm"
      value={a.staffId ?? ""}
      disabled={busy === a.id || a.id === me.id}
      onChange={(e) => act(a.id, () => api.updateAccount(a.id, { staffId: e.target.value ? Number(e.target.value) : null }))}
      aria-label={`Karta pracownika: ${a.name}`}
    >
      <option value="">bez karty pracownika</option>
      {staff.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </select>
  );

  return (
    <div className="relative min-h-0 flex-1 overflow-auto p-3 sm:p-4">
      <div className="mx-auto max-w-5xl space-y-4">
        <h1 className="text-lg font-semibold">Konta</h1>
        <p className="text-xs text-muted-foreground">
          Recepcja i lekarze zakładają konto sami („Nie masz konta? Załóż je” na ekranie logowania; spoza kliniki tylko gdy jest to włączone na serwerze). Konto działa po
          zatwierdzeniu. Lekarza i higienistkę połącz z ich kartą pracownika, żeby widzieli swoje wizyty i statystyki. Administratorów zakłada się na
          serwerze.
        </p>
        {error && <p className="text-sm text-destructive">{error}</p>}

        {pending.length > 0 && (
          <section className="overflow-hidden rounded-lg border border-primary/40 bg-surface">
            <h2 className="border-b border-border bg-muted px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Czekają na zatwierdzenie ({pending.length})
            </h2>
            <ul>
              {pending.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-3 border-b border-border px-3 py-2 last:border-0">
                  <div className="min-w-48 flex-1">
                    <div className="font-medium">{a.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {a.login} · {ROLE_LABEL[a.role]} · prośba {dateTime(a.requestedAt)}
                    </div>
                  </div>
                  {a.role !== "reception" && staffSelect(a)}
                  <Button size="sm" disabled={busy === a.id} onClick={() => act(a.id, () => api.updateAccount(a.id, { active: true }))}>
                    Zatwierdź
                  </Button>
                  <Button variant="ghost" size="sm" disabled={busy === a.id} onClick={() => act(a.id, () => api.rejectAccount(a.id))}>
                    Odrzuć
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="overflow-hidden rounded-lg border border-border bg-surface">
          <table className="w-full text-sm">
            <thead className="border-b border-border bg-muted text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-1.5 font-medium">Osoba</th>
                <th className="hidden px-3 py-1.5 font-medium md:table-cell">Karta pracownika</th>
                <th className="hidden px-3 py-1.5 font-medium sm:table-cell">2FA</th>
                <th className="hidden px-3 py-1.5 font-medium lg:table-cell">Ostatnie logowanie</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {others.map((a) => (
                <tr key={a.id} className={`border-b border-border last:border-0 ${a.active ? "" : "opacity-50"}`}>
                  <td className="px-3 py-2">
                    <div className="font-medium">
                      {a.name}
                      {a.id === me.id && <span className="text-xs font-normal text-muted-foreground"> (Ty)</span>}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {a.login} · {ROLE_LABEL[a.role]}
                      {!a.active && " · zablokowane"}
                    </div>
                  </td>
                  <td className="hidden px-3 py-2 md:table-cell">{a.role === "admin" || a.role === "reception" ? "—" : staffSelect(a)}</td>
                  <td className="hidden px-3 py-2 text-xs sm:table-cell">{a.twoFactor ? "włączone" : "przy następnym logowaniu"}</td>
                  <td className="hidden px-3 py-2 text-xs text-muted-foreground lg:table-cell">{dateTime(a.lastLoginAt)}</td>
                  <td className="px-2 py-2 text-right whitespace-nowrap">
                    {a.id !== me.id && (
                      <>
                        {a.twoFactor && a.active && (
                          <Button variant="ghost" size="sm" disabled={busy === a.id} onClick={() => act(a.id, () => api.resetTwoFactor(a.id))}>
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
