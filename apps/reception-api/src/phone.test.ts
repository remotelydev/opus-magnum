import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "./config.js";
import { checkPhoneAuth, MISSED_CALL_NAME, missedCallTicket, phoneTranscript, siteState } from "./phone.js";

const config = loadConfig();

describe("phone auth", () => {
  it("needs the key, and the right one", () => {
    assert.deepEqual(checkPhoneAuth({}, undefined), { ok: false, status: 503, error: "missing_phone_key" });
    assert.equal(checkPhoneAuth({ "x-phone-key": "nope" }, "secret").ok, false);
    assert.deepEqual(checkPhoneAuth({ "x-phone-key": "secret" }, "secret"), { ok: true });
  });

  it("refuses anything that came through the tunnel", () => {
    const auth = checkPhoneAuth({ "x-phone-key": "secret", "cf-connecting-ip": "1.2.3.4" }, "secret");
    assert.deepEqual(auth, { ok: false, status: 403, error: "not_through_tunnel" });
  });
});

describe("site state", () => {
  it("follows the opening hours and holidays", () => {
    assert.equal(siteState(config, "turek", new Date("2026-09-14T08:00:00Z")), "open");
    assert.equal(siteState(config, "turek", new Date("2026-09-13T10:00:00Z")), "closed");
    assert.equal(siteState(config, "turek", new Date("2026-12-25T10:00:00Z")), "closed");
    assert.equal(siteState(config, "nowhere"), null);
  });
});

describe("missed call", () => {
  it("becomes a callback request with the caller's number", () => {
    const ticket = missedCallTicket(config, { site: "turek", caller: "48601234567", reason: "bot" });
    assert.equal(ticket.category, "callback");
    assert.equal(ticket.name, MISSED_CALL_NAME);
    assert.equal(ticket.phone, "+48601234567");
    assert.equal(ticket.slot, "Bot nie odebrał, oddzwonić");
  });

  it("refuses a hidden number", () => {
    assert.throws(() => missedCallTicket(config, { site: "turek", caller: "anonymous" }), /invalid_phone/);
  });
});

describe("reception transcript", () => {
  const base = { callId: "1733.5", startedAt: "2026-12-09T10:00:00Z", endedAt: "2026-12-09T10:02:00Z" };

  it("keeps the turns in order with their roles", () => {
    const { consent, record } = phoneTranscript({
      ...base,
      messages: [
        { role: "reception", text: "DentaPlus, słucham.", at: 1 },
        { role: "caller", text: "Dzień dobry, chciałbym przełożyć wizytę.", at: 3.5 },
        { role: "caller", text: "  " },
      ],
    });
    assert.equal(consent, "yes");
    assert.equal(record.handler, "human");
    assert.equal(record.durationSeconds, 120);
    assert.equal(record.messages.length, 2);
    assert.equal(record.messages[1].at, "2026-12-09T10:00:03.500Z");
  });

  it("opts out when the caller says so", () => {
    const { consent } = phoneTranscript({ ...base, messages: [{ role: "caller", text: "Nie zgadzam się na zapis." }] });
    assert.equal(consent, "no");
  });

  it("refuses broken times", () => {
    assert.throws(() => phoneTranscript({ callId: "x", startedAt: "nope", endedAt: base.endedAt }), /invalid_times/);
  });
});
