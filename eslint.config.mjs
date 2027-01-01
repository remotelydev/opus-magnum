// Rules for the Node services and Horarium. apps/ds and apps/stock-chart have their own (Next.js) configs.
// Every rule is an error: a warning nobody has to fix is soon a few hundred of them.
import { defineConfig, globalIgnores } from "eslint/config";
import hooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";
import guardrails from "./tools/guardrails/eslint-rules.mjs";

const restrictedImports = (...extra) => [
  "error",
  {
    paths: [
      // A server built by hand logs query strings (patients' names and phones: 6a0fdb6, then again in 6a37789).
      { name: "fastify", importNames: ["default", "fastify"], message: "Build servers with policedFastify (Horarium) or safeFastify, which keep queries out of the log.", allowTypeImports: true },
      // src/db.ts sets how dates are read; a pool made elsewhere reads birth dates a day early (e41f130).
      { name: "pg", message: "Take the pool from src/db.ts (createPool).", allowTypeImports: true },
      ...extra,
    ],
  },
];

export default defineConfig(
  globalIgnores(["apps/attic/**", "apps/ds/**", "apps/stock-chart/**", "packages/ui/**", "**/dist/**", "**/node_modules/**"]),
  {
    files: ["apps/**/*.{ts,tsx}", "packages/**/*.{ts,tsx}", "tools/**/*.ts"],
    languageOptions: { parser: tseslint.parser, parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    plugins: { "@typescript-eslint": tseslint.plugin, "react-hooks": hooks, guardrails },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      // A forgotten await loses errors and reorders writes.
      "@typescript-eslint/no-floating-promises": ["error", { allowForKnownSafeCalls: [{ from: "package", package: "node:test", name: ["test", "it", "describe", "suite"] }] }],
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
      "@typescript-eslint/await-thenable": "error",
      // A new status, role or field type must be handled everywhere it is switched on.
      "@typescript-eslint/switch-exhaustiveness-check": ["error", { considerDefaultExhaustiveForUnions: true }],
      "@typescript-eslint/no-restricted-imports": restrictedImports(),
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
      "guardrails/submit-not-disabled-by-fields": "error",
    },
  },
  {
    // Simple, strictly typed code. What broke these before they were added is listed in eslint-suppressions.json:
    // new code may not add to it, and fixing an entry means removing it (`pnpm lint:prune`), so it only shrinks.
    files: ["apps/**/*.{ts,tsx}", "packages/**/*.{ts,tsx}", "tools/**/*.ts"],
    ignores: ["**/*.test.ts", "**/*.suite.ts"],
    extends: [tseslint.configs.strictTypeChecked],
    rules: {
      // Types say what the data is; a cast or `!` only claims it. Narrow a discriminated union, or parse.
      "@typescript-eslint/no-unsafe-type-assertion": "error",
      "@typescript-eslint/consistent-type-assertions": ["error", { assertionStyle: "as", objectLiteralTypeAssertions: "never" }],
      // Numbers in messages and SQL placeholders are fine.
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      "@typescript-eslint/no-confusing-void-expression": "off",
      // Few branches, short functions.
      complexity: ["error", 10],
      "max-depth": ["error", 3],
      "max-params": ["error", 4],
      "max-lines-per-function": ["error", { max: 80, skipBlankLines: true, skipComments: true }],
      "max-lines": ["error", { max: 400, skipBlankLines: true, skipComments: true }],
      "no-nested-ternary": "error",
      "no-else-return": "error",
    },
  },
  {
    files: ["**/*.test.ts", "**/*.suite.ts"],
    rules: {
      // Fixed pauses made tests fail on a slower machine (b70096f). Wait for the thing itself.
      "no-restricted-syntax": [
        "error",
        { selector: "NewExpression[callee.name='Promise'] CallExpression[callee.name='setTimeout']", message: "No fixed pauses in tests: wait for the condition (until() in test-wait.ts)." },
      ],
      "@typescript-eslint/no-restricted-imports": restrictedImports({ name: "node:timers/promises", message: "No fixed pauses in tests: wait for the condition (until() in test-wait.ts)." }),
    },
  },
  {
    // The places that build servers and connections.
    files: ["apps/horarium/src/route-policy.ts", "apps/horarium/src/db.ts", "apps/horarium/src/test-db.ts", "apps/horarium/src/visit-changes.ts", "apps/reception-api/src/server-factory.ts", "apps/flight-tracks-api/src/server-factory.ts"],
    rules: { "@typescript-eslint/no-restricted-imports": "off" },
  },
);
