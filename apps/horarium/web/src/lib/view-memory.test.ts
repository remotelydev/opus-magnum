import assert from "node:assert/strict";
import { test } from "node:test";
import { backLabel, captureScrolls, forgetReturn, peekScroll } from "./view-memory.ts";

const area = (key: string, top: number, left = 0) => ({ dataset: { scrollKey: key }, scrollTop: top, scrollLeft: left });
const root = (...els: ReturnType<typeof area>[]) => ({ querySelectorAll: () => els }) as unknown as ParentNode;

test("opening the card notes each scroll area; going elsewhere by the menu forgets them", () => {
  captureScrolls(root(area("calendar-day", 640, 120), area("plans", 0)));
  assert.deepEqual(peekScroll("calendar-day"), { top: 640, left: 120 });
  assert.deepEqual(peekScroll("plans"), { top: 0, left: 0 });
  // A second card replaces what was noted before.
  captureScrolls(root(area("plans", 300)));
  assert.equal(peekScroll("calendar-day"), null);
  forgetReturn();
  assert.equal(peekScroll("plans"), null);
});

test("Powróć says where it goes", () => {
  assert.equal(backLabel("calendar"), "Powrót do terminarza");
  assert.equal(backLabel("plans"), "Powrót do planów leczenia");
  assert.equal(backLabel("patients"), "Powrót do listy pacjentów");
  assert.equal(backLabel("opening"), "Powróć");
});
