import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { fetchFinnhubCandles, REVALIDATE_SECONDS } from "./finnhub";

const KEY = "dummy-key-for-tests";
const START = Date.UTC(2026, 0, 5, 12, 0, 0);
const requests: { url: string; headers: Headers }[] = [];

beforeEach(() => {
  process.env.FINNHUB_API_KEY = KEY;
  requests.length = 0;
  mock.timers.enable({ apis: ["Date"], now: START });
  mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push({ url, headers: new Headers(init.headers) });
    return Response.json({ s: "ok", t: [1], o: [1], h: [1], l: [1], c: [1], v: [1] });
  });
});

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
  delete process.env.FINNHUB_API_KEY;
});

test("the request URL stays the same for 15 minutes, then changes", async () => {
  await fetchFinnhubCandles("AAPL");
  mock.timers.setTime(START + REVALIDATE_SECONDS * 1000 - 1);
  await fetchFinnhubCandles("aapl");
  mock.timers.setTime(START + REVALIDATE_SECONDS * 1000);
  await fetchFinnhubCandles("AAPL");

  const [first, last, next] = requests.map((request) => request.url);
  assert.equal(last, first);
  assert.notEqual(next, first);
});

test("the API key is sent as a header and never in the URL", async () => {
  await fetchFinnhubCandles("AAPL");

  assert.equal(requests[0]!.headers.get("X-Finnhub-Token"), KEY);
  assert.ok(!requests[0]!.url.includes(KEY));
});
