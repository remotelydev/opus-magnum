import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input, Label } from "@opus-magnum/dentaplus-ui/components/field";
import { EyeIcon, EyeSlashIcon } from "@heroicons/react/20/solid";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, type RequestableRole, type User } from "../lib/api.ts";
import { SignInFrame } from "./SignInFrame.tsx";

type Stage =
  | { step: "password"; notice?: string }
  | { step: "register" }
  | { step: "setup" | "verify"; user: User; canTrustDevice: boolean }
  | { step: "backupCodes"; user: User; codes: string[] };

export function Login({ onLogin, notice }: { onLogin: (user: User) => void; /** E.g. "Sesja wygasła…" above the form. */ notice?: string }) {
  const [stage, setStage] = useState<Stage>({ step: "password", notice });
  const restart = () => setStage({ step: "password" });

  if (stage.step === "register") {
    return (
      <RegisterForm
        onCancel={restart}
        onDone={() =>
          setStage({ step: "password", notice: "Prośba wysłana. Zalogujesz się, gdy administrator zatwierdzi konto." })
        }
      />
    );
  }
  if (stage.step === "password") {
    return (
      <PasswordForm
        notice={stage.notice}
        onRegister={() => setStage({ step: "register" })}
        onPassword={(result) =>
          result.twoFactor
            ? setStage({ step: result.twoFactor, user: result.user, canTrustDevice: !!result.canTrustDevice })
            : onLogin(result.user)
        }
      />
    );
  }
  if (stage.step === "backupCodes") return <BackupCodes codes={stage.codes} onDone={() => onLogin(stage.user)} />;
  if (stage.step === "setup") {
    return (
      <SetupApp
        canTrustDevice={stage.canTrustDevice}
        onEnabled={(user, codes) => (codes.length ? setStage({ step: "backupCodes", user, codes }) : onLogin(user))}
        onExpired={restart}
      />
    );
  }
  return (
    <VerifyCode
      canTrustDevice={stage.canTrustDevice}
      hasBackupCodes={stage.user.role === "admin"}
      onVerified={onLogin}
      onExpired={restart}
    />
  );
}

/*
 * A browser can put text in a field without telling React (Brave's forced paste on iPhone did). So no form here
 * holds its button back until React has seen the text: fields are read from the form on submit and checked then,
 * and they are left uncontrolled, so that a re-render does not wipe them.
 */
const field = (form: HTMLFormElement, name: string) => String(new FormData(form).get(name) ?? "");

/** The code as typed: digits only, or a backup code as it is. */
const readCode = (form: HTMLFormElement, allowBackup?: boolean) => {
  const typed = field(form, "code");
  return allowBackup ? typed.trim() : typed.replace(/\D/g, "");
};

function ErrorLine({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  ) : null;
}

function CodeInput({ allowBackup }: { allowBackup?: boolean }) {
  return (
    <div className="space-y-1">
      <Label htmlFor="code">{allowBackup ? "Kod z aplikacji albo kod awaryjny" : "Kod z aplikacji"}</Label>
      <Input
        id="code"
        name="code"
        required
        inputMode={allowBackup ? "text" : "numeric"}
        autoComplete="one-time-code"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        maxLength={allowBackup ? 12 : 6}
        placeholder="123456"
        className="text-center font-mono text-lg tracking-widest"
        onChange={(e) => {
          if (!allowBackup) e.target.value = e.target.value.replace(/\D/g, "");
        }}
        autoFocus
      />
    </div>
  );
}

function TrustDevice({ allowed, checked, onChange }: { allowed: boolean; checked: boolean; onChange: (v: boolean) => void }) {
  if (!allowed) return null;
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-0.5" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        Zapamiętaj ten komputer na 30 dni
        <span className="block text-xs text-muted-foreground">Tylko na swoim stanowisku w klinice. Na tym komputerze wystarczy wtedy hasło.</span>
      </span>
    </label>
  );
}

function useSubmit<T>(run: () => Promise<T>, onExpired: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e?: FormEvent): Promise<T | undefined> => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      return await run();
    } catch (err) {
      if ((err as { status?: number }).status === 401) onExpired();
      else setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, submit, setError };
}

