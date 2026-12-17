import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY_END_MIN } from "./time.ts";
import { resizedEnd, stepHhmm, stepMinutes } from "./resize.ts";

const PX = 1.6;
const at = (h: number, m = 0) => h * 60 + m;

test("dragging the bottom edge snaps the end to quarter hours", () => {
  // 9:00–9:30, pulled down by 20 minutes' worth of pixels: 9:50 rounds to 9:45.
  assert.equal(resizedEnd(at(9), at(9, 30), 20 * PX, PX), at(9, 45));
  // Pulled down by 25 minutes: 9:55 rounds to 10:00.
  assert.equal(resizedEnd(at(9), at(9, 30), 25 * PX, PX), at(10));
  // Pushed up by 10 minutes: 9:20 rounds to 9:15.
  assert.equal(resizedEnd(at(9), at(9, 30), -10 * PX, PX), at(9, 15));
});

test("a visit never gets shorter than up to the first quarter after its start", () => {
  assert.equal(resizedEnd(at(9), at(9, 30), -200 * PX, PX), at(9, 15));
  assert.equal(resizedEnd(at(9, 10), at(9, 40), -200 * PX, PX), at(9, 15));
});

test("a visit never runs past the end of the calendar day", () => {
  assert.equal(resizedEnd(at(9), at(9, 30), 5000 * PX, PX), DAY_END_MIN);
});

test("a press without a real drag keeps an end that is off the grid", () => {
  assert.equal(resizedEnd(at(9), at(9, 20), 2, PX), at(9, 20));
  assert.equal(resizedEnd(at(9), at(9, 20), -3, PX), at(9, 20));
});

test("the minutes field steps by quarter hours", () => {
  assert.equal(stepMinutes(30, 1), 45);
  assert.equal(stepMinutes(30, -1), 15);
  assert.equal(stepMinutes(20, 1), 30);
  assert.equal(stepMinutes(20, -1), 15);
  assert.equal(stepMinutes(15, -1), 5);
  assert.equal(stepMinutes(5, 1), 15);
  assert.equal(stepMinutes(Number.NaN, 1), 15);
});

test("arrows in the hour field move it by quarter hours", () => {
  assert.equal(stepHhmm("9:10", 1), "09:15");
  assert.equal(stepHhmm("09:10", -1), "09:00");
  assert.equal(stepHhmm("09:00", 1), "09:15");
  assert.equal(stepHhmm("00:00", -1), "00:00");
  assert.equal(stepHhmm("23:45", 1), "23:45");
  assert.equal(stepHhmm("9:", 1), "9:");
});
