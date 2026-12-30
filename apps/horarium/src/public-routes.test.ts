// Who can be reached from the internet without logging in. A new line here is a decision, not a detail: the tunnel
// serves these to anyone. "credentials" routes check their own key or password inside.
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { buildApp } from "./app.js";
import type { Db } from "./db.js";

const OPEN = [
  "credentials GET /api/bot/desk",
  "credentials GET /api/bot/free-slots",
  "credentials GET /api/bot/visits",
  "credentials POST /api/auth/2fa/enable",
  "credentials POST /api/auth/2fa/setup",
  "credentials POST /api/auth/2fa/verify",
  "credentials POST /api/auth/login",
  "credentials POST /api/bot/call-check",
  "credentials POST /api/bot/calls",
  "credentials POST /api/bot/requests",
  "credentials POST /api/bot/visits/:id/cancel",
  "credentials POST /api/kiosk/pair",
  "public GET /*",
  "public GET /api/auth/register",
  "public GET /api/kiosk/state",
  "public GET /api/public/opening-hours",
  "public GET /api/public/services",
  "public GET /health",
  "public POST /api/auth/logout",
  "public POST /api/auth/register",
];

test("only the listed routes can be reached without a login", async (t) => {
  const fakeDb = { query: async () => ({ rows: [] }) } as unknown as Db;
  const app = buildApp(fakeDb, { webRoot: tmpdir(), callDemo: false });
  t.after(() => app.close());
  await app.ready();
  const open = app.routeAccess.filter((route) => !route.startsWith("staff ") && !route.startsWith("device ")).sort();
  assert.deepEqual(open, OPEN);
});
