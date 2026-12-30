// The built preview, in a real browser: what unit tests cannot see. Run against a freshly seeded preview:
//   E2E_URL=http://127.0.0.1:8791 E2E_PASSWORD=... pnpm smoke
import assert from "node:assert/strict";
import { chromium, type Page } from "playwright";
import { currentStep, totpCode } from "../../../apps/horarium/src/totp.ts";
import { calendar } from "../../../packages/dentaplus-ui/src/tokens/tokens.ts";

const BASE = process.env.E2E_URL ?? "http://127.0.0.1:8791";
const PASSWORD = process.env.E2E_PASSWORD ?? "demo-demo-demo";
const SCREENS = [
  "/terminarz",
  "/terminarz?widok=tydzien",
  "/pacjenci",
  "/plany",
  "/od-bota",
  "/rejestracje",
  "/sms",
  "/statystyki",
  "/kosz",
  "/pomysly",
  "/ustawienia/grafik",
  "/ustawienia/pracownicy",
  "/ustawienia/godziny",
  "/ustawienia/uslugi",
  "/ustawienia/konta",
];

const problems: string[] = [];

/** Puts text in a field the way password managers and forced paste do: no event tells React (b77e6e5, 1bb7b87). */
async function fillSilently(page: Page, selector: string, value: string) {
  await page.locator(selector).evaluate((el, v) => void ((el as HTMLInputElement).value = v), value);
}

/** Signs in as the demo admin, setting up the authenticator app on the way. */
async function signIn(page: Page) {
  await page.goto(`${BASE}/logowanie`);
  await fillSilently(page, 'input[autocomplete="username"]', "admin");
  await fillSilently(page, 'input[autocomplete="current-password"]', PASSWORD);
  const setup = page.waitForResponse((r) => r.url().endsWith("/api/auth/2fa/setup"), { timeout: 15_000 });
  await page.getByRole("button", { name: "Zaloguj", exact: true }).click();
  const { secret } = (await (await setup).json()) as { secret: string };
  await fillSilently(page, "input#code", totpCode(secret, currentStep()));
  await page.getByRole("button", { name: "Włącz", exact: true }).click();
  await page.getByLabel("Mam zapisane kody").check();
  await page.getByRole("button", { name: "Przejdź do Horarium", exact: true }).click();
  await page.waitForURL(/terminarz/);
}

/** The window never scrolls, only the lists and panels inside it (4b03405). */
async function checkScreen(page: Page, path: string, size: string) {
  await page.goto(`${BASE}${path}`);
  await page.locator("main h1, main h2, main [data-testid], main table").first().waitFor({ timeout: 15_000 });
  await page.waitForLoadState("load");
  await page.waitForTimeout(800);
  const { tall, wide, missing } = await page.evaluate(() => {
    const page = document.scrollingElement!;
    return {
      tall: page.scrollHeight - window.innerHeight,
      wide: page.scrollWidth - window.innerWidth,
      missing: /Nie ma takiej strony|Brak dostępu/.test(document.body.innerText),
    };
  });
  if (tall > 1 || wide > 1) problems.push(`${size} ${path}: the whole page scrolls (${tall}px down, ${wide}px across)`);
  if (missing) problems.push(`${size} ${path}: not found or refused`);
}

/** The calendar's switches stay on one line each on a phone: they once stacked into a column. */
async function checkSwitches(page: Page, size: string) {
  await page.goto(`${BASE}/terminarz`);
  await page.getByRole("tablist", { name: "Widok" }).waitFor({ timeout: 15_000 });
  for (const name of ["Widok", "Placówka"]) {
    const tops = await page.getByRole("tablist", { name }).getByRole("tab").evaluateAll((tabs) => tabs.map((t) => t.getBoundingClientRect().top));
    if (new Set(tops).size !== 1) problems.push(`${size} /terminarz: the "${name}" switch wraps`);
  }
}

/** From 640 px the calendar's header is two rows: nothing drops onto a row of its own. */
async function checkHeaderRows(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${BASE}/terminarz`);
  await page.getByRole("tablist", { name: "Widok" }).waitFor({ timeout: 15_000 });
  const rows = await page
    .locator("main header")
    .first()
    .locator("button:not([role=tab]):visible, [role=tablist]:visible, input[type=search]:visible")
    .evaluateAll((controls) => new Set(controls.map((c) => Math.round((c.getBoundingClientRect().top + c.getBoundingClientRect().bottom) / 20))).size);
  if (rows !== 2) problems.push(`${width}px /terminarz: the header's controls take ${rows} rows, not 2`);
}

/** Every visit tile says whose it is, also with the columns narrow (4784ab4). */
async function checkTiles(page: Page, path: string, size: string) {
  await page.goto(`${BASE}${path}`);
  await page.locator("[data-appt]").first().waitFor({ timeout: 15_000 });
  const blank = await page.locator("[data-appt]").evaluateAll((tiles) =>
    tiles.filter((t) => t.getBoundingClientRect().height >= 12 && !(t as HTMLElement).innerText.trim()).length,
  );
  if (blank) problems.push(`${size} ${path}: ${blank} visit tiles show no text`);
}

/**
 * A visit booked in the Turek week goes to Turek (29.12.2026: Higieny clicked on a Friday in the Turek week went to
 * Poddębice, whose hours were on screen too, with no clinic field to see or change it). The demo's Higieny calendar
 * has the clinic's real schedule: Poddębice every Friday 9–18, Turek every other Friday 14–20.
 */
