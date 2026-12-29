// "Powiadomienia" in the menu: switch notifications on for this phone or computer, try one, switch them off.
// On an iPhone it first explains adding Horarium to the home screen: Safari itself cannot get notifications.
import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Modal } from "@opus-magnum/dentaplus-ui/components/modal";
import { useEffect, useState } from "react";
import { api, type PushState } from "../lib/api.ts";
import { canInstall, currentSubscription, disablePush, enablePush, install, isIos, pushSupport } from "../lib/push.ts";

type Here = "loading" | "on" | "off" | "denied";

export function PushDialog({ onClose }: { onClose: () => void }) {
  const support = pushSupport();
  const [state, setState] = useState<PushState | null>(null);
  const [here, setHere] = useState<Here>("loading");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [installable, setInstallable] = useState(canInstall);
  /** This device's subscription, when the server has it. */
  const [endpoint, setEndpoint] = useState<string | null>(null);

  const load = async () => {
    const [server, sub] = await Promise.all([api.pushState(), currentSubscription()]);
    setState(server);
    const known = sub && server.devices.some((d) => d.endpoint === sub.endpoint) ? sub.endpoint : null;
    setEndpoint(known);
    if (support !== "ok") return setHere("off");
    if (Notification.permission === "denied") return setHere("denied");
    setHere(known ? "on" : "off");
  };

  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the dialog opens
  }, []);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się.");
    } finally {
      setBusy(false);
    }
  };

  const switchOn = () =>
    run(async () => {
      if (!state) return;
      if (!(await enablePush(state.publicKey))) {
        setHere(Notification.permission === "denied" ? "denied" : "off");
        return;
      }
      await load();
      setNote("Włączone. Wyślij próbne, żeby zobaczyć, jak wygląda.");
    });

  const switchOff = () =>
    run(async () => {
      await disablePush();
      await load();
      setNote("Wyłączone na tym urządzeniu.");
    });

  const test = () =>
    run(async () => {
      const r = await api.pushTest();
      setNote(
        r.sent
          ? "Wysłane. Powinno pojawić się za kilka sekund (na komputerze także, gdy to okno jest otwarte)."
          : "Nie było dokąd wysłać: włącz powiadomienia jeszcze raz.",
      );
      if (r.removed) await load();
    });

  const others = state?.devices.filter((d) => d.endpoint !== endpoint) ?? [];

  return (
    <Modal title="Powiadomienia" onClose={onClose}>
      <div className="flex flex-col gap-4 text-sm">
        <p className="text-muted-foreground">
          Gdy bot telefoniczny zaproponuje wizytę w Twoim terminarzu, dostaniesz powiadomienie z dniem, godziną i placówką. Dotknięcie
          otwiera tę wizytę. Nazwiska pacjenta w powiadomieniu nie ma: widać je dopiero po zalogowaniu.
        </p>

        {state && !state.inCalendar && (
          <p className="rounded-md bg-muted px-3 py-2">
            Twoje konto nie jest przypisane do osoby w terminarzu, więc propozycje bota do Ciebie nie trafią. Administrator ustawia to w
            Ustawienia → Konta. Próbne powiadomienie działa i tak.
          </p>
        )}

        {support === "install-first" && (
          <div className="flex flex-col gap-2">
            <p className="font-medium">Na iPhonie najpierw dodaj Horarium do ekranu początkowego:</p>
            <ol className="list-decimal space-y-1 pl-5">
              <li>W Safari dotknij przycisku Udostępnij (kwadrat ze strzałką w górę).</li>
              <li>Wybierz „Do ekranu początkowego”, potem „Dodaj”.</li>
              <li>Otwórz Horarium z nowej ikony, zaloguj się i wróć tutaj (menu → Powiadomienia).</li>
            </ol>
            <p className="text-muted-foreground">Potrzebny jest iOS 16.4 lub nowszy.</p>
          </div>
        )}

        {support === "unsupported" && <p>Ta przeglądarka nie obsługuje powiadomień. Na telefonie użyj Chrome (Android) albo Safari (iPhone).</p>}

        {support === "ok" && here === "denied" && (
          <p className="rounded-md bg-muted px-3 py-2">
            Powiadomienia są zablokowane dla Horarium.{" "}
            {isIos()
              ? "Włącz je w Ustawieniach iPhone’a: Powiadomienia → Horarium → Zezwalaj na powiadomienia."
              : "Włącz je w ustawieniach strony w przeglądarce (ikona obok adresu), potem otwórz to okno jeszcze raz."}
          </p>
        )}

        {support === "ok" && here === "off" && (
          <Button onClick={switchOn} disabled={busy || !state} className="self-start">
            Włącz powiadomienia na tym urządzeniu
          </Button>
        )}

        {support === "ok" && here === "on" && (
          <div className="flex flex-col gap-3">
            <p className="font-medium text-primary">Włączone na tym urządzeniu.</p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={test} disabled={busy}>
                Wyślij próbne
              </Button>
              <Button variant="outline" onClick={switchOff} disabled={busy}>
                Wyłącz na tym urządzeniu
              </Button>
            </div>
          </div>
        )}

        {installable && support === "ok" && !isIos() && (
          <Button
            variant="outline"
            className="self-start"
            disabled={busy}
            onClick={() => void install().then(() => setInstallable(canInstall()))}
          >
            Dodaj Horarium do ekranu głównego
          </Button>
        )}

        {others.length > 0 && (
          <p className="text-muted-foreground">
            {here === "on" ? "Także na: " : "Włączone na: "}
            {others.map((d) => d.device ?? "urządzenie").join(", ")}.
          </p>
        )}

        {note && (
          <p role="status" className="text-foreground">
            {note}
          </p>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}

