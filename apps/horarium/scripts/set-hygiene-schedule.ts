// Sets the Higieny calendar's weekly pattern to the one the clinic gave on 17.12.2026 (src/hygiene-schedule.ts)
// and lays it out in the schedule from today to --to (default 2027-12-31). Work hours of Higieny in that range
// are replaced, absences and visits stay. Without --apply it only shows what would change.
//   docker compose exec app ./node_modules/.bin/tsx scripts/set-hygiene-schedule.ts
//   docker compose exec app ./node_modules/.bin/tsx scripts/set-hygiene-schedule.ts --apply
import { audit, createPool, migrate } from "../src/db.js";
import { HYGIENE_PATTERN } from "../src/hygiene-schedule.js";
import { CLINIC_TZ, layOutSchedule, WEEKDAYS } from "../src/settings.js";

const apply = process.argv.includes("--apply");
const toArg = process.argv.find((a) => a.startsWith("--to="))?.slice(5) ?? "2027-12-31";
if (!/^\d{4}-\d{2}-\d{2}$/.test(toArg)) {
  console.error("--to=YYYY-MM-DD");
  process.exit(1);
}

const db = createPool();
try {
  await migrate(db);
  const found = await db.query<{ id: number; name: string }>(
    "SELECT id, name FROM staff WHERE kind = 'calendar' AND active AND name ILIKE 'higien%' ORDER BY id",
  );
  if (found.rows.length !== 1) {
    console.error(`expected one active calendar named Higien…, found ${found.rows.length}: ${found.rows.map((r) => r.name).join(", ")}`);
    process.exit(1);
  }
  const { id, name } = found.rows[0];
  const today = (await db.query<{ d: string }>(`SELECT to_char(now() AT TIME ZONE '${CLINIC_TZ}', 'YYYY-MM-DD') AS d`)).rows[0].d;
  const line = (r: { weekday: number; site: string; starts: string; ends: string; everyWeeks: number; validFrom: string | null }) =>
    `  ${WEEKDAYS[r.weekday - 1].padEnd(12)} ${r.site.padEnd(10)} ${r.starts}–${r.ends}` +
    (r.everyWeeks > 1 ? `  co ${r.everyWeeks} tyg. od ${r.validFrom}` : r.validFrom ? `  od ${r.validFrom}` : "");

  const old = await db.query(
    `SELECT weekday, site_id AS site, to_char(starts, 'HH24:MI') AS starts, to_char(ends, 'HH24:MI') AS ends,
            every_weeks AS "everyWeeks", to_char(valid_from, 'YYYY-MM-DD') AS "validFrom"
       FROM work_patterns WHERE staff_id = $1 ORDER BY weekday, starts`,
    [id],
  );
  console.log(`${name} (id ${id}), today ${today}`);
  console.log("pattern now:");
  console.log(old.rows.length ? old.rows.map(line).join("\n") : "  (none)");
  console.log("new pattern:");
  console.log(HYGIENE_PATTERN.map(line).join("\n"));

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM work_patterns WHERE staff_id = $1", [id]);
    for (const r of HYGIENE_PATTERN) {
      await client.query(
        `INSERT INTO work_patterns (staff_id, weekday, site_id, starts, ends, every_weeks, valid_from)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, r.weekday, r.site, r.starts, r.ends, r.everyWeeks, r.validFrom],
      );
    }
    for (const site of new Set(HYGIENE_PATTERN.map((r) => r.site))) {
      await client.query("INSERT INTO staff_sites (staff_id, site_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [id, site]);
    }
    const counts = await layOutSchedule(client, id, today, toArg);
    const visits = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM appointments a
        WHERE a.staff_id = $1 AND a.kind = 'visit' AND a.status NOT IN ('cancelled', 'no_show', 'deleted')
          AND a.starts_at >= ($2::date)::timestamp AT TIME ZONE '${CLINIC_TZ}'
          AND NOT EXISTS (SELECT 1 FROM schedules s WHERE s.staff_id = a.staff_id AND s.site_id = a.site_id AND s.kind = 'work'
                           AND s.starts_at <= a.starts_at AND s.ends_at >= a.ends_at)`,
      [id, today],
    );
    console.log(
      `schedule ${today} … ${toArg}: ${counts.removed} work blocks removed, ${counts.created} added` +
        (counts.skippedClosed ? `, ${counts.skippedClosed} skipped (clinic closed)` : ""),
    );
    console.log(`upcoming Higieny visits outside the new hours (they stay, only marked): ${visits.rows[0].n}`);
    if (apply) {
      await audit(client, null, "schedule.generate", "staff", id, { from: today, to: toArg, ...counts, via: "set-hygiene-schedule" });
      await client.query("COMMIT");
      console.log("saved");
    } else {
      await client.query("ROLLBACK");
      console.log("nothing saved: run again with --apply");
    }
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
} finally {
  await db.end();
}
