import type { Account, Staff } from "./api.ts";

/** Lower case, no Polish letters, no titles: "lek. dent. Bartłomiej Nowak" → ["bartlomiej", "nowak"]. */
const TITLES = new Set(["lek", "dent", "dr", "n", "med", "stom", "mgr", "hig", "tech", "dypl", "inz", "prof", "hab"]);
export function nameWords(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/ł/g, "l")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 2 && !TITLES.has(w));
}

/** Words that match: equal, or one is a short form of the other ("bart" in "bartlomiej", "kasia" stays apart from "katarzyna"). */
const wordsMatch = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

/**
 * The staff card that most likely belongs to an account, by name; null when none or several fit equally.
 * Cards already tied to another account are skipped.
 */
export function suggestCard(account: Pick<Account, "id" | "name" | "login">, cards: Staff[], accounts: Account[]): Staff | null {
  const taken = new Set(accounts.filter((a) => a.id !== account.id && a.staffId !== null).map((a) => a.staffId));
  const mine = [...new Set([...nameWords(account.name), ...nameWords(account.login)])];
  if (mine.length === 0) return null;
  let best: Staff[] = [];
  let bestScore = 0;
  for (const card of cards) {
    if (taken.has(card.id)) continue;
    const theirs = nameWords(card.name);
    const score = mine.filter((w) => theirs.some((t) => wordsMatch(w, t))).length;
    if (score > bestScore) {
      best = [card];
      bestScore = score;
    } else if (score === bestScore && score > 0) {
      best.push(card);
    }
  }
  return best.length === 1 ? best[0] : null;
}

/** Card id → names of the accounts tied to it, for cards tied to more than one account. */
export function sharedCards(accounts: Account[]): Map<number, string[]> {
  const byCard = new Map<number, string[]>();
  for (const a of accounts) {
    if (a.staffId === null || a.pending) continue;
    byCard.set(a.staffId, [...(byCard.get(a.staffId) ?? []), a.name]);
  }
  return new Map([...byCard].filter(([, names]) => names.length > 1));
}
