// "Pomysły i uwagi": labels, the open and closed lists, and what the form refuses before sending.
import { MAX_FEEDBACK_FILE_MB, MAX_FEEDBACK_FILES, type FeedbackKind, type FeedbackPost, type FeedbackStatus } from "./api.ts";
import { formatSize } from "./attachments.ts";

export const FEEDBACK_KIND_LABEL: Record<FeedbackKind, string> = { idea: "Pomysł", problem: "Coś nie działa" };

export const FEEDBACK_STATUS_LABEL: Record<FeedbackStatus, string> = {
  new: "Nowe",
  in_progress: "W trakcie",
  done: "Wdrożone",
  rejected: "Nie będziemy robić",
};

/** Answered for good: done or rejected. Everything else is still open. */
export const isClosed = (status: FeedbackStatus) => status === "done" || status === "rejected";

export function splitPosts(posts: FeedbackPost[]): { open: FeedbackPost[]; closed: FeedbackPost[] } {
  return { open: posts.filter((p) => !isClosed(p.status)), closed: posts.filter((p) => isClosed(p.status)) };
}

/**
 * A screenshot pasted with Ctrl+V comes as "image.png": it gets a name with the time it was pasted,
 * "zrzut-ekranu-2026-12-13-1542.png", so several of them can be told apart.
 */
export function pastedName(type: string, at: Date, n = 0): string {
  const ext = type === "image/jpeg" ? "jpg" : (type.split("/")[1] ?? "png").replace(/[^a-z0-9]/g, "") || "png";
  const pad = (x: number) => String(x).padStart(2, "0");
  const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`;
  return `zrzut-ekranu-${stamp}${n ? `-${n + 1}` : ""}.${ext}`;
}

/** Files the form cannot send, with why: too big, empty, or more than a post takes. */
export function checkFeedbackFiles(already: number, files: { name: string; size: number }[]): { ok: number[]; errors: string[] } {
  const ok: number[] = [];
  const errors: string[] = [];
  files.forEach((f, i) => {
    if (f.size === 0) errors.push(`${f.name}: pusty plik`);
    else if (f.size > MAX_FEEDBACK_FILE_MB * 1024 * 1024)
      errors.push(`${f.name}: za duży (${formatSize(f.size)}, najwyżej ${MAX_FEEDBACK_FILE_MB} MB). Nagraj krótszy film.`);
    else if (already + ok.length >= MAX_FEEDBACK_FILES) errors.push(`${f.name}: najwyżej ${MAX_FEEDBACK_FILES} plików na wpis`);
    else ok.push(i);
  });
  return { ok, errors };
}
