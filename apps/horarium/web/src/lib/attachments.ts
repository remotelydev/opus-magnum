// Files on the patient card: sizes as reception reads them, and what the card refuses before sending.
import { MAX_ATTACHMENT_MB } from "./api.ts";

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}

/** Files that cannot be added, with why: too big or empty. */
export function rejectedFiles(files: { name: string; size: number }[], maxMb = MAX_ATTACHMENT_MB): string[] {
  return files.flatMap((f) =>
    f.size > maxMb * 1024 * 1024
      ? [`${f.name}: za duży (${formatSize(f.size)}, najwyżej ${maxMb} MB)`]
      : f.size === 0
        ? [`${f.name}: pusty plik`]
        : [],
  );
}

/** "1 plik", "3 pliki", "5 plików", "22 pliki". */
export function filesLabel(n: number): string {
  if (n === 1) return "1 plik";
  const few = n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14);
  return `${n} ${few ? "pliki" : "plików"}`;
}
