import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { CENNIK } from "../scripts/data/cennik-dentaplus.js";
import type { Db } from "./db.js";
import { importPricelist, parsePrice } from "./pricelist.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

test("prices as the website writes them", () => {
  assert.deepEqual(parsePrice("100zł"), { min: 100, max: 100, note: null });
  assert.deepEqual(parsePrice("450 - 700zł"), { min: 450, max: 700, note: null });
  assert.deepEqual(parsePrice("300 -400zł"), { min: 300, max: 400, note: null });
  assert.deepEqual(parsePrice("450-600zł"), { min: 450, max: 600, note: null });
  assert.deepEqual(parsePrice("od 1200zł"), { min: 1200, max: null, note: "od" });
  assert.deepEqual(parsePrice("2500 zł"), { min: 2500, max: 2500, note: null });
  assert.deepEqual(parsePrice("indywidualna wycena"), { min: null, max: null, note: "indywidualna wycena" });
});

test("the clinic's list: every item has a category, a name, a length and a unique name in its category", () => {
  const keys = new Set(CENNIK.map(([c, n]) => `${c}|${n}`.toLowerCase()));
  assert.equal(keys.size, CENNIK.length);
  for (const [c, n, , minutes] of CENNIK) {
    assert.ok(c && n);
    assert.ok(minutes >= 15 && minutes % 15 === 0, n);
  }
});

describe("importPricelist", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  before(async () => {
    db = await freshDb();
  });
  after(async () => db.end());

  test("adds the list once and keeps what an admin changed", async () => {
    assert.deepEqual(await importPricelist(db, CENNIK), { added: CENNIK.length, kept: 0 });
    await db.query("UPDATE services SET duration_minutes = 45 WHERE name = 'Panorama'");
    assert.deepEqual(await importPricelist(db, CENNIK), { added: 0, kept: CENNIK.length });
    const pano = (await db.query("SELECT duration_minutes, price_min::float, price_max::float FROM services WHERE name = 'Panorama'")).rows[0];
    assert.deepEqual(pano, { duration_minutes: 45, price_min: 100, price_max: 100 });
    const endo = (await db.query("SELECT price_min::float, price_max, price_note FROM services WHERE name = 'Leczenie kanałowe - 1 kanał'")).rows[0];
    assert.deepEqual(endo, { price_min: 1200, price_max: null, price_note: "od" });
  });
});
