import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "./config.js";
import { polishHolidays } from "./holidays.js";
import { hoursSummary, isOpenAt, nextOpenLabel, noticeLine, reply, toVoiceLocation } from "./script.js";

const config = loadConfig();
const tz = config.timezone;

const mondayOpen = new Date("2026-09-14T08:00:00.000Z");
const saturdayClosed = new Date("2026-09-12T14:30:00.000Z");
const sundayClosed = new Date("2026-09-13T10:00:00.000Z");

describe("opening hours", () => {
  const turek = config.locations.find((item) => item.id === "turek");
  assert.ok(turek);

  it("is open Monday late morning", () => {
    assert.equal(isOpenAt(turek.hours, mondayOpen, tz), true);
  });

  it("is closed Saturday after 15:00", () => {
    assert.equal(isOpenAt(turek.hours, saturdayClosed, tz), false);
  });

  it("is closed Sunday", () => {
    assert.equal(isOpenAt(turek.hours, sundayClosed, tz), false);
  });

  it("spoken hours change when config hours change", () => {
    const tweaked = structuredClone(turek.hours);
    tweaked.monday = { open: "09:00", close: "17:00" };
    const spoken = hoursSummary(tweaked);
    assert.match(spoken, /poniedziałek 09:00–17:00/);
    assert.match(spoken, /wtorek–piątek 08:00–20:00/);
    assert.doesNotMatch(spoken, /poniedziałek–piątek 08:00–20:00/);
  });
});

describe("public holidays", () => {
  const turek = config.locations.find((item) => item.id === "turek");
  assert.ok(turek);

  it("computes the Easter-based holidays", () => {
    const days = polishHolidays(2026);
    assert.ok(days.includes("2026-04-05"));
    assert.ok(days.includes("2026-04-06"));
    assert.ok(days.includes("2026-05-24"));
    assert.ok(days.includes("2026-06-04"));
    assert.ok(polishHolidays(2027).includes("2027-03-29"));
  });

  it("is closed on a holiday during normal hours", () => {
    assert.equal(isOpenAt(turek.hours, new Date("2026-12-24T09:00:00.000Z"), tz), false);
    assert.equal(isOpenAt(turek.hours, new Date("2026-04-06T08:00:00.000Z"), tz), false);
    assert.equal(isOpenAt(turek.hours, new Date("2026-12-28T09:00:00.000Z"), tz), true);
  });

  it("skips holidays when saying when the clinic opens", () => {
    const evening = new Date("2026-12-23T19:30:00.000Z");
    assert.equal(nextOpenLabel(turek.hours, evening, tz), "w poniedziałek o 08:00");
  });

  it("treats closedDates from the clinic file as closed", () => {
    const friday = new Date("2026-10-23T08:00:00.000Z");
    assert.equal(isOpenAt(turek.hours, friday, tz), true);
    assert.equal(isOpenAt(turek.hours, friday, tz, ["2026-10-23"]), false);
  });
});

describe("script fixtures", () => {
  it("pending consent only plays the recording notice and does not transcribe", () => {
    const result = reply(config, {
      locationId: "turek",
      now: mondayOpen,
      consent: "pending",
    });
    assert.match(result.lines[0] ?? "", /Rozmowa jest zapisywana/);
    assert.doesNotMatch(result.lines[0] ?? "", /nagryw/);
    assert.match(result.lines[0] ?? "", /wirtualna asystentka/);
    assert.equal(result.transcribe, false);
    assert.equal(result.action, "none");
  });

  it("opt-out still answers hours and never transcribes", () => {
    const result = reply(config, {
      locationId: "poddebice",
      now: mondayOpen,
      consent: "no",
      intent: "hours",
    });
    assert.equal(result.transcribe, false);
    assert.match(result.lines.join(" "), /Nie będę transkrybować/);
    assert.match(result.lines.join(" "), /Poddębice/);
    assert.match(result.lines.join(" "), /Krasickiego/);
    assert.equal(result.action, "none");
  });

  it("hours answer each location with its own address, phone and hours", () => {
    const answers = config.locations.map((location) => ({
      location,
      text: reply(config, { locationId: location.id, now: mondayOpen, consent: "yes", intent: "hours" }).lines.join(" "),
    }));
    assert.ok(answers.length >= 2);
    const digits = (value: string) => value.replace(/\D/g, "").slice(-9);
    for (const { location, text } of answers) {
      assert.ok(text.includes(hoursSummary(location.hours)), `${location.id}: hours`);
      assert.ok(text.includes(location.address), `${location.id}: address`);
      assert.ok(text.replace(/\D/g, "").includes(digits(location.phone)), `${location.id}: phone`);
      for (const other of answers.filter((entry) => entry.location.id !== location.id)) {
        assert.ok(!text.replace(/\D/g, "").includes(digits(other.location.phone)), `${location.id} leaks ${other.location.id} phone`);
      }
    }
  });

  it("booking asks for fields and does not promise a clock time", () => {
    const result = reply(config, {
      locationId: "turek",
      now: mondayOpen,
      consent: "yes",
      intent: "book",
    });
    assert.equal(result.action, "collect_booking");
    assert.match(result.lines.join(" "), /SMS/);
    assert.match(result.lines.join(" "), /Nie obiecuję konkretnej godziny/);
    assert.match(result.lines.join(" "), /pilna/);
    assert.doesNotMatch(result.lines.join(" "), /powód/);
  });

  it("emergency while open transfers and does not diagnose", () => {
    const result = reply(config, {
      locationId: "turek",
      now: mondayOpen,
      consent: "yes",
      intent: "emergency",
    });
    assert.equal(result.action, "transfer");
    const text = result.lines.join(" ");
    assert.match(text, /Nie stawiam diagnozy/);
    assert.doesNotMatch(text, /antybiotyk|płukać|ibuprofen/i);
  });

  it("emergency while closed leaves a ticket and points to SOR", () => {
    const result = reply(config, {
      locationId: "turek",
      now: sundayClosed,
      consent: "yes",
      intent: "emergency",
    });
    assert.equal(result.action, "ticket");
    const text = result.lines.join(" ");
    assert.match(text, /SOR/);
    assert.match(text, /zgłoszenie/);
    assert.doesNotMatch(text, /łączę z recepcją/i);
  });

  it("human request while closed tickets and does not fake a transfer", () => {
    const result = reply(config, {
      locationId: "poddebice",
      now: saturdayClosed,
      consent: "yes",
      intent: "human",
    });
    assert.equal(result.action, "ticket");
    assert.match(result.lines.join(" "), /nieczynna/i);
    assert.match(result.lines.join(" "), /Nie łączę teraz z człowiekiem/);
  });

  it("angry caller while open transfers", () => {
    const result = reply(config, {
      locationId: "turek",
      now: mondayOpen,
      consent: "yes",
      intent: "book",
      angry: true,
    });
    assert.equal(result.action, "transfer");
  });
});

describe("noticeLine", () => {
  it("names DentaPlus's RODO page by default", () => {
    const line = noticeLine(toVoiceLocation(config.locations[0]!));
    assert.match(line, /dentaplus kropka pl ukośnik rodo/);
  });

  it("uses the site's own RODO page when set (demo clinic)", () => {
    const line = noticeLine(toVoiceLocation({ ...config.locations[0]!, name: "Klinika Uśmiech", privacySpoken: "przykład kropka pl ukośnik rodo" }));
    assert.match(line, /tu Klinika Uśmiech\./);
    assert.match(line, /szczegóły na przykład kropka pl ukośnik rodo\./);
    assert.doesNotMatch(line, /dentaplus/);
  });
});
