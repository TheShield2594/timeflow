/**
 * Flows that passed the whole unit suite while broken, because jsdom has
 * no layout and no pointer capture, and `fireEvent.click` skips the pointer
 * path (#214). It is a tripwire, not a second suite: add a flow here only for
 * a bug the unit tests structurally could not see.
 *
 * Time is pinned with the page clock to a Wednesday afternoon, so the day bar
 * has gaps on both sides of the entry and the timer can run twenty minutes in
 * no time at all. A stop under a minute is discarded, so the clock is the only
 * way to log anything from a real Start. Twenty, not more: past thirty minutes
 * without input the idle guard puts a must-choose prompt over the page.
 */
import { test, expect, type Page } from "@playwright/test";

// 3 pm on Wednesday 9 September 2026, New York (EDT).
const NOW = "2026-09-09T15:00:00-04:00";

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date(NOW) });
  await page.goto("/");
});

async function createProject(page: Page, name: string) {
  await page.getByRole("button", { name: "Projects" }).click();
  await page.getByRole("button", { name: "Create a project" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(name).first()).toBeVisible();
}

/** Start the timer on `project`, let `minutes` pass, stop it, and save the stop sheet. */
async function logWithTimer(page: Page, project: string, minutes: number) {
  await page.getByRole("button", { name: "Timer" }).click();
  await page.getByRole("button", { name: /Pick a project/ }).click();
  await page.getByRole("option", { name: new RegExp(project) }).click();
  await page.getByRole("button", { name: "Start" }).click();
  await page.clock.fastForward(minutes * 60_000);
  await page.getByRole("button", { name: "Stop" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toBeHidden();
}

async function timesheetRows(page: Page) {
  await page.getByRole("button", { name: "Timesheet" }).click();
  return page.locator(".list-row");
}

test("start, stop and save from the stop sheet", async ({ page }) => {
  await createProject(page, "Smoke");
  await logWithTimer(page, "Smoke", 20);

  const rows = await timesheetRows(page);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("20m");
});

test("a day-bar gap answers a mouse click, and saving fills it", async ({ page }) => {
  await createProject(page, "Smoke");
  await logWithTimer(page, "Smoke", 20);

  await page.getByRole("button", { name: "Timer" }).click();
  // A real pointer click: the track captures the pointer on pointerdown, and a
  // gap that only worked from the keyboard shipped once.
  await page.getByRole("button", { name: /^Log the untracked time from/ }).first().click();

  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toBeHidden();

  const rows = await timesheetRows(page);
  await expect(rows).toHaveCount(2);
});

test("editing an entry to end after midnight and splitting keeps both halves", async ({ page }) => {
  await createProject(page, "Smoke");
  await logWithTimer(page, "Smoke", 20);

  const rows = await timesheetRows(page);
  await rows.first().click();
  const sheet = page.getByRole("dialog");
  // 10:00 pm to 1:00 am: three hours across midnight.
  await sheet.getByLabel("Time", { exact: true }).fill("22:00");
  await sheet.getByLabel("End time").fill("01:00");
  await sheet.getByRole("button", { name: "Split at midnight" }).click();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toBeHidden();

  await expect(rows).toHaveCount(2);
  const text = await rows.allInnerTexts();
  expect(text.some((t) => /\b2h\b/.test(t))).toBe(true); // 10 pm – midnight
  expect(text.some((t) => /\b1h\b/.test(t))).toBe(true); // midnight – 1 am
});

test("moving a short entry on the calendar keeps its duration", async ({ page }) => {
  await createProject(page, "Smoke");
  await logWithTimer(page, "Smoke", 20);
  await page.getByRole("button", { name: "Calendar" }).click();

  const block = page.locator("[data-entry-id]").first();
  await expect(block).toBeVisible();
  const box = (await block.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 80, { steps: 8 });
  await page.mouse.up();

  const rows = await timesheetRows(page);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("20m");
  // It moved: 3:00 – 3:30 pm is no longer where it sits.
  await expect(rows.first()).not.toContainText("3:00 PM");
  expect(await rows.first().innerText()).toMatch(/\d{1,2}:\d{2} [AP]M – \d{1,2}:\d{2} [AP]M/);
});

// 1280px at 400% zoom is a 320 x 256 window (WCAG 1.4.10). jsdom has no layout,
// so nothing in the unit suite can see a page start scrolling sideways.
test("zoomed to 400%, every page reads by scrolling one way", async ({ page }) => {
  await createProject(page, "Smoke");
  await logWithTimer(page, "Smoke", 20);
  await page.setViewportSize({ width: 320, height: 256 });

  const menu = page.getByRole("button", { name: "Menu" });
  for (const name of ["Timer", "Timesheet", "Calendar", "Reports", "Projects"]) {
    await menu.click();
    await page.getByRole("navigation").getByRole("button", { name }).click();
    await expect(page.getByRole("navigation")).toBeHidden();
    // The item that was pressed has just been hidden; focus must not go with it.
    await expect(menu).toBeFocused();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBe(320);
  }
});
