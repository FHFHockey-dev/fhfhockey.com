import { expect, test, type Locator, type Page } from "@playwright/test";

// Every filter can be seen and used at every width, on the real /rankings page.
// Made-up data and a local server only: see fixtures/rankings-edition/README.md.
const filters = (page: Page) => page.getByRole("region", { name: "Ranking filters" });
const field = (page: Page, name: string) => filters(page).locator(`label:has(> span:text-is("${name}"))`);

/** The names of the filters that share screen space with another one. */
const overlapping = (page: Page) => filters(page).evaluate((panel) => {
  const boxes = [...panel.querySelectorAll("label:has(> span)")].map((label) => ({
    name: label.querySelector("span")!.textContent!, box: label.getBoundingClientRect(),
  }));
  return boxes.flatMap((a, i) => boxes.slice(i + 1)
    .filter((b) => a.box.left < b.box.right - 1 && b.box.left < a.box.right - 1 && a.box.top < b.box.bottom - 1 && b.box.top < a.box.bottom - 1)
    .map((b) => `${a.name} / ${b.name}`));
});
/** What a click in the middle of the control lands on is the control itself. */
const isOnTop = (control: Locator) => control.evaluate((element) => {
  const box = element.getBoundingClientRect();
  return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === element;
});
/** Short desktop screens start with the filters closed. */
const open = async (page: Page, query = "") => {
  await page.goto(`/?season=20262027${query}`);
  const show = page.getByRole("button", { name: "Show controls" });
  await expect(page.getByRole("button", { name: /^(Show|Hide) controls$/ })).toBeVisible();
  if (await show.isVisible()) await show.click();
};

let outside: string[], pageErrors: string[];
test.beforeEach(async ({ context, page, request }) => {
  outside = []; pageErrors = [];
  await context.route("**/*", (route) => {
    if (["127.0.0.1", ""].includes(new URL(route.request().url()).hostname)) return route.continue();
    outside.push(route.request().url());
    return route.abort();
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  expect((await request.post("/__fixture", { data: { action: "reset", dates: ["2026-12-20"] } })).ok()).toBe(true);
});
test.afterEach(() => {
  expect(outside).toEqual([]);
  expect(pageErrors).toEqual([]);
});

for (const width of [1440, 1024, 768, 390]) {
  test(`${width}px: Window can be changed back after Last 5, 10 or 20`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page);
    const windowMenu = field(page, "Window").locator("select");
    const gamesFrom = field(page, "Games from").locator("select");
    await expect(gamesFrom).toHaveCount(0);

    for (const last of ["last5", "last10", "last20"]) {
      await windowMenu.selectOption(last);
      await expect(gamesFrom).toBeVisible();
      await windowMenu.scrollIntoViewIfNeeded();
      if (last === "last10") await page.screenshot({ path: test.info().outputPath(`filters-${width}.png`) });
      expect.soft(await overlapping(page)).toEqual([]);
      expect.soft(await isOnTop(windowMenu)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      await windowMenu.click({ trial: true }); // a real click would reach it
      await windowMenu.selectOption("season");
      await expect(gamesFrom).toHaveCount(0);
    }
  });
}

for (const width of [1440, 1024, 768, 390]) {
  test(`${width}px: goalies can use both Strength and Min Shots`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, "&entity=goalies");
    const strength = field(page, "Strength").locator("select");
    const minShots = field(page, "Min Shots").locator("input");
    await expect(minShots).toBeVisible();
    await strength.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`goalie-filters-${width}.png`) });
    expect(await overlapping(page)).toEqual([]);
    expect(await isOnTop(strength)).toBe(true);
    expect(await isOnTop(minShots)).toBe(true);
  });
}
