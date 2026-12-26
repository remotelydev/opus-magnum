// Import patients from the Versum export (NDJSON from scripts/versum/extract-patients.js).
//
//   pnpm --filter horarium import:versum-patients /path/to/versum-pacjenci-2026-11-22.ndjson
//   pnpm --filter horarium import:versum-patients --force /path/to/versum-pacjenci-2026-11-22.ndjson
//
// Runs in one transaction: either every patient goes in or none does. Safe to run again (updates the
// patients from the earlier run). Cards the import would not change are not rewritten; --force rewrites them too.
// Prints counts only, never patient data.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { createPool } from "../src/db.js";
import { analyzeAfterImport } from "../src/import-batches.js";
import { importVersumPatients, type VersumPatientRecord } from "../src/versum-patients.js";

const args = process.argv.slice(2);
const force = args.includes("--force");
const file = args.find((a) => !a.startsWith("--"));
if (!file) {
  console.error("usage: import-versum-patients [--force] <versum-pacjenci-….ndjson>");
  process.exit(2);
}

async function* records(path: string): AsyncGenerator<VersumPatientRecord> {
  let line = 0;
  for await (const text of createInterface({ input: createReadStream(path, "utf8"), crlfDelay: Infinity })) {
    line++;
    if (!text.trim()) continue;
    try {
      yield JSON.parse(text);
    } catch {
      throw new Error(`line ${line} is not valid JSON`);
    }
    if (line % 1000 === 0) console.log(`  ${line} …`);
  }
}

const pool = createPool();
const client = await pool.connect();
try {
  await client.query("BEGIN");
  const result = await importVersumPatients(client, records(file), { force });
  await client.query("COMMIT");
  // Not import_refs: statistics taken before it has any visits make Postgres look visits up by the wrong index,
  // and the visit import, which comes next, then slows down with every visit.
  if (result.created || result.updated) await analyzeAfterImport(client, ["patients", "audit_log"]);
  console.log(
    `created ${result.created}, updated ${result.updated}, unchanged ${result.unchanged}, skipped ${result.skipped}, referrals linked ${result.referrals}`,
  );
  if (result.problems.length) {
    console.log(`${result.problems.length} to check (Versum id: problem):`);
    for (const p of result.problems.slice(0, 50)) console.log(`  ${p.id}: ${p.problem}`);
    if (result.problems.length > 50) console.log(`  … and ${result.problems.length - 50} more`);
  }
} catch (error) {
  await client.query("ROLLBACK");
  console.error(`import failed, nothing was saved: ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
