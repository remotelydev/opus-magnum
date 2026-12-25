// Rewrites docs/schema.md. Wipes the database at TEST_DATABASE_URL, so never point it at real data.
import { writeFile } from "node:fs/promises";
import { schemaDoc } from "../src/schema-doc.js";
import { freshDb, TEST_DATABASE_URL } from "../src/test-db.js";

if (!TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL is not set");
const db = await freshDb({ keepMigrationRows: true });
try {
  await writeFile(new URL("../docs/schema.md", import.meta.url), await schemaDoc(db));
} finally {
  await db.end();
}
