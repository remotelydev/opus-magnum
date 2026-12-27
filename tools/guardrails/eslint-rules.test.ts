// The lint rules are only worth something while they fire. Each past mistake below is linted with the repository's
// own configuration: switching a rule off, or narrowing it until it misses, fails here.
import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { ESLint } from "eslint";

const ROOT = join(import.meta.dirname, "..", "..");
const eslint = new ESLint({ cwd: ROOT });

/** The rules that report `code`, linted as if it were `file` (a file that exists, so types resolve). */
async function reported(file: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: join(ROOT, file) });
  const parse = result.messages.find((m) => m.fatal);
  assert.equal(parse, undefined, parse?.message);
  return result.messages.map((m) => m.ruleId ?? "");
}

const SERVER = "apps/horarium/src/server.ts";
const TEST = "apps/horarium/src/app.test.ts";
const FORM = "apps/horarium/web/src/components/Login.tsx";

const CASES: [name: string, file: string, code: string, rule: string][] = [
  ["a server built by hand", SERVER, 'import Fastify from "fastify";\nexport const app = Fastify({ logger: true });', "@typescript-eslint/no-restricted-imports"],
  ["a database pool built by hand", SERVER, 'import pg from "pg";\nexport const db = new pg.Pool();', "@typescript-eslint/no-restricted-imports"],
  ["a forgotten await", SERVER, "async function save() {}\nexport function f() { save(); }", "@typescript-eslint/no-floating-promises"],
  ["an unhandled new case", SERVER, 'export function f(s: "a" | "b") { switch (s) { case "a": return 1; } return 0; }', "@typescript-eslint/switch-exhaustiveness-check"],
  ["a fixed pause in a test", TEST, "await new Promise((r) => setTimeout(r, 100));", "no-restricted-syntax"],
  ["a sleep import in a test", TEST, 'import { setTimeout as sleep } from "node:timers/promises";\nawait sleep(1);', "@typescript-eslint/no-restricted-imports"],
  [
    "a sign-in button that waits for React to see the fields",
    FORM,
    'export const F = ({ busy, login }: { busy: boolean; login: string }) => (\n  <form><input autoComplete="username" /><button type="submit" disabled={busy || !login}>Zaloguj</button></form>\n);',
    "guardrails/submit-not-disabled-by-fields",
  ],
];

describe("lint rules report past mistakes", () => {
  for (const [name, file, code, rule] of CASES) {
    test(name, async () => assert.ok((await reported(file, code)).includes(rule), `${rule} did not report: ${name}`));
  }
  test("a sign-in button disabled only while sending is fine", async () => {
    const code = 'export const F = ({ busy }: { busy: boolean }) => (\n  <form><input type="password" /><button type="submit" disabled={busy}>Zaloguj</button></form>\n);';
    assert.deepEqual(await reported(FORM, code), []);
  });
});
