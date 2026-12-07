import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HorariumError, horariumCreateRequest, horariumFreeSlots, resolveHorariumEnv } from "./horarium.js";

const env = { url: "http://app:8790", key: "k".repeat(20) };

function fakeFetch(status: number, body: unknown, seen: { url?: string; init?: RequestInit }[]): typeof fetch {
  return (async (url: string | URL, init?: RequestInit) => {
    seen.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
}

describe("Horarium client", () => {
  it("needs both the address and the key", () => {
    assert.deepEqual(resolveHorariumEnv({ HORARIUM_URL: " ", BOT_API_KEY: "x" }), { ok: false, missing: ["HORARIUM_URL"] });
    assert.deepEqual(resolveHorariumEnv({ HORARIUM_URL: "http://app:8790/", BOT_API_KEY: "x" }), { ok: true, config: { url: "http://app:8790", key: "x" } });
  });

  it("asks for free times with the key and the query", async () => {
    const seen: { url?: string; init?: RequestInit }[] = [];
    const answer = await horariumFreeSlots(env, "turek", { kind: "wizyta", part: "rano", from: undefined }, fakeFetch(200, { site: "Turek", slots: [], stale: false }, seen));
    assert.equal(answer.site, "Turek");
    assert.equal(seen[0].url, "http://app:8790/api/bot/free-slots?site=turek&kind=wizyta&part=rano");
    assert.equal((seen[0].init?.headers as Record<string, string>)["x-bot-key"], env.key);
  });

  it("sends the request with the picked time and says when Horarium refuses", async () => {
    const seen: { url?: string; init?: RequestInit }[] = [];
    const ticket = { locationId: "turek", name: "Anna", phone: "+48500111222", category: "book" as const, slot: "wt 10:30", urgent: false, returning: null, start: "2026-12-08T09:30:00.000Z", staffId: 3, kind: "wizyta" as const };
    const made = await horariumCreateRequest(env, ticket, undefined, fakeFetch(201, { ok: true, number: 4, tentative: true, slotTaken: false }, seen));
    assert.equal(made.number, 4);
    const sent = JSON.parse(String(seen[0].init?.body));
    assert.deepEqual(sent, { site: "turek", category: "book", name: "Anna", phone: "+48500111222", returning: null, urgent: false, preferred: "wt 10:30", start: "2026-12-08T09:30:00.000Z", staffId: 3, kind: "wizyta" });
    await assert.rejects(horariumCreateRequest(env, ticket, undefined, fakeFetch(401, { error: "invalid bot key" }, [])), (e: unknown) => e instanceof HorariumError && e.status === 401);
  });
});
