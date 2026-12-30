import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  agentAvailabilityQuery,
  agentCancelBody,
  agentFirstMessage,
  agentPrompt,
  agentTicketBody,
  callerPhone,
  DOCTOR_QUESTION,
  DYNAMIC_VARIABLE_DEFAULTS,
  hoursAnswer,
  isValidToolSecret,
  RECEPTION_QUESTION,
} from "./agent.js";
import { loadConfig } from "./config.js";
import { toVoiceLocation } from "./script.js";
import { buildTicket } from "./ticket.js";

const config = loadConfig();
const turekConfig = config.locations.find((item) => item.id === "turek");
assert.ok(turekConfig);
const turek = toVoiceLocation(turekConfig);

describe("agent tools", () => {
  it("only accepts the exact tool secret", () => {
    assert.equal(isValidToolSecret("s3cret", "s3cret"), true);
    assert.equal(isValidToolSecret("s3cre", "s3cret"), false);
    assert.equal(isValidToolSecret(undefined, "s3cret"), false);
  });

  it("answers closed with the next real opening on Christmas Eve", () => {
    const answer = hoursAnswer(config, turek, new Date("2026-12-24T09:00:00.000Z"));
    assert.equal(answer.openNow, false);
    assert.equal(answer.closedToday, true);
    assert.equal(answer.nextOpen, "w poniedziałek o 08:00");
    assert.match(answer.now, /24 grudnia 2026/);
  });

  it("answers open on a normal Monday morning", () => {
    const answer = hoursAnswer(config, turek, new Date("2026-09-14T08:00:00.000Z"));
    assert.equal(answer.openNow, true);
    assert.equal(answer.nextOpen, null);
  });

  it("requires name, phone and slot from the agent instead of falling back to the fixture", () => {
    assert.throws(() => agentTicketBody("turek", { phone: "+48500111222", slot: "wtorek" }), /invalid_name/);
    assert.throws(() => agentTicketBody("turek", { name: "Anna Nowak", slot: "wtorek" }), /invalid_phone/);
    assert.throws(() => agentTicketBody("turek", null), /invalid_name/);
  });

  it("says the clinic name without the plus sign", () => {
    assert.match(agentFirstMessage(turek), /tu DentaPlus Turek\./);
    assert.doesNotMatch(agentFirstMessage(turek), /DentaPlus\+/);
    assert.doesNotMatch(agentPrompt(config, turek), /DentaPlus\+/);
    assert.equal(hoursAnswer(config, turek).site, "DentaPlus Turek");
  });

  it("turns the agent's fields into a ticket without free text", () => {
    const body = agentTicketBody("turek", {
      name: "Anna Nowak",
      phone: "+48 500 111 222",
      category: "callback",
      slot: "jutro po 16",
      urgent: true,
      reason: "ból zęba",
    });
    const ticket = buildTicket(config, body);
    assert.equal(ticket.name, "Anna Nowak");
    assert.equal(ticket.phone, "+48500111222");
    assert.equal(ticket.category, "callback");
    assert.equal(ticket.urgent, true);
    assert.equal(ticket.returning, null);
    assert.doesNotMatch(JSON.stringify(ticket), /ból/);
    assert.equal(ticket.start, undefined);
  });

  it("keeps the free time the caller picked, only for a booking with both start and person", () => {
    const pick = { name: "Anna Nowak", phone: "500111222", slot: "wtorek 08.12 10:30, Jan Lis", start: "2026-12-08T09:30:00.000Z", staffId: "7", kind: "higienizacja" };
    const ticket = buildTicket(config, agentTicketBody("turek", pick));
    assert.equal(ticket.start, "2026-12-08T09:30:00.000Z");
    assert.equal(ticket.staffId, 7);
    assert.equal(ticket.kind, "higienizacja");
    assert.equal(buildTicket(config, agentTicketBody("turek", { ...pick, staffId: undefined })).start, undefined);
    assert.equal(buildTicket(config, agentTicketBody("turek", { ...pick, category: "callback" })).start, undefined);
  });

  // 00:30 on 26 December 2026 in Warsaw, still the 25th in UTC.
  const now = new Date("2026-12-25T23:30:00Z");
  const ask = (query: Record<string, string>) => agentAvailabilityQuery(query, "Europe/Warsaw", now);

  it("asks Horarium only for what it knows", () => {
    assert.deepEqual(ask({ kind: "higienizacja", part: "rano", from: "2027-01-08", doctor: "12", x: "y" }), {
      kind: "higienizacja", part: "rano", from: "2027-01-08", time: undefined, staffId: 12,
    });
    assert.deepEqual(ask({ kind: "zly", from: "jutro" }), { kind: "wizyta", part: undefined, from: undefined, time: undefined, staffId: undefined });
    assert.equal(ask({ from: "2027-01-05", time: "13:00" }).time, "13:00");
    assert.equal(ask({ from: "2027-01-05", time: "13" }).time, undefined);
    assert.equal(ask({ time: "13:00" }).time, undefined);
  });

  it("a specialist visit goes to Horarium as its own kind, in the query and in the ticket", () => {
    assert.equal(ask({ kind: "specjalistyczna", doctor: "6" }).kind, "specjalistyczna");
    const pick = { name: "Jan Wilk", phone: "605000111", slot: "wt 05.01 9:00, Bartosz Matusiak", start: "2027-01-05T08:00:00.000Z", staffId: 6, kind: "specjalistyczna" };
    assert.equal(buildTicket(config, agentTicketBody("turek", pick)).kind, "specjalistyczna");
  });

  it("the prompt names specialists only from Horarium's list and keeps specialist-only doctors off ordinary visits", () => {
    const prompt = agentPrompt(config, turek);
    assert.match(prompt, /# Specjaliści/);
    assert.match(prompt, /O specjalizacjach mów tylko na podstawie tej listy, nie zgaduj/);
    assert.match(prompt, /kind = "specjalistyczna"/);
    assert.match(prompt, /"onlySpecialist" = true przyjmuje od Ciebie tylko konsultacje specjalistyczne/);
    assert.match(prompt, /Nigdy nie zapisuj do niego zwykłej wizyty ani zabiegu/);
    // Bartosz (30.12): with the specialists only a consultation, never a procedure straight away.
    assert.match(prompt, /U specjalistów umawiasz tylko konsultację specjalistyczną, nigdy od razu zabieg/);
    assert.match(prompt, /zacznij slot od słowa "konsultacja"/);
  });

  it("takes the day and month as the next such day, never a past one and at most a year ahead", () => {
    assert.equal(ask({ from: "2026-12-26" }).from, "2026-12-26");
    assert.equal(ask({ from: "2026-12-25" }).from, "2027-12-25");
    assert.equal(ask({ from: "2026-01-05" }).from, "2027-01-05");
    assert.equal(ask({ from: "2030-03-10" }).from, "2027-03-10");
    assert.equal(ask({ from: "2027-02-29" }).from, "2028-02-29");
    assert.equal(ask({ from: "2027-02-30", time: "13:00" }).from, undefined);
  });
});

describe("agent prompt", () => {
  it("opens with the AI disclosure and keeps the script rules", () => {
    assert.match(agentFirstMessage(turek), /Jestem Ola, wirtualna asystentka/);
    const prompt = agentPrompt(config, turek);
    assert.match(prompt, /nie łączysz rozmów/);
    assert.doesNotMatch(prompt, /transfer_to_number/);
    // Through the clinic's Asterisk: the bot transfers on request, and only when the clinic is open.
    const transferring = agentPrompt(config, turek, { transfer: true });
    assert.match(transferring, /"Już łączę\."/);
    assert.match(transferring, /transfer_to_number/);
    // Whether reception can take the call comes from Asterisk with the call, not from the hours tool.
    assert.match(transferring, /Czy recepcja może teraz odebrać rozmowę: \{\{sip_recepcja\}\}/);
    assert.match(transferring, /Jeśli "nie", nie obiecuj połączenia/);
    assert.doesNotMatch(transferring, /nie łączysz rozmów/);
    assert.match(prompt, /Łąkowa/);
    assert.match(prompt, /Poddębice/);
    assert.match(prompt, /sprawdz_godziny/);
    assert.match(prompt, /Nie stawiasz diagnoz/);
    assert.match(prompt, /SOR/);
    assert.match(prompt, /nie zapisuj/);
    assert.match(agentFirstMessage(turek), /Rozmowa jest zapisywana, szczegóły na dentaplus kropka pl ukośnik rodo\. Do którego lekarza szukać terminu\?$/);
    assert.doesNotMatch(prompt, /32 dni|trzydzieści dwa/);
    assert.match(prompt, /Czy wszystko się zgadza/);
    assert.match(prompt, /mów bezosobowo/);
    assert.match(prompt, /rejestracja telefonicznie lub SMS-em/);
    assert.doesNotMatch(prompt, /potwierdzi (termin )?SMS-em/);
    assert.match(prompt, /Do usłyszenia", nigdy "Do widzenia/);
    assert.match(prompt, /Chwileczkę, sprawdzam/);
  });

  it("knows today's date without a tool call, and keeps the hours tool for opening questions", () => {
    const prompt = agentPrompt(config, turek);
    // At the very end, so the text before it stays the same from day to day (prompt caching).
    assert.ok(prompt.endsWith("\n\nDzisiaj: {{system__time_date}}"));
    assert.doesNotMatch(prompt, /system__time_utc/);
    assert.match(prompt, /w rozmowie nigdy go nie wypowiadaj: wystarczy dzień i miesiąc/);
    assert.match(prompt, /czy gabinet jest teraz otwarty albo kiedy będzie otwarty, zawsze użyj narzędzia sprawdz_godziny/);
  });
});

describe("caller's visits", () => {
  it("takes only a real caller number", () => {
    assert.equal(callerPhone("+48 600 111 222"), "+48600111222");
    assert.equal(callerPhone("600111222"), "600111222");
    for (const hidden of ["", "anonymous", "unknown", "123", undefined, "{{system__caller_id}}"]) {
      assert.equal(callerPhone(hidden), null, String(hidden));
    }
  });

  it("cancels only a visit picked by its id, with the caller's number", () => {
    assert.deepEqual(agentCancelBody({ visitId: "42", phone: "+48600111222", name: " Anna  Zielińska ", callId: "conv_1" }), { visitId: 42, phone: "+48600111222", name: "Anna Zielińska", callId: "conv_1" });
    assert.equal(agentCancelBody({ visitId: 42, phone: "anonymous", name: "Anna Zielińska" }).phone, null);
    assert.throws(() => agentCancelBody({ visitId: 42, phone: "+48600111222" }), /invalid_name/);
    assert.throws(() => agentCancelBody({ visitId: "wtorek", phone: "+48600111222" }), /invalid_visitId/);
    assert.throws(() => agentCancelBody(null), /invalid_visitId/);
  });

  it("the prompt cancels on request after a yes, and leaves rescheduling to reception", () => {
    const prompt = agentPrompt(config, turek);
    assert.match(prompt, /sprawdz_wizyty_pacjenta z name = imię i nazwisko/);
    assert.match(prompt, /nigdy nie mów o wizytach, które już się odbyły/);
    assert.match(prompt, /Dopiero po wyraźnym "tak" użyj odwolaj_wizyte/);
    assert.match(prompt, /Przełożenie z/);
    assert.match(prompt, /Nie odwołuj obecnej wizyty/);
  });
});


describe("ticket slot", () => {
  it("holds the longest thing the agent is told to write: a hygiene visit, weekday, date, time and a long name", () => {
    const slot = "higienizacja, poniedziałek 28.12 10:30, Aleksandra Kowalska-Nowak";
    const ticket = buildTicket(config, { locationId: "turek", name: "Jan Testowy", phone: "600100200", slot });
    assert.equal(ticket.slot, slot);
  });
});

describe("greeting while reception can take the call", () => {
  const conf = readFileSync(new URL("../phone/asterisk/conf/extensions.conf", import.meta.url), "utf8");
  const section = (name: string) => conf.split(`\n[${name}]\n`)[1].split("\n[")[0];

  it("ends with the question Asterisk sends, and the doctor question without Asterisk", () => {
    assert.match(agentFirstMessage(turek, { transfer: true }), /ukośnik rodo\. \{\{sip_pytanie\}\}$/);
    assert.ok(agentFirstMessage(turek).endsWith(` ${DOCTOR_QUESTION}`));
    assert.match(agentPrompt(config, turek, { transfer: true }), /kończyło się pytaniem "\{\{sip_pytanie\}\}"/);
    // A test call in the ElevenLabs panel has no headers: as outside opening hours.
    assert.deepEqual(DYNAMIC_VARIABLE_DEFAULTS, { sip_recepcja: "nie", sip_pytanie: DOCTOR_QUESTION });
  });

  it("has the same sentences in the dialplan as in the agent", () => {
    assert.equal(RECEPTION_QUESTION, "Mogę umówić Twoją wizytę albo połączyć z recepcją.");
    assert.match(section("globals"), new RegExp(`^QUESTION_RECEPTION=${RECEPTION_QUESTION.replace(/\./g, "\\.")}$`, "m"));
    assert.match(section("globals"), new RegExp(`^QUESTION_DOCTOR=${DOCTOR_QUESTION.replace(/[.?]/g, "\\$&")}$`, "m"));
  });

  it("tells the bot on every call whether reception can take it", () => {
    const out = section("bot-out");
    assert.match(out, /PJSIP_HEADER\(add,X-Recepcja\)=\$\{BOT_RECEPTION\}/);
    assert.match(out, /PJSIP_HEADER\(add,X-Pytanie\)=\$\{QUESTION_RECEPTION\}/);
    assert.match(out, /PJSIP_HEADER\(add,X-Pytanie\)=\$\{QUESTION_DOCTOR\}/);
    // Set before the bot is dialled, inherited by its channel, "tak" only when the reception to ring is open.
    const inbound = section("inbound").split("\n");
    const set = inbound.findIndex((line) => line.includes("Gosub(bot-reception,s,1)"));
    const dial = inbound.findIndex((line) => line.includes("@elevenlabs,"));
    assert.ok(set >= 0 && set === dial - 1, "bot-reception right before the bot is dialled");
    const reception = section("bot-reception");
    assert.match(reception, /Set\(_BOT_RECEPTION=nie\)/);
    assert.match(reception, /"\$\{DESK_TRIED\}" = "1"\]\?done/);
    // Open: the reception desk-contacts picked (the site's own, or DESK_SITE's when shared).
    assert.match(reception, /"\$\{DESKS\}" != "" & "\$\{DESK_STATE\}" = "open"/);
    assert.match(reception, /Gosub\(desk-contacts,s,1\)/);
  });
});
