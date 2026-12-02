import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import type { Db } from "./db.js";
import { STAGE_CATEGORY, TREATMENT_STAGES } from "./services.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

test("the demo data adds the same treatment stages as migration 028", () => {
  const sql = readFileSync(new URL("../migrations/028_treatment_stages.sql", import.meta.url), "utf8");
  for (const [name, minutes] of TREATMENT_STAGES) assert.ok(sql.includes(`('${name}', ${minutes},`), name);
  assert.ok(sql.includes(`'${STAGE_CATEGORY}'`));
});

describe("treatment stages on the clinic server", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  before(async () => {
    db = await freshDb({ keepMigrationRows: true });
  });
  after(async () => {
    await db.end();
  });

  test("migration 028 adds the stages without a price, off the website", async () => {
    const { rows } = await db.query("SELECT category, name, price_min, show_online, priced, active FROM services ORDER BY sort_order");
    assert.deepEqual(
      rows.map((r) => r.name),
      TREATMENT_STAGES.map(([name]) => name),
    );
    for (const r of rows) {
      assert.equal(r.category, STAGE_CATEGORY);
      assert.equal(r.price_min, null);
      assert.equal(r.show_online, false);
      assert.equal(r.priced, false);
      assert.equal(r.active, true);
    }
  });
});
