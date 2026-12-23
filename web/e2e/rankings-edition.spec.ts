import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// One page load stays on one publication, on the real page with the real API handlers.
// Made-up data and a local server only: see fixtures/rankings-edition/README.md.
const OLDEST = "2026-12-19", OLD = "2026-12-20", NEW = "2026-12-21";
const SHOWN = { [OLDEST]: "Dec 19, 2026", [OLD]: "Dec 20, 2026", [NEW]: "Dec 21, 2026" };
const NEWER_NOTICE = `New rankings are available for ${SHOWN[NEW]}. This page still shows ${SHOWN[OLD]}.`;
const withdrawnNotice = (date: keyof typeof SHOWN) =>
  `The ${SHOWN[date]} rankings are no longer available, so the whole page was reloaded.`;

type Answer = { part: string; asked: string | null; status: number; dates: string[] };
let outside: string[], pageErrors: string[], answers: Promise<Answer>[];

const fixture = async (request: APIRequestContext, action: string, ...dates: string[]) => {
  expect((await request.post("/__fixture", { data: { action, dates } })).ok()).toBe(true);
};
const rows = (page: Page) => page.getByRole("button", { name: /^Select Skater \d+$/ });
const order = (page: Page) => rows(page).evaluateAll((buttons) =>
  buttons.map((button) => Number(button.getAttribute("aria-label")!.replace("Select Skater ", ""))));
const range = (from: number, to: number) => Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => from + Math.sign(to - from) * i);
const parts = (page: Page) => ({
  header: page.getByText("Dataset snapshot", { exact: true }).locator(".."),
  comparison: page.getByRole("complementary", { name: "Comparison context" }),
  snapshot: page.getByRole("region", { name: "Composite status" }),
});
/** The table order, the header date, the side snapshot and Comparison all show one edition. */
const showsWhole = async (page: Page, date: keyof typeof SHOWN, expected: number[]) => {
  await expect.poll(() => order(page)).toEqual(expected);
  const { header, comparison, snapshot } = parts(page);
  await expect(header).toContainText(SHOWN[date]);
  await expect(comparison).toContainText(date);
  await expect(snapshot).toContainText(`Snapshot ${date}.`);
  for (const other of Object.keys(SHOWN).filter((key) => key !== date)) {
    await expect(comparison).not.toContainText(other);
    await expect(snapshot).not.toContainText(other);
  }
};
const picture = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });

test.beforeEach(async ({ context, page }) => {
  outside = []; pageErrors = []; answers = [];
  const local = (url: string) => ["127.0.0.1", ""].includes(new URL(url).hostname); // "" is data: and blob:
  await context.route("**/*", (route) => {
    if (local(route.request().url())) return route.continue();
    outside.push(route.request().url());
    return route.abort();
  });
  page.on("websocket", (socket) => { if (!local(socket.url())) outside.push(socket.url()); });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    const url = new URL(response.url());
    const part = url.pathname.match(/contextual-rankings\/(matrix|comparison|snapshot)$/)?.[1];
    if (!part) return;
    answers.push(response.text().then((body) => ({
      part, asked: url.searchParams.get("as_of_date"), status: response.status(),
      dates: [...new Set([...body.matchAll(/"snapshotDate":"([^"]+)"/g)].map((match) => match[1]))],
    })));
  });
});

test.afterEach(async ({ request }) => {
  expect((await Promise.all(answers)).filter((answer) => answer.status === 200 && answer.dates.length !== 1)).toEqual([]);
  expect(outside).toEqual([]);
  expect((await (await request.get("/__fixture")).json()).refused).toEqual([]);
  expect(pageErrors).toEqual([]);
});

