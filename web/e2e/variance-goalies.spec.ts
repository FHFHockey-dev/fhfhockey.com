import { expect, test, type Page } from "@playwright/test";

// Made-up data only: every outside request is refused, and the page's own reads are answered here.
const GOALIES = Array.from({ length: 64 }, (_, i) => ({
  playerId: 8470001 + i,
  goalieFullName: i === 0 ? "Maximilian Featherstonehaugh-Vandenberg" : `Fixture Goalie ${i + 1}`,
  teamAbbrev: ["BOS", "NYR", "COL", "UTA"][i % 4],
}));
const line = (i: number, games: number) => {
  const shots = 28 * games + (i % 9);
  const goals = 2 * games + (i % 3);
  return {
    ...GOALIES[i], gamesPlayed: games, gamesStarted: games, wins: i % 2 ? games : 0, losses: i % 2 ? 0 : games, otLosses: 0,
    saves: shots - goals, shotsAgainst: shots, goalsAgainst: goals, shutouts: i % 7 === 0 ? 1 : 0, timeOnIce: 3600 * games,
    savePct: (shots - goals) / shots, goalsAgainstAverage: goals / games, goals: 0, assists: 0,
  };
};

async function openPage(page: Page) {
  const origin = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/rest/v1/goalie_stats_unified")) {
      const fields = (url.searchParams.get("select") ?? "").split(",");
      const rows = GOALIES.map((goalie, i) => ({
        ...Object.fromEntries(fields.map((field) => [field, 1 + (i % 5)])),
        player_id: goalie.playerId, player_name: goalie.goalieFullName, date: "2026-10-06", games_played: 1, games_started: 1, quality_start: i % 2,
      }));
      return route.fulfill({ json: rows, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
    }
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const nhl = decodeURIComponent(url.searchParams.get("url") ?? "");
    if (nhl.includes("/season?")) return route.fulfill({ json: { data: [{ id: 20262027, startDate: "2026-09-29T17:00:00", regularSeasonEndDate: "2027-04-10T00:00:00" }] } });
    if (!nhl.includes("/goalie/summary")) return route.fulfill({ json: {} });
    if (nhl.includes("isAggregate=true")) return route.fulfill({ json: { data: GOALIES.map((_, i) => line(i, 1 + (i % 3))) } });
    const start = Number(/start=(\d+)/.exec(nhl)?.[1] ?? 0);
    const games = GOALIES.flatMap((_, i) => Array.from({ length: 6 }, (__, g) => ({ ...line(i, 1), gameDate: `2026-10-${String(2 + g * 3).padStart(2, "0")}` })));
    return route.fulfill({ json: { data: games.slice(start, start + 100) } });
  });
  await page.goto("/variance/goalies");
  await expect(page.getByLabel("End", { exact: true }).locator("option", { hasText: "Week 28 (partial)" })).toHaveCount(1);
  await expect(page.locator("tbody tr").first()).toBeVisible();
}

/** Page scroll, controls outside their panel, and (on phones, where they stack) filter rows much taller than their control. */
const problems = (page: Page) => page.evaluate(() => {
  const found: string[] = [];
  const width = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > width) found.push(`page scrolls sideways by ${document.documentElement.scrollWidth - width}px`);
  for (const section of document.querySelectorAll<HTMLElement>('[class*="controlsSection"]')) {
    const panel = section.getBoundingClientRect();
    for (const control of section.querySelectorAll<HTMLElement>("select, input, button, label")) {
      const box = control.getBoundingClientRect();
      if (box.width && (box.right > panel.right + 1 || box.left < panel.left - 1)) found.push(`${control.tagName} ${control.id || control.textContent} leaves its panel`);
    }
  }
  if (width <= 700) for (const select of document.querySelectorAll<HTMLElement>('[class*="controlsSection"] select')) {
    const row = select.parentElement!.getBoundingClientRect().height;
    if (row > select.getBoundingClientRect().height * 2) found.push(`${select.id} sits in a ${Math.round(row)}px row`);
  }
  return found;
});

