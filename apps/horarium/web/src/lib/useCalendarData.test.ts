// The hook in a real React root whose component draws nothing, so an almost empty stand-in for the page is enough.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { createElement } from "react";
import type { Root } from "react-dom/client";
import type { Appointment } from "./api.ts";
import { keptData, SETTLE_MS, signalUp, startKeeping, type CalendarData } from "./kept-days.ts";
import { useCalendarData } from "./useCalendarData.ts";
import { SPREAD_MS, visitsChanged } from "./visit-changes.ts";

const day = (id: number): CalendarData => ({ appointments: [{ id } as Appointment], schedules: [] });
const names = ["document", "window", "navigator"] as const;
const saved = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
let root: Root;
let shown: { ids: number[]; loaded: boolean; confirmed: boolean }[];
let calls: { key: string; ok: (data: CalendarData) => void }[];

const loads = new Map<string, (signal: AbortSignal) => Promise<CalendarData>>();
const loadOf = (key: string) => {
  if (!loads.has(key)) loads.set(key, () => new Promise((ok) => calls.push({ key, ok })));
  return loads.get(key)!;
};
const nobody = () => [];
function Calendar({ day: key, enabled }: { day: string; enabled: boolean }) {
  const data = useCalendarData(key, loadOf(key), nobody, enabled);
  shown.push({ ids: data.appointments.map((a) => a.id), loaded: data.loaded, confirmed: data.confirmed });
  return null;
}
const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));
/** For what React and the loader do in their own time: a fixed pause is too short on a busy CI machine. */
const until = async (done: () => boolean) => {
  for (let i = 0; i < 200 && !done(); i++) await settle(10);
};
const open = async (key: string, enabled = true) => {
  shown = [];
  root.render(createElement(Calendar, { day: key, enabled }));
  await settle();
};

beforeEach(async () => {
  calls = [];
  const page = Object.assign(new EventTarget(), { nodeType: 9, visibilityState: "visible", activeElement: null });
  Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
  Object.defineProperty(globalThis, "document", { value: page, configurable: true });
  Object.defineProperty(globalThis, "window", { value: Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }), configurable: true });
  const { createRoot } = await import("react-dom/client");
  const box = Object.assign(new EventTarget(), { nodeType: 1, nodeName: "DIV", tagName: "DIV", ownerDocument: page, namespaceURI: "http://www.w3.org/1999/xhtml", textContent: "" });
  root = createRoot(box as unknown as HTMLElement);
  signalUp(true);
});
afterEach(async () => {
  root.unmount();
  await settle();
  signalUp(false);
  for (const [name, was] of saved) {
    if (was) Object.defineProperty(globalThis, name, was);
    else delete (globalThis as Record<string, unknown>)[name];
  }
});

test("a kept day shows from the first drawing, unconfirmed, and is asked for all the same", async () => {
  startKeeping("tue")(day(1));
  await open("tue");
  await until(() => calls.length > 0);
  assert.ok(shown.length > 0 && shown.every((s) => s.ids[0] === 1 && s.loaded && !s.confirmed));
  assert.deepEqual(calls.map((c) => c.key), ["tue"]);
  signalUp(false);
  await open("tue");
  assert.deepEqual(shown.at(-1)?.ids, [1], "forgetting does not empty the screen");
  calls[0].ok(day(2));
  await settle();
  assert.deepEqual(shown.at(-1), { ids: [2], loaded: true, confirmed: true });
  await open("wed");
  assert.ok(shown.every((s) => !s.ids.length && !s.loaded), "never the day before under a new date");
});

test("the open day loads again when the server says that visits changed", async () => {
  await open("tue");
  calls[0].ok(day(1));
  await settle();
  assert.ok(keptData("tue"));
  visitsChanged();
  assert.equal(keptData("tue"), null);
  await settle(SPREAD_MS + 50);
  assert.equal(calls.length, 2);
  calls[1].ok(day(2));
  await settle();
  assert.deepEqual(shown.at(-1)?.ids, [2]);
});

test("a day loaded before the stream was up is fetched once more to be kept", async () => {
  signalUp(false);
  await open("tue");
  calls[0].ok(day(1));
  await settle();
  assert.equal(keptData("tue"), null);
  signalUp(true);
  await settle(SETTLE_MS * 2 + 300);
  assert.equal(calls.length, 2);
  calls[1].ok(day(1));
  await settle();
  assert.ok(keptData("tue"));
});

test("a view that is off takes nothing kept and asks for nothing", async () => {
  startKeeping("tue")(day(1));
  await open("tue", false);
  assert.ok(shown.every((s) => !s.loaded));
  assert.equal(calls.length, 0);
});