for (const viewport of [{ width: 1440, height: 1200 }, { width: 390, height: 844 }]) {
  test.describe(`${viewport.width}px`, () => {
    test.use({ viewport });
    const open = (page: Page, extra = "") => page.goto(`/?season=20262027&selected_player=1&density=detailed${extra}`);

    test("a new edition waits for the button, and paging and Comparison stay on the first one", async ({ page, request }) => {
      await fixture(request, "reset", OLD);
      await open(page);
      await showsWhole(page, OLD, range(1, 10));
      await picture(page, "1-first-edition");

      await fixture(request, "publish", NEW);
      await page.getByRole("button", { name: "Next" }).click();
      await showsWhole(page, OLD, range(11, 20));
      await expect(page.getByText(NEWER_NOTICE, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Select Skater 12", exact: true }).click();
      await expect(parts(page).comparison.getByRole("heading", { level: 3 }).first()).toHaveText("Skater 12");
      await showsWhole(page, OLD, range(11, 20));
      await expect(page.getByRole("button", { name: "Show new rankings" })).toBeVisible();
      await picture(page, "2-notice-still-first-edition");
      const later = (await Promise.all(answers)).filter((answer) => answer.asked);
      expect(later.map((answer) => answer.part)).toEqual(expect.arrayContaining(["matrix", "comparison", "snapshot"]));
      expect(later.every((answer) => answer.asked === OLD && answer.dates[0] === OLD)).toBe(true);

      await page.getByRole("button", { name: "Show new rankings" }).click();
      await showsWhole(page, NEW, range(14, 5));
      await expect(page.getByText(/New rankings are available/)).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Skater Rankings", exact: true })).toBeFocused();
      await picture(page, "3-new-edition");
      await page.getByRole("button", { name: "Prev" }).click();
      await showsWhole(page, NEW, range(24, 15));
    });

    test("a withdrawn edition reloads the whole page and says so", async ({ page, request }) => {
      await fixture(request, "reset", OLD, NEW);
      await open(page);
      await showsWhole(page, NEW, range(24, 15));

      await fixture(request, "withdraw", NEW);
      await page.getByRole("button", { name: "Next" }).click();
      await showsWhole(page, OLD, range(11, 20));
      await expect(page.getByText(withdrawnNotice(NEW), { exact: true })).toBeVisible();
      await picture(page, "withdrawn-notice");
    });

    test("an edition that changes twice shows an error and no rankings, then Retry works", async ({ page, request }) => {
      await fixture(request, "reset", OLDEST, OLD, NEW);
      await open(page);
      await showsWhole(page, NEW, range(24, 15));

      await fixture(request, "change-during-builds", OLD, NEW);
      await page.getByRole("button", { name: "Next" }).click();
      const retry = page.getByRole("button", { name: "Retry Rankings" });
      await expect(retry).toBeEnabled();
      await expect(page.locator("#rankings-request-error")).toHaveText("Failed to build player rankings matrix.");
      await expect(rows(page)).toHaveCount(0);
      for (const date of [OLDEST, OLD]) await expect(page.locator("#root")).not.toContainText(new RegExp(`${date}|${SHOWN[date as keyof typeof SHOWN]}`));
      await picture(page, "error-no-rankings");

      await fixture(request, "change-during-builds");
      await fixture(request, "withdraw", OLD, NEW);
      await retry.click();
      await showsWhole(page, OLDEST, range(1, 24).sort((a, b) => ((b * 7) % 25) - ((a * 7) % 25)).slice(10, 20));
      await expect(page.locator("#rankings-request-error")).toHaveCount(0);
      await expect(page.getByText(withdrawnNotice(NEW), { exact: true })).toBeVisible();
      await picture(page, "after-retry");
    });

    test("last-5 composites from another date stay blank", async ({ page, request }) => {
      await fixture(request, "reset", OLD);
      await open(page);
      await showsWhole(page, OLD, range(1, 10)); // the season view does show composites

      const matrix = page.waitForResponse((response) => /\/matrix\?.*window=last5/.test(response.url()));
      await open(page, "&window=last5&sort_metric=points_per_60");
      const body = await (await matrix).json();
      expect(body.meta.editionDate).toBe(OLD);
      expect(body.rows.map((row: { composite: unknown }) => row.composite)).toEqual(Array(10).fill(null));
      await expect.poll(() => order(page)).toEqual(range(1, 10));
      const { header, comparison, snapshot } = parts(page);
      await expect(header).toContainText(SHOWN[OLD]);
      await expect(comparison).toContainText(OLD);
      await expect(snapshot.getByRole("article")).toHaveCount(4);
      await expect(snapshot.locator("strong")).toHaveText(Array(4).fill("Source pending"));
      await expect(page.locator("#root")).not.toContainText(/43\.2|2026-12-10|Dec 10, 2026/);
      await snapshot.scrollIntoViewIfNeeded(); // it sits below the fold of the side panel
      await picture(page, "last-5-no-composites");
    });
  });
}
