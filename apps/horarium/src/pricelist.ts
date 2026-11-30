// The clinic's website price list → Horarium services. Adds what is missing and never changes a service that
// is already there, so lengths and prices an admin corrected on "Usługi" survive a second run.
import type { Db } from "./db.js";

export interface PriceRange {
  min: number | null;
  max: number | null;
  note: string | null;
}

/** "450 - 700zł" → 450–700; "od 1200zł" → from 1200; "100zł" → 100; "indywidualna wycena" → no price, kept as a note. */
export function parsePrice(text: string): PriceRange {
  const t = text.replace(/\s+/g, " ").trim();
  const nums = [...t.matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => Number(m[0].replace(",", ".")));
  if (!nums.length) return { min: null, max: null, note: t || null };
  if (/^od\b/i.test(t)) return { min: nums[0], max: null, note: "od" };
  if (nums.length >= 2) return { min: Math.min(nums[0], nums[1]), max: Math.max(nums[0], nums[1]), note: null };
  return { min: nums[0], max: nums[0], note: null };
}

export async function importPricelist(db: Db, items: Array<[string, string, string, number]>): Promise<{ added: number; kept: number }> {
  let added = 0;
  let kept = 0;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const base = (await client.query("SELECT coalesce(max(sort_order), 0)::int AS n FROM services")).rows[0].n as number;
    for (const [i, [category, name, price, minutes]] of items.entries()) {
      const exists = await client.query("SELECT 1 FROM services WHERE lower(category) = lower($1) AND lower(name) = lower($2)", [category, name]);
      if (exists.rowCount) {
        kept++;
        continue;
      }
      const p = parsePrice(price);
      await client.query(
        `INSERT INTO services (category, name, duration_minutes, price_min, price_max, price_note, show_online, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, true, $7)`,
        [category, name, minutes, p.min, p.max, p.note, base + i + 1],
      );
      added++;
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return { added, kept };
}
