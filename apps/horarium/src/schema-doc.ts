// docs/schema.md: every table and column of a migrated database, one line per table, so a query can be
// written without asking the clinic server for its columns first.
import type { Queryable } from "./db.js";

export async function schemaDoc(db: Queryable): Promise<string> {
  const { rows } = await db.query<{ table: string; column: string }>(
    `SELECT c.relname AS "table",
            a.attname || ' ' || format_type(a.atttypid, a.atttypmod) AS "column"
       FROM pg_class c
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
      ORDER BY c.relname COLLATE "C", a.attnum`,
  );
  const tables = new Map<string, string[]>();
  for (const row of rows) tables.set(row.table, [...(tables.get(row.table) ?? []), row.column]);
  return [
    "# Tables and columns",
    "",
    "Generated from `migrations/`, do not edit. After adding a migration:",
    "`TEST_DATABASE_URL=postgres://... pnpm --filter horarium schema:doc` (the database is wiped).",
    "Relations between tables: [database.md](database.md).",
    "",
    ...[...tables].map(([table, columns]) => `- **${table}**: ${columns.join(", ")}`),
    "",
  ].join("\n");
}
