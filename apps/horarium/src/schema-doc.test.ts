import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { schemaDoc } from "./schema-doc.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

test("docs/schema.md matches the migrations", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, async () => {
  const db = await freshDb({ keepMigrationRows: true });
  try {
    const committed = await readFile(new URL("../docs/schema.md", import.meta.url), "utf8");
    assert.equal(committed, await schemaDoc(db), "run `pnpm --filter horarium schema:doc` and commit the result");
  } finally {
    await db.end();
  }
});