for (const width of [320, 360, 390, 768]) {
  test(`goalie variance filters and full tables fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openPage(page);
    await expect(page.locator("tbody tr")).not.toHaveCount(0);
    expect(await problems(page)).toEqual([]);
    const reachesLastColumn = async () => {
      const table = page.locator("table").first();
      await expect(table.locator("tbody tr").nth(20)).toBeAttached();
      await table.evaluate((element) => { let box = element.parentElement; while (box && box.scrollWidth <= box.clientWidth) box = box.parentElement; if (box) box.scrollLeft = box.scrollWidth; });
      const last = await table.locator("thead tr").last().locator("th").last().boundingBox();
      expect(last!.x + last!.width).toBeLessThanOrEqual(width + 1);
      expect(await problems(page)).toEqual([]);
    };
    await reachesLastColumn();
    await page.getByRole("tab", { name: "Metrics" }).click();
    await reachesLastColumn();
    await page.getByRole("button", { name: "Advanced Analytics" }).click();
    await reachesLastColumn();
    await page.getByRole("button", { name: "Single Week" }).click();
    await expect(page.getByLabel("Week", { exact: true })).toBeVisible();
    expect(await problems(page)).toEqual([]);
  });
}

/** What a reader cannot read: text cut off or shortened ("10…") by its cell, words broken across lines, or names squeezed into a tall stack. */
const unreadable = (page: Page) => page.evaluate(() => {
  const found: string[] = [];
  for (const cell of document.querySelectorAll<HTMLElement>("table th, table td")) {
    // The browser shortens text at the cell's inner edge, inside its padding.
    const outer = cell.getBoundingClientRect(), style = getComputedStyle(cell);
    const box = { left: outer.left + parseFloat(style.paddingLeft), right: outer.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth) };
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    const lines = new Set<number>();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) for (const word of node.textContent!.matchAll(/[^\s-]+-?/g)) {
      const range = document.createRange();
      range.setStart(node, word.index!);
      range.setEnd(node, word.index! + word[0].length);
      const rects = [...range.getClientRects()];
      rects.forEach((rect) => lines.add(Math.round(rect.top)));
      if (new Set(rects.map((rect) => Math.round(rect.top))).size > 1) found.push(`"${word[0]}" is broken across lines`);
      // The one exception: this made-up 17-letter name is longer than the name column allows, on phones too.
      if (word[0] === "Featherstonehaugh-") continue;
      if (rects.some((rect) => rect.left < box.left - 1 || rect.right > box.right + 1)) found.push(`"${word[0]}" is cut off`);
    }
    if (/Goalie \d|Maximilian/.test(cell.textContent!) && lines.size > 3) found.push(`"${cell.textContent}" takes ${lines.size} lines`);
  }
  return found.slice(0, 10);
});

/** Scrolls the table to its last column: only the table moves, and the goalie names stay in view. */
async function expectReadableTable(page: Page) {
  const table = page.locator("table").first();
  await expect(table.locator("tbody tr").nth(20)).toBeAttached();
  expect(await unreadable(page)).toEqual([]);
  const view = await table.evaluate((element) => {
    let box = element.parentElement!;
    while (box.scrollWidth <= box.clientWidth && box.parentElement) box = box.parentElement;
    const heading = document.querySelector('[role="tabpanel"] h2')!;
    const before = heading.getBoundingClientRect().left;
    box.scrollLeft = box.scrollWidth;
    const frame = box.getBoundingClientRect();
    const name = [...element.querySelectorAll("tbody td")].find((cell) => cell.textContent!.includes("Maximilian"))!.getBoundingClientRect();
    const last = element.querySelector("tbody tr")!.lastElementChild!.getBoundingClientRect();
    return {
      headingMoved: heading.getBoundingClientRect().left - before,
      nameInView: name.left >= frame.left - 1 && name.right <= frame.right,
      lastColumnClear: last.right <= frame.right + 1 && last.left >= name.right - 1,
      pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  expect(view).toEqual({ headingMoved: 0, nameInView: true, lastColumnClear: true, pageScroll: 0 });
}

for (const width of [320, 390, 768, 834, 1024, 1180, 1280, 1366, 1440, 1600, 1920, 2560]) {
  test(`goalie variance tables are readable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openPage(page);
    await expectReadableTable(page);
    await page.getByRole("tab", { name: "Metrics" }).click();
    await expectReadableTable(page);
    await page.getByRole("button", { name: "Advanced Analytics" }).click();
    await expect(page.getByRole("heading", { name: "Advanced Goalie Metrics" })).toBeVisible();
    await expectReadableTable(page);
    await page.getByRole("button", { name: "Standard", exact: true }).click();
    await page.getByRole("button", { name: "Single Week" }).click();
    await page.getByRole("tab", { name: "Metrics" }).click();
    await expect(page.getByRole("heading", { name: /Weekly Goalie Metrics/ })).toBeVisible();
    await expectReadableTable(page);
  });
}

