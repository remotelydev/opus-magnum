import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { loadConfig } from "./config.js";
import { callStateUpdate, checkPhoneAuth, deskForPhone, MISSED_CALL_NAME, missedCallTicket, phoneTranscript, siteState } from "./phone.js";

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

describe("call state (Kto dzwoni)", () => {
  it("passes on the call, with the caller as +48…", () => {
    assert.deepEqual(callStateUpdate(config, { id: "1766400000.42", site: "poddebice", caller: "48600111222", state: "ringing" }), {
      id: "1766400000.42",
      site: "poddebice",
      caller: "+48600111222",
      state: "ringing",
    });
    assert.equal(callStateUpdate(config, { id: "1.2", site: "turek", caller: "", state: "ended" }).caller, null);
  });

  it("refuses what Asterisk would never send", () => {
    assert.throws(() => callStateUpdate(config, { id: "1.2", site: "nowhere", state: "ringing" }), /unknown_site/);
    assert.throws(() => callStateUpdate(config, { id: "1.2", site: "turek", state: "dialling" }), /invalid_state/);
    assert.throws(() => callStateUpdate(config, { id: "a b", site: "turek", state: "ringing" }), /invalid_call_id/);
  });
});

describe("dialplan: a call to reception", () => {
  const conf = readFileSync(new URL("../phone/asterisk/conf/extensions.conf", import.meta.url), "utf8");
  const desk = conf.split("\n[desk]\n")[1].split("\n[")[0].split("\n").filter((line) => !line.trim().startsWith(";"));
  const at = (text: string) => {
    const lines = desk.flatMap((line, i) => (line.includes(text) ? [i] : []));
    assert.equal(lines.length, 1, `${text}: once in [desk]`);
    return lines[0];
  };

  it("is on reception's screen before the notice, once", () => {
    assert.ok(at("call-state,s,1(ringing)") > at("?none)"));
    assert.ok(at("call-state,s,1(ringing)") < at("?record)"));
    assert.ok(at("call-state,s,1(ringing)") < at("Answer()"));
  });

  it("is recorded, and rings the desk, only after the notice was played", () => {
    assert.ok(at("Playback(custom/zapis-") < at(",MixMonitor("));
    const dial = desk.slice(at("n(record)")).findIndex((line) => line.includes("Dial(")) + at("n(record)");
    assert.ok(dial > at(",MixMonitor("));
  });
});

describe("deskForPhone", () => {
  it("is absent only when Horarium says so; unset, errors and no answer ring the desk as before", async () => {
    assert.equal(await deskForPhone(async () => ({ state: "absent" })), "absent");
    assert.equal(await deskForPhone(async () => ({ state: "present" })), "present");
    assert.equal(await deskForPhone(async () => ({ state: "unset" })), "present");
    const errors: string[] = [];
    assert.equal(await deskForPhone(async () => Promise.reject(new Error("horarium_unreachable")), (e) => errors.push(e.message)), "present");
    assert.deepEqual(errors, ["horarium_unreachable"]);
  });
});

describe("dialplan: a site with no reception of its own", () => {
  const conf = readFileSync(new URL("../phone/asterisk/conf/extensions.conf", import.meta.url), "utf8");
  const section = (name: string) =>
    conf
      .split(`\n[${name}]\n`)[1]
      .split("\n[")[0]
      .split("\n")
      .filter((line) => !line.trim().startsWith(";"))
      .join("\n");

  it("rings DESK_SITE's desk phones only while DESK_SITE is open, and only with PHONE_DESK_SHARE on", () => {
    const contacts = section("desk-contacts");
    assert.match(contacts, /"\$\{DESK_SHARE\}" != "on"\]\?done/);
    assert.match(contacts, /\/phone\/route\?site=\$\{DESK_SITE\}/);
    assert.match(contacts, /"\$\{DESK_STATE\}" = "open"\]\?main:done/);
    assert.match(conf, /^DESK_SHARE=@PHONE_DESK_SHARE@$/m);
  });

  it("is offered to the caller and transferred by the state of the reception that would answer", () => {
    for (const name of ["bot-reception", "from-bot-transfer"]) {
      const body = section(name);
      assert.ok(body.indexOf("Gosub(desk-contacts,s,1)") < body.indexOf("DESK_STATE"), name);
      assert.doesNotMatch(body, /"\$\{STATE\}"/, name);
    }
  });

  it("does not ring a site's own phone while nobody is at its desk (desk hours), but still shares", () => {
    const lines = section("desk-contacts").split("\n");
    const at = (pattern: RegExp) => lines.findIndex((line) => pattern.test(line));
    const ask = at(/Set\(SITE_DESK=\$\{CURL\(\$\{API\}\/phone\/desk\?site=\$\{SITE\}\)\}\)/);
    const skip = at(/"\$\{SITE_DESK\}" = "absent"\]\?share\)/);
    const own = at(/PJSIP_DIAL_CONTACTS\(recepcja-\$\{SITE\}\)/);
    const forward = at(/FWD_\$\{SITE\}/);
    const share = at(/^ same => n\(share\),GotoIf\(\$\["\$\{DESKS\}" != "" \| "\$\{DESK_SHARE\}" != "on"\]\?done\)/);
    assert.ok(ask > 0 && ask < skip && skip < own && own < forward && forward < share, lines.join("\n"));
    // Asked once per call: bot-reception and the transfer both go through here.
    assert.match(lines[ask], /ExecIf\(\$\["\$\{SITE_DESK\}" = ""\]/);
  });

  it("hears Polish ringing while a transfer rings the desk", () => {
    const tones = readFileSync(new URL("../phone/asterisk/conf/indications.conf", import.meta.url), "utf8");
    assert.match(tones, /^country=pl$/m);
    assert.match(tones, /^ring = 425\/1000,0\/4000$/m);
    assert.match(section("desk"), /Dial\(\$\{DESKS\},\$\{ARG1\},r/);
  });
});
