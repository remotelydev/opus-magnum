import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HorariumError, horariumCancelVisit, horariumCreateRequest, horariumFreeSlots, horariumPhoneForward, horariumVisits, resolveHorariumEnv } from "./horarium.js";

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

  it("asks whether reception switched the site's forwarding on", async () => {
    const seen: { url?: string; init?: RequestInit }[] = [];
    const answer = await horariumPhoneForward(env, "poddebice", fakeFetch(200, { site: "poddebice", on: true }, seen));
    assert.equal(answer.on, true);
    assert.equal(seen[0].url, "http://app:8790/api/bot/phone-forward?site=poddebice");
    assert.equal(seen[0].init?.method, "GET");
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

  it("asks for the caller's visits and cancels one by id with the number", async () => {
    const seen: { url?: string; init?: RequestInit }[] = [];
    await horariumVisits(env, "+48600111222", "Anna Zielińska", fakeFetch(200, { visits: [] }, seen));
    assert.equal(seen[0].url, "http://app:8790/api/bot/visits?phone=%2B48600111222&name=Anna+Zieli%C5%84ska");
    await horariumCancelVisit(env, 7, "+48600111222", "Anna Zielińska", "conv_1", fakeFetch(200, { ok: true }, seen));
    assert.equal(seen[1].url, "http://app:8790/api/bot/visits/7/cancel");
    assert.deepEqual(JSON.parse(String(seen[1].init?.body)), { phone: "+48600111222", name: "Anna Zielińska", callId: "conv_1" });
  });
});
