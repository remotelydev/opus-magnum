// Checks over files no compiler reads. Each is tried against the mistake it is there for, so it cannot
// quietly stop working, and then run on the repository.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, test } from "node:test";
import { asteriskProblems, migrationProblems, previewProblems, shellProblems } from "./checks.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const git = (...args: string[]) => execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8" });
const tracked = (pattern: string) => git("ls-files", "-z", pattern).split("\0").filter(Boolean);
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
const inEach = (files: string[], check: (file: string) => string[]) => {
  assert.ok(files.length, "no files found: the check would pass without checking");
  assert.deepEqual(files.flatMap((file) => check(file).map((p) => `${file}:${p}`)), []);
};

describe("shell scripts", () => {
  test("the past mistakes are reported", () => {
    assert.equal(shellProblems('set -euo pipefail\nif docker logs x 2>&1 | grep -q "ok"; then :; fi').length, 1);
    assert.equal(shellProblems('echo "Logins: admin, $(cat "$STATE/.env")"').length, 1);
    assert.equal(shellProblems('git -C "$REPO" fetch -q origin main && git -C "$REPO" checkout -q origin/main').length, 1);
    assert.deepEqual(shellProblems('set -euo pipefail\ngrep -q ok <(docker logs x)\ncat .env.example > .env\n[ -f x ] || grep -q y .env'), []);
  });
  test("none in the repository", () => inEach(tracked("*.sh"), (file) => shellProblems(read(file))));
  test("every script parses", () => {
    for (const file of tracked("*.sh")) {
      const shell = read(file).startsWith("#!/bin/sh") ? "sh" : "bash";
      execFileSync(shell, ["-n", join(ROOT, file)]);
    }
  });
});

describe("Asterisk configuration", () => {
  test("the past mistakes are reported", () => {
    assert.equal(asteriskProblems("extensions.conf", "[a]\nexten => s,1,NoOp()\n      hours the desk phone rings.").length, 1);
    assert.equal(asteriskProblems("extensions.conf", "[a]\n same => n,GotoIfTime(${H},*,*,*?in:out)").length, 1);
    assert.equal(asteriskProblems("logger.conf", "[logfiles]\nconsole => notice,verbose(3)").length, 1);
  });
  test("none in the repository", () => inEach(tracked("*/asterisk/conf/*.conf"), (file) => asteriskProblems(basename(file), read(file))));
});

describe("preview", () => {
  test("a preview that reminds patients is reported", () => assert.equal(previewProblems("environment:\n  DATABASE_URL: x").length, 2));
  test("the repository's preview does not", () => assert.deepEqual(previewProblems(read("apps/horarium/preview/docker-compose.yml")), []));
});

describe("database migrations", () => {
  test("the past mistakes are reported", () => {
    assert.equal(migrationProblems(["005_a.sql"], ["006_a.sql"], []).length, 1);
    assert.equal(migrationProblems(["005_a.sql"], ["005_a.sql"], ["005_a.sql"]).length, 1);
    assert.equal(migrationProblems(["005_a.sql"], ["005_a.sql", "005_b.sql"], []).length, 1);
    assert.equal(migrationProblems(["005_a.sql"], ["005_a.sql", "006_b.sql", "006_c.sql"], []).length, 1);
    assert.deepEqual(migrationProblems(["005_a.sql"], ["005_a.sql", "006_b.sql"], []), []);
  });

  // Against what this branch is merged into: the pull request's base, or the previous commit of main.
  test("merged migrations are left alone", (t) => {
    const base = process.env.MIGRATIONS_BASE || "origin/main";
    const exists = () => {
      try {
        git("rev-parse", "--verify", "-q", `${base}^{commit}`);
        return true;
      } catch {
        return false;
      }
    };
    if (!exists()) {
      assert.ok(!process.env.CI, `${base} is not in this checkout: fetch it (fetch-depth: 0)`);
      return t.skip(`${base} not found`);
    }
    const dir = "apps/horarium/migrations";
    const from = git("merge-base", base, "HEAD").trim();
    const names = (out: string) => out.split("\n").filter(Boolean).map((f) => basename(f));
    const before = names(git("ls-tree", "-r", "--name-only", from, "--", dir));
    const now = names(git("ls-files", "--cached", "--others", "--exclude-standard", "--", dir)).filter((f) => {
      try {
        read(`${dir}/${f}`);
        return true;
      } catch {
        return false;
      }
    });
    const changed = before.filter((f) => now.includes(f) && git("show", `${from}:${dir}/${f}`) !== read(`${dir}/${f}`));
    assert.deepEqual(migrationProblems(before, now, changed), []);
  });
});
