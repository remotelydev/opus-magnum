import type { SuspectReason } from "./api.ts";

const LABELS: Record<SuspectReason, string> = {
  firstName: "brak imienia",
  lastName: "brak nazwiska",
  phone: "brak telefonu",
  visits: "brak wizyt",
};

/** Why a card is suspicious, as one line for the patient list: "brak imienia, brak wizyt". */
export function suspectLabel(reasons: readonly SuspectReason[]): string {
  return reasons.map((r) => LABELS[r] ?? r).join(", ");
}