/** Walks every sort button to the last column and back by keyboard. Returns the headings partly covered by the names or the edge. */
async function coveredHeadings(page: Page) {
  const buttons = page.locator("table").first().locator("thead button");
  const count = await buttons.count();
  expect(count).toBeGreaterThan(8);
  await buttons.first().focus();
  const covered: string[] = [];
  for (const key of ["Tab", "Shift+Tab"]) for (let step = 1; step < count; step++) {
    await page.keyboard.press(key);
    await expect(buttons.nth(key === "Tab" ? step : count - 1 - step)).toBeFocused();
    const problem = await page.evaluate(() => {
      const button = document.activeElement as HTMLElement;
      const table = button.closest("table")!;
      const names = table.querySelector<HTMLElement>("thead tr:last-child th:is([class*='nameColumn'])")!;
      if (names.contains(button)) return null;
      let box = table.parentElement!;
      while (box.scrollWidth <= box.clientWidth && box.parentElement) box = box.parentElement;
      const [heading, edge, frame] = [button, names, box].map((element) => element.getBoundingClientRect());
      if (heading.left >= frame.left - 1 && heading.right <= edge.left + 1) return null; // Rank, before the names
      // A heading wider than the room beside the names must fill that room.
      const room = frame.right - edge.right;
      const shown = Math.min(heading.right, frame.right) - Math.max(heading.left, edge.right);
      return shown >= Math.min(heading.width, room) - 1 ? null : `${button.textContent} shows ${Math.round(shown)} of ${Math.round(heading.width)}px`;
    });
    if (problem) covered.push(`${key}: ${problem}`);
  }
  return covered;
}

for (const width of [320, 390, 768, 1024, 1280, 1440, 1920]) {
  test(`goalie variance headings stay in view by keyboard at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openPage(page);
    await expect(page.locator("tbody tr").nth(20)).toBeAttached();
    expect.soft(await coveredHeadings(page)).toEqual([]);
    await page.getByRole("tab", { name: "Metrics" }).click();
    expect.soft(await coveredHeadings(page)).toEqual([]);
    await page.getByRole("button", { name: "Advanced Analytics" }).click();
    await expect(page.getByRole("heading", { name: "Advanced Goalie Metrics" })).toBeVisible();
    expect.soft(await coveredHeadings(page)).toEqual([]);
  });
}

for (const width of [1280, 1440]) {
  test(`goalie variance headings stay put in their cells by keyboard at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openPage(page);
    const expectNothingShifted = async () => {
      const table = page.locator("table").first();
      await expect(table.locator("tbody tr").nth(20)).toBeAttached();
      const buttons = table.locator("thead button");
      const count = await buttons.count();
      expect(count).toBeGreaterThan(8);
      await buttons.first().focus();
      for (const key of ["Tab", "Shift+Tab"]) for (let step = 1; step < count; step++) {
        await page.keyboard.press(key);
        await expect(buttons.nth(key === "Tab" ? step : count - 1 - step)).toBeFocused();
      }
      expect.soft(await table.locator("thead th").evaluateAll((cells) => cells.filter((cell) => cell.scrollLeft !== 0).map((cell) => `${cell.textContent} moved ${cell.scrollLeft}px`))).toEqual([]);
    };
    await expectNothingShifted();
    await page.getByRole("tab", { name: "Metrics" }).click();
    await expectNothingShifted();
    await page.getByRole("button", { name: "Advanced Analytics" }).click();
    await expect(page.getByRole("heading", { name: "Advanced Goalie Metrics" })).toBeVisible();
    await expectNothingShifted();
  });
}

