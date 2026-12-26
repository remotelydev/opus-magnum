// Shared by the Versum imports: reading a file in batches, and refreshing Postgres's statistics afterwards.
import type { Queryable } from "./db.js";

/** Records checked with one query. More would hold more of the file in memory and is not faster. */
const BATCH = 100;

/** The records in groups. When reading fails, the records read before the failure still come first. */
export async function* inBatches<T>(records: Iterable<T> | AsyncIterable<T>): AsyncGenerator<T[]> {
  let batch: T[] = [];
  let failure: { error: unknown } | undefined;
  try {
    for await (const record of records) {
      batch.push(record);
      if (batch.length === BATCH) {
        yield batch;
        batch = [];
      }
    }
  } catch (error) {
    failure = { error };
  }
  if (batch.length) yield batch;
  if (failure) throw failure.error;
}

/**
 * Without this, Postgres plans the calendar's queries with the statistics from before the import until
 * autovacuum gets to the tables. The import is already saved here, so a failure is only reported.
 */
export async function analyzeAfterImport(db: Queryable, tables: string[]): Promise<void> {
  try {
    await db.query(`ANALYZE ${tables.join(", ")}`);
  } catch (error) {
    console.warn(`the import is saved, but ANALYZE failed: ${(error as Error).message}`);
  }
}