function SetupApp({
  canTrustDevice,
  onEnabled,
  onExpired,
}: {
  canTrustDevice: boolean;
  onEnabled: (user: User, codes: string[]) => void;
  onExpired: () => void;
}) {
  const [qr, setQr] = useState<{ secret: string; qrSvg: string } | null>(null);
  const code = useRef("");
  const [trust, setTrust] = useState(false);
  const { error, busy, submit, setError } = useSubmit(async () => {
    const res = await api.twoFactorEnable(code.current, trust);
    onEnabled(res.user, res.backupCodes);
  }, onExpired);

  useEffect(() => {
    api
      .twoFactorSetup()
      .then(setQr)
      .catch((err) => ((err as { status?: number }).status === 401 ? onExpired() : setError((err as Error).message)));
    // Once: asking again would replace the QR code while it is being scanned.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <SignInFrame
      wide
      onSubmit={(e) => {
        e.preventDefault();
        code.current = readCode(e.currentTarget);
        if (code.current.length !== 6) return setError("Wpisz 6 cyfr z aplikacji.");
        void submit();
      }}
    >
      <div className="space-y-2 text-sm">
        <p className="font-medium">Włącz kody logowania w telefonie</p>
        <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
          <li>Zainstaluj aplikację Google Authenticator albo Microsoft Authenticator.</li>
          <li>W aplikacji dodaj konto i zeskanuj ten kod.</li>
          <li>Wpisz 6 cyfr, które pokaże aplikacja.</li>
        </ol>
      </div>
      {qr ? (
        <div className="space-y-2">
          <div className="mx-auto w-48 rounded bg-white p-2" dangerouslySetInnerHTML={{ __html: qr.qrSvg }} />
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">Nie da się zeskanować? Wpisz klucz ręcznie</summary>
            <code className="mt-1 block break-all font-mono text-foreground">{qr.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
          </details>
        </div>
      ) : (
        !error && <p className="text-sm text-muted-foreground">Przygotowuję kod…</p>
      )}
      <CodeInput />
      <TrustDevice allowed={canTrustDevice} checked={trust} onChange={setTrust} />
      <ErrorLine error={error} />
      <Button type="submit" className="h-10 w-full" disabled={busy || !qr}>
        {busy ? "Sprawdzam…" : "Włącz"}
      </Button>
    </SignInFrame>
  );
}

function VerifyCode({
  canTrustDevice,
  hasBackupCodes,
  onVerified,
  onExpired,
}: {
  canTrustDevice: boolean;
  hasBackupCodes: boolean;
  onVerified: (user: User) => void;
  onExpired: () => void;
}) {
  const code = useRef("");
  const [trust, setTrust] = useState(false);
  const { error, busy, submit, setError } = useSubmit(async () => {
    const res = await api.twoFactorVerify(code.current, trust);
    onVerified(res.user);
  }, onExpired);
  return (
    <SignInFrame
      onSubmit={(e) => {
        e.preventDefault();
        code.current = readCode(e.currentTarget, hasBackupCodes);
        const complete = /^\d{6}$/.test(code.current) || (hasBackupCodes && code.current.replace(/[^a-z0-9]/gi, "").length === 8);
        if (!complete) return setError(hasBackupCodes ? "Wpisz 6 cyfr z aplikacji albo 8 znaków kodu awaryjnego." : "Wpisz 6 cyfr z aplikacji.");
        void submit();
      }}
    >
      <p className="text-sm text-muted-foreground">
        Wpisz kod z aplikacji w telefonie.{" "}
        {hasBackupCodes ? "Bez telefonu użyj jednego z kodów awaryjnych." : "Bez telefonu poproś administratora o reset aplikacji."}
      </p>
      <CodeInput allowBackup={hasBackupCodes} />
      <TrustDevice allowed={canTrustDevice} checked={trust} onChange={setTrust} />
      <ErrorLine error={error} />
      <Button type="submit" className="h-10 w-full" disabled={busy}>
        {busy ? "Sprawdzam…" : "Zaloguj"}
      </Button>
      <Button variant="ghost" className="w-full" onClick={onExpired}>
        Wróć do hasła
      </Button>
    </SignInFrame>
  );
}

function BackupCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  return (
    <SignInFrame wide>
      <div className="space-y-1 text-sm">
        <p className="font-medium">Kody awaryjne</p>
        <p className="text-muted-foreground">
          Każdy działa raz, gdy nie masz przy sobie telefonu. Wydrukuj je albo zapisz w bezpiecznym miejscu. Nie pokażemy ich drugi raz.
        </p>
      </div>
      <ol className="grid grid-cols-2 gap-x-6 gap-y-1 font-mono text-base">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ol>
      <div className="flex gap-2 print:hidden">
        <Button variant="outline" className="flex-1" onClick={() => window.print()}>
          Drukuj
        </Button>
      </div>
      <label className="flex items-center gap-2 text-sm print:hidden">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        Mam zapisane kody
      </label>
      <Button className="w-full print:hidden" disabled={!saved} onClick={onDone}>
        Przejdź do Horarium
      </Button>
    </SignInFrame>
  );
}

/**
 * The person's own password, right after the first login of an account made on the server with a
 * temporary one. Nothing else in Horarium opens until this is done.
 */
export function ChangePassword({ user, onChanged, onLogout }: { user: User; onChanged: (user: User) => void; onLogout: () => void }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const sent = useRef({ current: "", password: "" });
  const { error, busy, submit, setError } = useSubmit(async () => {
    const res = await api.changePassword(sent.current.current, sent.current.password);
    onChanged(res.user);
  }, onLogout);
  const tooShort = password.length > 0 && password.length < 10;
  const mismatch = repeat.length > 0 && repeat !== password;
  const same = password.length > 0 && password === current;
  return (
    <SignInFrame
      wide
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        sent.current = { current: field(form, "current-password"), password: field(form, "new-password") };
        if (sent.current.password.length < 10) return setError("Nowe hasło musi mieć co najmniej 10 znaków.");
        if (sent.current.password !== field(form, "repeat-password")) return setError("Hasła się różnią.");
        if (sent.current.password === sent.current.current) return setError("Nowe hasło musi być inne niż tymczasowe.");
        void submit();
      }}
    >
      <div className="space-y-1 text-sm">
        <p className="font-medium">Ustaw własne hasło</p>
        <p className="text-muted-foreground">
          {user.name}, to konto ma hasło tymczasowe. Zanim zaczniesz pracę, wpisz je jeszcze raz i wybierz nowe, znane tylko Tobie.
        </p>
      </div>
      <input type="text" autoComplete="username" value={user.login} readOnly hidden />
      <div className="space-y-1">
        <Label htmlFor="current-password">Hasło tymczasowe</Label>
        <Input
          id="current-password"
          name="current-password"
          required
          type="password"
          autoComplete="current-password"
          onChange={(e) => setCurrent(e.target.value)}
          autoFocus
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="new-password">Nowe hasło (co najmniej 10 znaków)</Label>
        <Input id="new-password" name="new-password" required type="password" autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} />
        {tooShort && <p className="text-xs text-destructive">Za krótkie.</p>}
        {same && <p className="text-xs text-destructive">Nowe hasło musi być inne niż tymczasowe.</p>}
      </div>
      <div className="space-y-1">
        <Label htmlFor="repeat-password">Powtórz nowe hasło</Label>
        <Input id="repeat-password" name="repeat-password" required type="password" autoComplete="new-password" onChange={(e) => setRepeat(e.target.value)} />
        {mismatch && <p className="text-xs text-destructive">Hasła się różnią.</p>}
      </div>
      <ErrorLine error={error} />
      <Button type="submit" className="h-10 w-full" disabled={busy}>
        {busy ? "Zapisuję…" : "Zapisz hasło i przejdź dalej"}
      </Button>
      <Button variant="ghost" className="w-full" onClick={onLogout}>
        Wyloguj
      </Button>
    </SignInFrame>
  );
}

