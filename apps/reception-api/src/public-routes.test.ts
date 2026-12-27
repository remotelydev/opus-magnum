import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createServer } from "./server.js";

/** Routes anyone may call. Adding one here is a decision to open it to the internet through the tunnel. */
const PUBLIC = new Set(["GET /health"]);

describe("routes without credentials", () => {
  it("answer nothing except the public ones", async (t) => {
    process.env.TRANSCRIPTS_DIR = mkdtempSync(join(tmpdir(), "transcripts-"));
    // Secrets set, so a refusal comes from checking them and not from their absence.
    process.env.ELEVENLABS_TOOL_SECRET = "tool-secret";
    process.env.ELEVENLABS_WEBHOOK_SECRET = "webhook-secret";
    process.env.PHONE_API_KEY = "phone-key";
    const app = await createServer();
    // Also when an assert fails: an open server would keep the test process alive until CI gives up.
    t.after(() => app.close());
    await app.ready();
    assert.ok(app.routeList.length > 5, "the route list is empty: the check would pass without checking");
    const open: string[] = [];
    for (const route of app.routeList) {
      const [method, url] = route.split(" ");
      const response = await app.inject({ method: method as "GET" | "POST", url: url.replace(/:\w+/g, "turek"), payload: method === "GET" ? undefined : {} });
      if (![401, 403].includes(response.statusCode) && !PUBLIC.has(route)) open.push(`${route} -> ${response.statusCode}`);
    }
    assert.deepEqual(open, [], "these routes answered without credentials");
  });
});
