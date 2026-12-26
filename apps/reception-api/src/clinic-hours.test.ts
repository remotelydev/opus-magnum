import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { agentPrompt, hoursAnswer } from "./agent.js";
import { withClinicHours } from "./clinic-hours.js";
import { findLocation, loadConfig } from "./config.js";
import type { HorariumSiteHours } from "./horarium.js";
import { siteState } from "./phone.js";
import { toVoiceLocation } from "./script.js";

const config = loadConfig();
const turek = findLocation(config, "turek")!;
const day = (opens: string | null, closes: string | null) => ({ open: opens !== null, opens, closes });
// Horarium: Monday to Friday 09:00–17:00; Tuesday 15.09 closed, Saturday 19.09 open.
const site: HorariumSiteHours = {
  id: "turek",
  week: [...Array.from({ length: 5 }, () => day("09:00", "17:00")), day(null, null), day(null, null)],
  days: [
    { date: "2026-09-14", note: null, ...day("09:00", "17:00") },
    { date: "2026-09-15", note: "szkolenie", ...day(null, null) },
    { date: "2026-09-19", note: null, ...day("10:00", "14:00") },
    { date: "2026-12-25", note: null, ...day("09:00", "17:00") },
  ],
};
const location = withClinicHours(turek, site);
const inClinic = { ...config, locations: [location] };

describe("opening hours from Horarium", () => {
  it("routes calls by Horarium's week and changed days", () => {
    assert.equal(siteState(inClinic, "turek", new Date("2026-09-14T06:30:00Z")), "closed"); // 08:30, open in the file
    assert.equal(siteState(inClinic, "turek", new Date("2026-09-14T07:30:00Z")), "open");
    assert.equal(siteState(inClinic, "turek", new Date("2026-09-15T10:00:00Z")), "closed");
    assert.equal(siteState(inClinic, "turek", new Date("2026-09-19T09:00:00Z")), "open");
  });

  it("tells the bot the same, and keeps holidays closed", () => {
    const answer = hoursAnswer(config, toVoiceLocation(location), new Date("2026-09-15T10:00:00Z"));
    assert.equal(answer.openNow, false);
    assert.equal(answer.closedToday, true);
    assert.equal(answer.nextOpen, "jutro o 09:00");
    assert.match(answer.hours, /09:00–17:00/);
    assert.equal(siteState(inClinic, "turek", new Date("2026-12-25T10:00:00Z")), "closed");
  });

  it("leaves no hours in the agent's prompt to go stale", () => {
    assert.doesNotMatch(agentPrompt(config, toVoiceLocation(turek)), /\d{2}:\d{2}–\d{2}:\d{2}|poniedziałek–/);
  });

  it("keeps the file's hours when Horarium has none", () => {
    assert.equal(withClinicHours(turek, undefined), turek);
    assert.equal(withClinicHours(turek, { ...site, week: Array.from({ length: 7 }, () => day(null, null)) }), turek);
  });
});
