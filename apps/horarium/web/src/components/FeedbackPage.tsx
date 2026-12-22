// "Pomysły i uwagi": everyone on the staff writes an idea or a problem, with screenshots (pasted straight from
// the clipboard with Ctrl+V) or a short screen recording, and reads what the others wrote. An admin answers each
// post: "W trakcie", "Wdrożone", or "Nie będziemy robić" with the reason. Under each post anyone comments: the admin
// asks what exactly was meant, the author answers; replies new to this login are marked until the page is opened.
import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  api,
  feedbackFileUrl,
  MAX_FEEDBACK_FILE_MB,
  type FeedbackComment,
  type FeedbackKind,
  type FeedbackPost,
  type FeedbackStatus,
  type User,
} from "../lib/api.ts";
import { formatSize } from "../lib/attachments.ts";
import { checkFeedbackFiles, FEEDBACK_KIND_LABEL, FEEDBACK_STATUS_LABEL, pastedName, splitPosts } from "../lib/feedback.ts";

const when = new Intl.DateTimeFormat("pl-PL", {
  timeZone: "Europe/Warsaw",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(" ");

const STATUS_CLASS: Record<FeedbackStatus, string> = {
  new: "bg-status-booked border-status-booked-accent text-status-booked-foreground",
  in_progress: "bg-status-no-show border-status-no-show-accent text-status-no-show-foreground",
  done: "bg-status-confirmed border-status-confirmed-accent text-status-confirmed-foreground",
  rejected: "bg-status-done border-status-done-accent text-status-done-foreground",
};

interface Pending {
  file: File;
  /** A preview of a picture or recording before it is sent. */
  url: string;
}

export function FeedbackPage({ user, onCountChanged }: { user: User; onCountChanged?: () => void }) {
  const [posts, setPosts] = useState<FeedbackPost[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"open" | "closed">("open");
  const admin = user.role === "admin";

  // The list is read, then marked as seen: the menu's green "NEW" and its number of new replies go away, while
  // the replies stay marked "nowy" on the page until it is opened again.
  const load = useCallback(() => {
    api
      .feedback()
      .then((p) => {
        setPosts(p);
        setError(null);
        return api.feedbackSeen();
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => onCountChanged?.());
  }, [onCountChanged]);
  useEffect(() => load(), [load]);

  // Marks once read stay marked while the page is open, even after it reloads the list for a new comment.
  const [unread, setUnread] = useState<Set<number>>(new Set());
  useEffect(() => {
    if (!posts) return;
    setUnread((was) => new Set([...was, ...posts.flatMap((p) => p.comments.filter((c) => c.unread).map((c) => c.id))]));
  }, [posts]);

  const { open, closed } = splitPosts(posts ?? []);
  const shown = tab === "open" ? open : closed;
  const withNew = (list: FeedbackPost[]) => list.filter((p) => p.comments.some((c) => unread.has(c.id))).length;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-5 p-4">
        <header className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">Pomysły i uwagi</h1>
          <p className="text-sm text-muted-foreground">
            Masz pomysł, co ułatwiłoby pracę, albo coś nie działa jak trzeba? Napisz tutaj i dołącz zrzut ekranu lub krótki film.
            Wszyscy widzą wpisy, a administrator odpowiada na każdy.
          </p>
        </header>

        <NewPost onAdded={load} />
        <WindowsHowTo />

        <section className="space-y-3">
          <div className="flex gap-1 border-b border-border" role="tablist" aria-label="Wpisy">
            {(
              [
                ["open", `Otwarte (${open.length})`, withNew(open)],
                ["closed", `Wdrożone i odrzucone (${closed.length})`, withNew(closed)],
              ] as const
            ).map(([id, label, fresh]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={cx(
                  "-mb-px border-b-2 px-3 py-2 text-sm",
                  tab === id ? "border-primary font-medium text-primary" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
                {fresh > 0 && (
                  <span className="ml-1.5 rounded-full bg-primary px-1.5 py-px text-[11px] font-medium text-primary-foreground">
                    {fresh === 1 ? "nowa odpowiedź" : `nowe odpowiedzi: ${fresh}`}
                  </span>
                )}
              </button>
            ))}
          </div>
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          {posts === null && !error && <p className="text-sm text-muted-foreground">Wczytywanie…</p>}
          {posts !== null && shown.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {tab === "open" ? "Nie ma otwartych wpisów. Śmiało dodaj pierwszy." : "Nic jeszcze nie zostało wdrożone ani odrzucone."}
            </p>
          )}
          <ul className="space-y-3">
            {shown.map((p) => (
              <li key={p.id}>
                <PostCard post={p} user={user} admin={admin} unread={unread} onChanged={load} />
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

function NewPost({ onAdded }: { onAdded: () => void }) {
  const [kind, setKind] = useState<FeedbackKind>("idea");
  const [body, setBody] = useState("");
  const [files, setFiles] = useState<Pending[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [progress, setProgress] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const filesRef = useRef(files);
  filesRef.current = files;

  const add = useCallback((list: File[]) => {
    if (!list.length) return;
    const { ok, errors: refused } = checkFeedbackFiles(filesRef.current.length, list);
    setErrors(refused);
    setSent(false);
    setFiles((was) => [...was, ...ok.map((i) => ({ file: list[i]!, url: URL.createObjectURL(list[i]!) }))]);
  }, []);

  // A screenshot taken with Win+Shift+S is pasted with Ctrl+V anywhere on the page; text pastes as usual.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const pasted = [...(e.clipboardData?.files ?? [])];
      if (!pasted.length) return;
      e.preventDefault();
      const at = new Date();
      add(
        pasted.map((f, n) =>
          f.type.startsWith("image/") && /^image\.\w+$/i.test(f.name) ? new File([f], pastedName(f.type, at, n), { type: f.type }) : f,
        ),
      );
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [add]);
  useEffect(() => () => filesRef.current.forEach((f) => URL.revokeObjectURL(f.url)), []);

  const remove = (i: number) =>
    setFiles((was) => {
      URL.revokeObjectURL(was[i]!.url);
      return was.filter((_, j) => j !== i);
    });

  async function submit() {
    if (!body.trim() || progress) return;
    setErrors([]);
    setProgress("Wysyłanie wpisu…");
    try {
      const { id } = await api.createFeedback({ kind, body });
      const failed: string[] = [];
      for (const [i, p] of files.entries()) {
        setProgress(`Wysyłanie pliku ${i + 1} z ${files.length}: ${p.file.name}`);
        try {
          await api.addFeedbackFile(id, p.file);
        } catch (e) {
          failed.push(`${p.file.name}: ${(e as Error).message}`);
        }
      }
      files.forEach((f) => URL.revokeObjectURL(f.url));
      setFiles([]);
      setBody("");
      setKind("idea");
      setErrors(failed.map((f) => `Nie dodano: ${f}`));
      setSent(true);
      onAdded();
    } catch (e) {
      setErrors([(e as Error).message]);
    } finally {
      setProgress(null);
    }
  }

  return (
    <section
      className={cx(
        "space-y-3 rounded-lg border border-border bg-surface p-4",
        dragging && "outline-2 outline-dashed outline-primary",
      )}
      aria-label="Nowy wpis"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        add([...e.dataTransfer.files]);
      }}
    >
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Rodzaj wpisu">
        {(Object.keys(FEEDBACK_KIND_LABEL) as FeedbackKind[]).map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={kind === k}
            onClick={() => setKind(k)}
            className={cx(
              "rounded-full border px-3 py-1 text-sm",
              kind === k ? "border-primary bg-primary-soft font-medium text-primary" : "border-input text-muted-foreground hover:bg-muted",
            )}
          >
            {k === "idea" ? "💡 " : "🐞 "}
            {FEEDBACK_KIND_LABEL[k]}
          </button>
        ))}
      </div>
      <textarea
        rows={4}
        value={body}
        maxLength={5000}
        onChange={(e) => {
          setBody(e.target.value);
          setSent(false);
        }}
        placeholder={
          kind === "idea"
            ? "Co by Ci ułatwiło pracę? Np. „Przy umawianiu wizyty chciałabym od razu widzieć numer telefonu pacjenta”."
            : "Co się stało i gdzie? Np. „Po kliknięciu Zapisz na karcie pacjenta nic się nie dzieje”."
        }
        aria-label="Treść wpisu"
        className="w-full rounded-md border border-input bg-surface px-3 py-2 text-sm shadow-xs"
      />

      {files.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {files.map((p, i) => (
            <li key={p.url} className="relative w-32 text-xs">
              {p.file.type.startsWith("image/") ? (
                <img src={p.url} alt={p.file.name} className="aspect-video w-full rounded-md border border-border object-cover" />
              ) : p.file.type.startsWith("video/") ? (
                <video src={p.url} muted className="aspect-video w-full rounded-md border border-border bg-black object-cover" />
              ) : (
                <div className="flex aspect-video w-full items-center justify-center rounded-md border border-border bg-muted">plik</div>
              )}
              <p className="truncate text-muted-foreground" title={p.file.name}>
                {p.file.name} · {formatSize(p.file.size)}
              </p>
              <button
                type="button"
                onClick={() => remove(i)}
                aria-label={`Usuń ${p.file.name}`}
                className="absolute top-1 right-1 flex size-6 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={!body.trim() || progress !== null} onClick={submit}>
          {progress ? "Wysyłanie…" : "Wyślij"}
        </Button>
        <Button variant="outline" disabled={progress !== null} onClick={() => input.current?.click()}>
          Dodaj zrzut lub film
        </Button>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          accept="image/*,video/*,.pdf"
          onChange={(e) => {
            const list = [...(e.target.files ?? [])];
            e.target.value = "";
            add(list);
          }}
        />
        <span className="text-xs text-muted-foreground">
          {progress ?? (
            <>
              albo wklej zrzut ekranu (<Kbd>Ctrl</Kbd> + <Kbd>V</Kbd>) lub przeciągnij plik tutaj · film do {MAX_FEEDBACK_FILE_MB} MB
            </>
          )}
        </span>
      </div>
      {sent && (
        <p className="rounded-md bg-primary-soft px-3 py-2 text-sm" role="status">
          Dziękujemy! Wpis jest na liście poniżej.
        </p>
      )}
      {errors.length > 0 && (
        <ul className="space-y-0.5 text-sm text-destructive" role="alert">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-input bg-muted px-1 py-px font-mono text-[11px] text-foreground">{children}</kbd>;
}

/** How to take a screenshot and a short recording on the clinic's Windows computers. */
function WindowsHowTo() {
  return (
    <details className="rounded-lg border border-border bg-surface p-4 text-sm">
      <summary className="cursor-pointer font-medium">Jak zrobić zrzut ekranu albo krótki film na Windowsie</summary>
      <div className="mt-3 grid gap-5 sm:grid-cols-2">
        <div className="space-y-2">
          <h2 className="font-semibold">📸 Zrzut ekranu</h2>
          <ol className="list-decimal space-y-1.5 pl-5">
            <li>
              Naciśnij razem <Kbd>Win</Kbd> + <Kbd>Shift</Kbd> + <Kbd>S</Kbd>. Ekran lekko przyciemnieje.
            </li>
            <li>Zaznacz myszką fragment ekranu, który chcesz pokazać. Na górze możesz też wybrać całe okno albo cały ekran.</li>
            <li>
              Wróć na tę stronę i naciśnij <Kbd>Ctrl</Kbd> + <Kbd>V</Kbd>. Zrzut sam doda się do wpisu.
            </li>
          </ol>
          <p className="text-muted-foreground">
            Na zrzucie możesz coś zaznaczyć: kliknij powiadomienie w prawym dolnym rogu, które pojawi się po zrzucie, i użyj pisaka.
            Potem skopiuj (<Kbd>Ctrl</Kbd> + <Kbd>C</Kbd>) i wklej tutaj.
          </p>
        </div>
        <div className="space-y-2">
          <h2 className="font-semibold">🎬 Krótki film (Windows 11)</h2>
          <ol className="list-decimal space-y-1.5 pl-5">
            <li>
              Naciśnij razem <Kbd>Win</Kbd> + <Kbd>Shift</Kbd> + <Kbd>R</Kbd>. Jeśli nic się nie stanie, otwórz z menu Start „Narzędzie
              Wycinanie” i kliknij ikonę kamery.
            </li>
            <li>Zaznacz fragment ekranu i kliknij „Start”. Nagrywanie ruszy po 3 sekundach.</li>
            <li>Pokaż, co robisz krok po kroku. Na koniec kliknij czerwony kwadrat (Zatrzymaj).</li>
            <li>
              Film zapisze się w folderze <b>Wideo → Nagrania ekranu</b> (jeśli nie, kliknij w okienku ikonę dyskietki i zapisz go). Kliknij
              wyżej „Dodaj zrzut lub film” i wybierz go albo przeciągnij plik na formularz.
            </li>
          </ol>
          <p className="text-muted-foreground">
            Inny sposób (także Windows 10): <Kbd>Win</Kbd> + <Kbd>Alt</Kbd> + <Kbd>R</Kbd> nagrywa okno przeglądarki, ten sam skrót kończy
            nagrywanie. Film jest w <b>Wideo → Przechwytywanie</b>. Wystarczy kilkanaście sekund.
          </p>
        </div>
      </div>
    </details>
  );
}

function PostCard({
  post,
  user,
  admin,
  unread,
  onChanged,
}: {
  post: FeedbackPost;
  user: User;
  admin: boolean;
  unread: Set<number>;
  onChanged: () => void;
}) {
  const [answering, setAnswering] = useState<FeedbackStatus | null>(null);
  const [answer, setAnswer] = useState(post.answer ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const photos = post.attachments.filter((a) => a.kind === "photo");
  const videos = post.attachments.filter((a) => a.kind === "video");
  const files = post.attachments.filter((a) => a.kind === "file");
  const canDelete = admin || (post.authorId === user.id && post.status === "new");

  async function save(status: FeedbackStatus, text: string | null) {
    setBusy(true);
    setError(null);
    try {
      await api.answerFeedback(post.id, status, text);
      setAnswering(null);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm("Usunąć ten wpis razem z jego plikami?")) return;
    try {
      await api.deleteFeedback(post.id);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const start = (status: FeedbackStatus) => {
    setAnswer(post.answer ?? "");
    setAnswering(status);
    setError(null);
  };

  return (
    <article className="space-y-3 rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className={cx("inline-flex items-center rounded-sm border-l-4 px-1.5 py-0.5", STATUS_CLASS[post.status])}>
          {FEEDBACK_STATUS_LABEL[post.status]}
        </span>
        <span className="rounded-full border border-border px-2 py-0.5 text-muted-foreground">
          {post.kind === "idea" ? "💡 " : "🐞 "}
          {FEEDBACK_KIND_LABEL[post.kind]}
        </span>
        <span className="text-muted-foreground">
          {post.authorName ?? "konto usunięte"} · {when.format(new Date(post.createdAt))}
        </span>
        {canDelete && (
          <button type="button" onClick={remove} className="ml-auto text-destructive underline-offset-2 hover:underline">
            usuń
          </button>
        )}
      </div>
      <p className="text-sm whitespace-pre-wrap">{post.body}</p>

      {photos.length > 0 && (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
          {photos.map((a) => (
            <li key={a.id}>
              <a href={feedbackFileUrl(post.id, a.id)} target="_blank" rel="noreferrer" title="Otwórz w pełnym rozmiarze">
                <img
                  src={feedbackFileUrl(post.id, a.id)}
                  alt={a.name}
                  loading="lazy"
                  className="aspect-video w-full rounded-md border border-border bg-muted object-cover"
                />
              </a>
            </li>
          ))}
        </ul>
      )}
      {videos.map((a) => (
        <div key={a.id} className="space-y-1">
          <video controls preload="metadata" src={feedbackFileUrl(post.id, a.id)} className="max-h-80 w-full max-w-xl rounded-md bg-black" />
          <p className="text-xs text-muted-foreground">
            {a.name} · {formatSize(a.size)} ·{" "}
            <a href={feedbackFileUrl(post.id, a.id, true)} className="underline-offset-2 hover:underline">
              pobierz
            </a>
          </p>
        </div>
      ))}
      {files.length > 0 && (
        <ul className="space-y-1 text-sm">
          {files.map((a) => (
            <li key={a.id}>
              <a href={feedbackFileUrl(post.id, a.id)} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
                {a.name}
              </a>{" "}
              <span className="text-xs text-muted-foreground">{formatSize(a.size)}</span>
            </li>
          ))}
        </ul>
      )}

      {post.answer && post.status !== "new" && (
        <div className="rounded-md border-l-4 border-primary bg-primary-soft px-3 py-2 text-sm">
          <p className="text-xs font-medium text-primary">
            {post.status === "rejected" ? "Dlaczego nie" : "Odpowiedź"}
            {post.answeredByName && ` · ${post.answeredByName}`}
            {post.answeredAt && ` · ${when.format(new Date(post.answeredAt))}`}
          </p>
          <p className="whitespace-pre-wrap">{post.answer}</p>
        </div>
      )}

      <Comments post={post} user={user} admin={admin} unread={unread} onChanged={onChanged} />

      {admin && answering === null && (
        <div className="flex flex-wrap gap-2 border-t border-border pt-3">
          {post.status !== "in_progress" && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => save("in_progress", post.answer)}>
              W trakcie
            </Button>
          )}
          {post.status !== "done" && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => start("done")}>
              Wdrożone
            </Button>
          )}
          {post.status !== "rejected" && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => start("rejected")}>
              Nie będziemy robić
            </Button>
          )}
          {post.status !== "new" && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => save("new", null)}>
              Przywróć jako nowe
            </Button>
          )}
        </div>
      )}
      {admin && answering !== null && (
        <div className="space-y-2 border-t border-border pt-3">
          <label className="block text-sm font-medium" htmlFor={`answer-${post.id}`}>
            {answering === "rejected" ? "Dlaczego tego nie zrobimy? (autor zobaczy ten powód)" : "Odpowiedź (nieobowiązkowa), np. co się zmieniło"}
          </label>
          <textarea
            id={`answer-${post.id}`}
            rows={3}
            value={answer}
            maxLength={5000}
            autoFocus
            onChange={(e) => setAnswer(e.target.value)}
            className="w-full rounded-md border border-input bg-surface px-3 py-2 text-sm shadow-xs"
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={busy || (answering === "rejected" && !answer.trim())}
              onClick={() => save(answering, answer.trim() || null)}
            >
              {answering === "rejected" ? "Oznacz: Nie będziemy robić" : "Oznacz: Wdrożone"}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAnswering(null)}>
              Anuluj
            </Button>
          </div>
        </div>
      )}
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

/** Questions and answers under a post, and the box to write one. */
function Comments({
  post,
  user,
  admin,
  unread,
  onChanged,
}: {
  post: FeedbackPost;
  user: User;
  admin: boolean;
  unread: Set<number>;
  onChanged: () => void;
}) {
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const comments = post.comments;
  const open = writing || comments.length > 0;

  async function send() {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.commentFeedback(post.id, text);
      setText("");
      setWriting(false);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(c: FeedbackComment) {
    if (!window.confirm("Usunąć ten komentarz?")) return;
    try {
      await api.deleteFeedbackComment(post.id, c.id);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setWriting(true)}
        className="text-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      >
        💬 Skomentuj albo dopytaj
      </button>
    );
  }

  return (
    <section className="space-y-2 border-t border-border pt-3" aria-label="Komentarze">
      {comments.length > 0 && (
        <ul className="space-y-2">
          {comments.map((c) => {
            const fresh = unread.has(c.id);
            return (
              <li
                key={c.id}
                className={cx(
                  "rounded-md px-3 py-2 text-sm",
                  c.authorIsAdmin ? "bg-primary-soft" : "bg-muted",
                  fresh && "ring-2 ring-primary",
                )}
              >
                <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{c.authorName ?? "konto usunięte"}</span>
                  {c.authorIsAdmin && <span>(administrator)</span>}
                  {c.authorId === post.authorId && !c.authorIsAdmin && <span>(autor)</span>}
                  <span>· {when.format(new Date(c.createdAt))}</span>
                  {fresh && <span className="rounded-full bg-primary px-1.5 text-[11px] font-medium text-primary-foreground">nowy</span>}
                  {(admin || c.authorId === user.id) && (
                    <button
                      type="button"
                      onClick={() => remove(c)}
                      className="ml-auto text-destructive underline-offset-2 hover:underline"
                    >
                      usuń
                    </button>
                  )}
                </p>
                <p className="whitespace-pre-wrap">{c.body}</p>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex items-start gap-2">
        <textarea
          rows={writing ? 2 : 1}
          value={text}
          maxLength={5000}
          autoFocus={writing && comments.length === 0}
          onFocus={() => setWriting(true)}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={post.authorId === user.id ? "Odpowiedz…" : "Napisz komentarz albo dopytaj…"}
          aria-label="Komentarz"
          className="min-w-0 flex-1 rounded-md border border-input bg-surface px-3 py-1.5 text-sm"
        />
        <Button size="sm" disabled={!text.trim() || busy} onClick={send}>
          {busy ? "Wysyłanie…" : "Wyślij"}
        </Button>
      </div>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
