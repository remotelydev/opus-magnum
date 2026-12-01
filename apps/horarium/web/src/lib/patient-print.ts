// What goes on the printed patient card ("Drukuj" on the card): which visits, the address in one line,
// and the money for those who may see it. Kept apart from the component so it can be tested.
import type { Appointment, Patient, PatientCardDetails, Payment } from "./api.ts";
import { splitVisits } from "./visits.ts";

export interface PrintOptions {
  /** Cancelled, deleted (Versum) and "nie przyszedł" visits too; off by default, the card is about treatment. */
  withCancelled: boolean;
  /** Amounts paid at each visit. Only possible when the server sent them (admins and doctors). */
  withPayments: boolean;
  /** Versum's dental diagram entries. */
  withDental: boolean;
  /** Visits still ahead. */
  withUpcoming: boolean;
}

export const DEFAULT_PRINT_OPTIONS: PrintOptions = {
  withCancelled: false,
  withPayments: true,
  withDental: true,
  withUpcoming: true,
};

const NOT_HELD = new Set<Appointment["status"]>(["cancelled", "deleted", "no_show"]);

/**
 * The visits on the printout: past ones oldest first, the way a paper card reads, and the upcoming
 * ones soonest first. Without `withCancelled` only the visits that took place (or will) are kept.
 */
export function printVisits<T extends Pick<Appointment, "startsAt" | "status">>(
  visits: T[],
  now: number,
  opts: Pick<PrintOptions, "withCancelled" | "withUpcoming">,
): { past: T[]; upcoming: T[] } {
  const kept = opts.withCancelled ? visits : visits.filter((a) => !NOT_HELD.has(a.status));
  const { past, upcoming } = splitVisits(kept, now);
  const byStart = (a: T, b: T) => Date.parse(a.startsAt) - Date.parse(b.startsAt);
  return {
    past: [...past].sort(byStart),
    upcoming: opts.withUpcoming ? upcoming.filter((a) => a.status !== "cancelled").sort(byStart) : [],
  };
}

/** Whether this login was sent any amounts for the card (admins and doctors are, reception is not). */
export const hasPayments = (visits: Pick<Appointment, "payments">[]) => visits.some((a) => a.payments?.length);

/** Sum of the amounts paid, rounded to grosze. */
export const paidTotal = (payments: Payment[]) => Math.round(payments.reduce((sum, p) => sum + p.amount, 0) * 100) / 100;

type AddressFields = Pick<Patient, "street" | "houseNumber" | "unitNumber" | "postalCode" | "city"> &
  Pick<PatientCardDetails, "province" | "country">;

/** "Kolejowa 5/2, 62-700 Turek, wielkopolskie"; the country only when it is not Poland. Empty when none. */
export function formatAddress(card: AddressFields): string {
  return [
    [card.street, [card.houseNumber, card.unitNumber].filter(Boolean).join("/")].filter(Boolean).join(" "),
    [card.postalCode, card.city].filter(Boolean).join(" "),
    card.province,
    card.country && card.country !== "PL" ? card.country : null,
  ]
    .filter(Boolean)
    .join(", ");
}
