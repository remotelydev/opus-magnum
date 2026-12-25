// Test helper: a clean database per test file. Needs TEST_DATABASE_URL (CI runs a Postgres service), with a
// role that may create databases: each test file gets its own next to it, so files can run at the same time.
import { basename } from "node:path";
import pg from "pg";
import { createPool, migrate, type Db } from "./db.js";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

/**
 * A fresh schema with every migration. Rows a migration adds for the clinic (the treatment stages of 028) are
 * removed, so each test starts with an empty price list; pass keepMigrationRows to look at them.
 */
export async function freshDb(options: { keepMigrationRows?: boolean } = {}): Promise<Db> {
  const db = createPool(await ownDatabase());
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await migrate(db);
  if (!options.keepMigrationRows) await db.query("DELETE FROM services");
  return db;
}

/** The URL of this test file's own database, created on first use and kept for the next run. */
async function ownDatabase(): Promise<string> {
  if (!TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL is not set");
  const name = `t_${basename(process.argv[1] ?? "test").replace(/\W/g, "_")}`.toLowerCase();
  const admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
  } catch (error) {
    if ((error as { code?: string }).code !== "42P04") throw error; // already there
  } finally {
    await admin.end();
  }
  const url = new URL(TEST_DATABASE_URL);
  url.pathname = `/${name}`;
  return url.toString();
}
