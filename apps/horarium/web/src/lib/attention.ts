// The discreet staff-only mark on a patient: a small symbol by the name, its meaning only on hover, so a patient
// glancing at the doctor's monitor sees nothing telling. The codes are the server's ATTENTION_CODES.

export const ATTENTION_LABEL: Record<string, string> = {
  late: "Często się spóźnia",
  no_show: "Nie przychodzi bez odwołania",
  anxious: "Silny lęk przed leczeniem",
  difficult: "Trudny w kontakcie",
  demanding: "Roszczeniowy",
  hearing: "Słabo słyszy",
  language: "Słabo mówi po polsku",
  payments: "Zaległości w płatnościach",
  companion: "Przychodzi z opiekunem",
};
export const ATTENTION_CODES = Object.keys(ATTENTION_LABEL);

/** Whether the patient carries the mark at all. */
export const hasAttention = (codes: string[] | undefined, note: string | null | undefined) =>
  (codes?.length ?? 0) > 0 || !!note?.trim();

/** The hover text: the reasons in the list's order, then the note. */
export function attentionText(codes: string[] | undefined, note: string | null | undefined): string {
  const reasons = ATTENTION_CODES.filter((c) => codes?.includes(c)).map((c) => ATTENTION_LABEL[c]);
  return [...reasons, note?.trim()].filter(Boolean).join(" · ");
}
