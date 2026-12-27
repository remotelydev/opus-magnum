// A test copy often applies a migration under the name it has on its branch, which changes at merge; the file then
// runs a second time there. It must survive that (5b2d33b, 68b7371, a85aa0f: each stopped the preview).
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

const DIR = join(import.meta.dirname, "..", "migrations");

/** Merged before this check and not safe to run twice. They are applied everywhere: do not add to this list. */
const BEFORE_THE_CHECK = new Set(["001_init.sql", "002_settings.sql", "003_staff_color.sql", "004_intake.sql", "013_sms_reminders.sql", "027_visit_trash.sql"]);

test("every migration can run a second time", { skip: !TEST_DATABASE_URL }, async () => {
  const db = await freshDb({ keepMigrationRows: true });
  const failed: string[] = [];
  try {
    // On the final schema, as on a test copy that applied it, moved on, and meets it again under a new name.
    for (const file of (await readdir(DIR)).filter((f) => f.endsWith(".sql")).sort()) {
      if (BEFORE_THE_CHECK.has(file)) continue;
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        await client.query(await readFile(join(DIR, file), "utf8"));
      } catch (error) {
        failed.push(`${file}: ${(error as Error).message}`);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }
  } finally {
    await db.end();
  }
  assert.deepEqual(failed, [], "write these so that they can run twice (IF NOT EXISTS, DROP ... IF EXISTS first)");
});
