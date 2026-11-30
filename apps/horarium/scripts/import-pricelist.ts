// Fill "Usługi" from the clinic's website price list (scripts/data/cennik-dentaplus.ts).
//
//   pnpm --filter horarium import:pricelist
//
// Adds missing services only; anything already on "Usługi" (and every edit made there) stays as it is.
import { createPool, migrate } from "../src/db.js";
import { importPricelist } from "../src/pricelist.js";
import { CENNIK } from "./data/cennik-dentaplus.js";

const db = createPool();
await migrate(db);
const report = await importPricelist(db, CENNIK);
await db.end();
console.log(JSON.stringify({ ...report, inList: CENNIK.length }));