const ROLE_CHOICES: Array<{ id: RequestableRole; label: string }> = [
  { id: "reception", label: "Recepcja" },
  { id: "doctor", label: "Lekarz" },
  { id: "hygienist", label: "Higienistka" },
];

function RegisterForm({ onCancel, onDone }: { onCancel: () => void; onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [role, setRole] = useState<RequestableRole>("reception");
  const sent = useRef({ name: "", login: "", password: "" });
  const { error, busy, submit, setError } = useSubmit(async () => {
    await api.register({ ...sent.current, role });
    onDone();
  }, onCancel);
  const tooShort = password.length > 0 && password.length < 10;
  const mismatch = repeat.length > 0 && repeat !== password;
  return (
    <SignInFrame
      wide
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        sent.current = { name: field(form, "name"), login: field(form, "email"), password: field(form, "new-password") };
        if (sent.current.name.trim().length < 3) return setError("Wpisz imię i nazwisko.");
        if (!sent.current.login.includes("@")) return setError("Wpisz adres e-mail.");
        if (sent.current.password.length < 10) return setError("Hasło musi mieć co najmniej 10 znaków.");
        if (sent.current.password !== field(form, "repeat-password")) return setError("Hasła się różnią.");
        void submit();
      }}
    >
      <p className="text-sm text-muted-foreground">
        Załóż swoje konto. Zadziała, gdy administrator je zatwierdzi. Przy pierwszym logowaniu włączysz kody w telefonie.
      </p>
      <div className="space-y-1">
        <Label htmlFor="name">Imię i nazwisko</Label>
        <Input id="name" name="name" required autoComplete="name" autoFocus />
      </div>
      <div className="space-y-1">
        <Label htmlFor="email">E-mail (to będzie login)</Label>
        <Input
          id="email"
          name="email"
          required
          type="email"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
        />
      </div>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">Stanowisko</legend>
        <div className="flex gap-3 text-sm">
          {ROLE_CHOICES.map((r) => (
            <label key={r.id} className="flex items-center gap-1.5">
              <input type="radio" name="role" checked={role === r.id} onChange={() => setRole(r.id)} />
              {r.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="space-y-1">
        <Label htmlFor="new-password">Hasło (co najmniej 10 znaków)</Label>
        <Input id="new-password" name="new-password" required type="password" autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} />
        {tooShort && <p className="text-xs text-destructive">Za krótkie.</p>}
      </div>
      <div className="space-y-1">
        <Label htmlFor="repeat-password">Powtórz hasło</Label>
        <Input id="repeat-password" name="repeat-password" required type="password" autoComplete="new-password" onChange={(e) => setRepeat(e.target.value)} />
        {mismatch && <p className="text-xs text-destructive">Hasła się różnią.</p>}
      </div>
      <ErrorLine error={error} />
      <Button type="submit" className="h-10 w-full" disabled={busy}>
        {busy ? "Wysyłam…" : "Wyślij prośbę o konto"}
      </Button>
      <Button variant="ghost" className="w-full" onClick={onCancel}>
        Wróć do logowania
      </Button>
    </SignInFrame>
  );
}

function PasswordForm({
  onPassword,
  onRegister,
  notice,
}: {
  onPassword: (result: Awaited<ReturnType<typeof api.login>>) => void;
  onRegister: () => void;
  notice?: string;
}) {
  const [canRegister, setCanRegister] = useState(false);
  useEffect(() => {
    api
      .registerAllowed()
      .then((r) => setCanRegister(r.allowed))
      .catch(() => setCanRegister(false));
  }, []);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The fields are read from the form itself, and "Zaloguj" never waits for them to be filled: a browser can put
  // text in a field without telling React (Brave's forced paste on iPhone did), and the button stayed disabled.
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fields = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      onPassword(await api.login(String(fields.get("login")), String(fields.get("password"))));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SignInFrame onSubmit={submit}>
        {notice && (
          <p role="status" className="rounded-md bg-muted p-2 text-sm">
            {notice}
          </p>
        )}
        <div className="space-y-1">
          <Label htmlFor="login">E-mail</Label>
          <Input
            id="login"
            name="login"
            required
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="password">Hasło</Label>
          <div className="relative">
            <Input
              id="password"
              name="password"
              required
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="pr-10"
            />
            <Button
              variant="ghost"
              size="icon"
              className="absolute inset-y-0 right-1 my-auto text-muted-foreground"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? "Ukryj hasło" : "Pokaż hasło"}
              aria-pressed={showPassword}
              title={showPassword ? "Ukryj hasło" : "Pokaż hasło"}
            >
              {showPassword ? <EyeSlashIcon /> : <EyeIcon />}
            </Button>
          </div>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" className="h-10 w-full" disabled={busy}>
          {busy ? "Logowanie…" : "Zaloguj"}
        </Button>
        {canRegister && (
          <Button variant="ghost" className="w-full" onClick={onRegister}>
            Nie masz konta? Załóż je
          </Button>
        )}
    </SignInFrame>
  );
}
