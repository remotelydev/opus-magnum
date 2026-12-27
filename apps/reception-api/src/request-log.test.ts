import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { safeFastify } from "./server-factory.js";

describe("request log", () => {
  it("never holds the caller's name or number", async () => {
    let log = "";
    const app = safeFastify({ stream: { write: (line: string) => void (log += line) } });
    app.get("/agent/visits/:site", async () => ({}));
    await app.inject("/agent/visits/turek?phone=600100200&name=Kowalska");
    assert.match(log, /"url":"\/agent\/visits\/turek"/);
    assert.doesNotMatch(log, /600100200|Kowalska/);
    await app.close();
  });
});
