// The doctor's panel on the patient card: wording for the last radiographs.
import type { MedicalInfo } from "./api.ts";

const dayFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

/** "12 mar 2025 (8 mies. temu)"; "dziś"; whole years from 12 months. `today` is "YYYY-MM-DD" in the clinic. */
export function radiographDate(iso: string, today: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  const date = dayFmt.format(new Date(Date.UTC(y, m - 1, d, 12)));
  const days = Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(y, m - 1, d)) / 86_400_000);
  if (days < 0) return date;
  if (days === 0) return `${date} (dziś)`;
  const months = (ty - y) * 12 + (tm - m) - (td < d ? 1 : 0);
  if (months < 1) return `${date} (${days} ${days === 1 ? "dzień" : "dni"} temu)`;
  if (months < 12) return `${date} (${months} mies. temu)`;
  const years = Math.floor(months / 12);
  return `${date} (${years} ${years === 1 ? "rok" : years % 10 >= 2 && years % 10 <= 4 && (years % 100 < 12 || years % 100 > 14) ? "lata" : "lat"} temu)`;
}

/** Nothing written in the panel yet. */
export const isMedicalEmpty = (m: MedicalInfo | undefined) =>
  !m || Object.values(m).every((v) => v === null || v === "");
