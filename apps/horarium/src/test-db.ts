// Test helper: a clean database per test file. Needs TEST_DATABASE_URL (CI runs a Postgres service).
import { createPool, migrate, type Db } from "./db.js";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

/**
 * A fresh schema with every migration. Rows a migration adds for the clinic (the treatment stages of 028) are
 * removed, so each test starts with an empty price list; pass keepMigrationRows to look at them.
 */
export async function freshDb(options: { keepMigrationRows?: boolean } = {}): Promise<Db> {
  const db = createPool(TEST_DATABASE_URL);
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await migrate(db);
  if (!options.keepMigrationRows) await db.query("DELETE FROM services");
  return db;
}