async function checkBookingSite(page: Page) {
  const friday = new Date(Date.now() + 8 * 86_400_000);
  while (friday.getDay() !== 5) friday.setDate(friday.getDate() + 1);
  const date = friday.toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
  await page.goto(`${BASE}/terminarz`);
  const staff = await page.evaluate(async () => (await (await fetch("/api/staff")).json()) as Array<{ id: number; kind: string; name: string }>);
  const hygiene = staff.find((s) => s.kind === "calendar" && /^Higien/.test(s.name));
  if (!hygiene) return void problems.push("booking site: no Higieny calendar in the demo data");
  await page.goto(`${BASE}/terminarz?data=${date}&placowka=turek&widok=tydzien&osoba=${hygiene.id}`);
  const column = page.getByTestId(`week-column-${date}`);
  await column.waitFor({ timeout: 15_000 });
  await page.locator("[data-block=work]").first().waitFor({ timeout: 15_000 });
  const elsewhere = await page.locator('[data-block][data-site="poddebice"]').count();
  if (elsewhere) problems.push(`booking site: the Turek week shows ${elsewhere} blocks of Poddębice's hours`);
  await column.click({ position: { x: 20, y: (10 * 60 - calendar.dayStartMinutes) * calendar.pxPerMinute + 4 } });
  const select = page.locator("select#b-site");
  await select.waitFor({ timeout: 5_000 }).catch(() => problems.push("booking site: the booking form has no clinic field"));
  if (!(await select.count())) return;
  const chosen = await select.inputValue();
  if (chosen !== "turek") problems.push(`booking site: Friday 10:00 in the Turek week is booked in "${chosen}", not Turek`);
  await page.getByTestId("site-mismatch").waitFor({ timeout: 5_000 }).catch(() => problems.push("booking site: no warning that the schedule says Poddębice"));
  await checkServicePicker(page);
}

/**
 * The service field of the booking form takes typing: the list narrows, Enter picks, and Escape closes only the
 * list, not the form (30.12.2026, the price list is too long to scroll through). The list must fit on screen.
 */
async function checkServicePicker(page: Page) {
  const field = page.locator("input#b-service");
  await field.waitFor({ timeout: 5_000 });
  await field.click();
  // "z" first: it starts names in several groups, which once left headings with no options under them.
  await field.pressSequentially("z");
  await page.keyboard.press("Backspace");
  await field.pressSequentially("ekstr");
  const listbox = page.getByRole("listbox");
  await listbox.waitFor({ timeout: 5_000 });
  const { names, inside, bareHeadings } = await listbox.evaluate((list) => {
    const r = list.getBoundingClientRect();
    const rows = [...list.children];
    return {
      names: [...list.querySelectorAll("[role=option]")].map((o) => (o as HTMLElement).innerText),
      inside: r.top >= 0 && r.bottom <= window.innerHeight && r.height > 0,
      bareHeadings: rows.filter((row, i) => row.getAttribute("role") === "presentation" && rows[i + 1]?.getAttribute("role") !== "option").length,
    };
  });
  if (!inside) problems.push("service picker: the list is cut off by the screen");
  if (bareHeadings) problems.push(`service picker: ${bareHeadings} group headings with no options under them`);
  const fits = names.filter((n) => /ekstr/i.test(n));
  if (fits.length === 0 || fits.length !== names.length - 1) problems.push(`service picker: typing "ekstr" lists ${JSON.stringify(names)}`);
  await page.keyboard.press("Enter");
  const picked = await field.inputValue();
  if (!/ekstr/i.test(picked)) problems.push(`service picker: Enter after "ekstr" picked "${picked}"`);
  await field.click();
  await listbox.waitFor({ timeout: 5_000 });
  await page.keyboard.press("Escape");
  if (!(await field.isVisible())) problems.push("service picker: Escape closed the booking form, not just the list");
  if (await listbox.isVisible()) problems.push("service picker: Escape left the list open");
  await page.keyboard.press("Escape");
}

// SMOKE_CHROMIUM: a browser already on this machine, instead of the one Playwright downloads.
const browser = await chromium.launch({ executablePath: process.env.SMOKE_CHROMIUM || undefined });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "pl-PL", timezoneId: "Europe/Warsaw" });
  const page = await context.newPage();
  let where = "sign-in";
  page.on("pageerror", (error) => problems.push(`${where}: ${error.message}`));
  page.on("response", (r) => void (r.status() >= 500 && problems.push(`${where}: ${r.status()} ${new URL(r.url()).pathname}`)));
  await signIn(page);
  for (const [size, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
    await page.setViewportSize(viewport);
    for (const path of SCREENS) {
      where = `${size} ${path}`;
      await checkScreen(page, path, size);
    }
  }
  where = "phone switches";
  await page.setViewportSize({ width: 375, height: 812 });
  await checkSwitches(page, "phone");
  for (const width of [640, 768, 1024, 1280, 1536]) {
    where = `header at ${width}px`;
    await checkHeaderRows(page, width);
  }
  // A working day with visits, whatever day this runs on: the seed books weeks ahead.
  const day = new Date(Date.now() + 86_400_000);
  while ([0, 6].includes(day.getDay())) day.setDate(day.getDate() + 1);
  const date = day.toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
  await page.setViewportSize({ width: 1440, height: 900 });
  where = "booking site";
  await checkBookingSite(page);
  for (const path of [`/terminarz?data=${date}&placowka=turek`, `/terminarz?data=${date}&placowka=all&widok=kompakt`]) {
    where = path;
    await checkTiles(page, path, "desktop");
  }
} finally {
  await browser.close();
}
assert.deepEqual(problems, []);
console.log(`smoke: ${SCREENS.length} screens at 2 sizes, the calendar tiles, the booking clinic and the service picker are fine`);