test("a half-covered heading sorts with the mouse and the table stays put", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page);
  const heading = page.getByRole("columnheader", { name: /^Percentile Rank/ });
  await expect(heading).not.toHaveAttribute("aria-sort");
  const at = await heading.getByRole("button").evaluate((button) => {
    let box = button.closest("table")!.parentElement!;
    while (box.scrollWidth <= box.clientWidth && box.parentElement) box = box.parentElement;
    const edge = button.closest("tr")!.querySelector("[class*='nameColumn']")!;
    button.scrollIntoView({ block: "center", inline: "end" });
    box.scrollLeft += button.getBoundingClientRect().left + button.getBoundingClientRect().width / 2 - edge.getBoundingClientRect().right;
    box.setAttribute("data-scroll-box", "");
    const [seen, names] = [button.getBoundingClientRect(), edge.getBoundingClientRect()];
    return { x: (names.right + seen.right) / 2, y: seen.top + seen.height / 2, half: seen.left < names.right - 5, scrolled: box.scrollLeft };
  });
  expect(at.half).toBe(true);
  await page.mouse.click(at.x, at.y);
  await expect(heading).toHaveAttribute("aria-sort");
  expect(await page.locator("[data-scroll-box]").evaluate((box) => box.scrollLeft)).toBe(at.scrolled);
});

for (const width of [1280, 1366, 1440, 1600, 1920, 2560]) {
  test(`goalie variance tables that fit do not scroll at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openPage(page);
    const sidewaysRoom = async () => {
      const table = page.locator("table").first();
      await expect(table.locator("tbody tr").nth(20)).toBeAttached();
      return table.evaluate((element) => element.parentElement!.scrollWidth - element.parentElement!.clientWidth);
    };
    // Overview is about 2,000px wide: it scrolls until the screen has room for it.
    const overview = await sidewaysRoom();
    if (width < 2560) expect(overview).toBeGreaterThan(0);
    else expect(overview).toBe(0);
    await page.getByRole("tab", { name: "Metrics" }).click();
    expect(await sidewaysRoom()).toBe(0);
    await page.getByRole("button", { name: "Advanced Analytics" }).click();
    await expect(page.getByRole("heading", { name: "Advanced Goalie Metrics" })).toBeVisible();
    expect(await sidewaysRoom()).toBe(0);
    await page.getByRole("button", { name: "Standard", exact: true }).click();
    await page.getByRole("button", { name: "Single Week" }).click();
    await page.getByRole("tab", { name: "Metrics" }).click();
    await expect(page.getByRole("heading", { name: /Weekly Goalie Metrics/ })).toBeVisible();
    expect(await sidewaysRoom()).toBe(0);
  });
}

test("the Single Week row is as tall as its control on desktop", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openPage(page);
  await page.getByRole("button", { name: "Single Week" }).click();
  const week = page.getByLabel("Week", { exact: true });
  const [row, control] = [await week.locator("..").boundingBox(), await week.boundingBox()];
  expect(row!.height).toBeLessThanOrEqual(control!.height * 1.5);
});
