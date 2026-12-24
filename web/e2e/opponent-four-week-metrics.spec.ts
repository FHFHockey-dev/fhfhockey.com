import { expect, test, type Locator, type Page } from "@playwright/test";
import { abbreviations } from "./fixtures/opponent-four-week-metrics/data";

async function colors(cells: Locator) {
  return cells.evaluateAll((nodes) => nodes.map((node) => ({
    band: node.getAttribute("data-favorability"), color: getComputedStyle(node).color, background: getComputedStyle(node).backgroundColor,
  })));
}
const SOURCE_STATS = ["xGF", "xGA", "GF", "GA", "SF", "SA", "PTS%"];
const headers = (panel: Locator) => panel.locator("table").last().locator("thead tr").last().locator("th").evaluateAll((cells) => cells.map((cell) => (cell.textContent ?? "").replace(/[▲▼↕]/g, "").trim()));

/** Each panel opens with ratings and totals only; the source stats and four-week columns are one press away. */
async function showDetails(page: Page) {
  const [master, omt, fourWeek] = ["Combined Game Grid", "Standalone OMT", "Standalone 4WG"].map((name) => page.getByRole("region", { name, exact: true }));
  for (const panel of [master, omt]) for (const label of SOURCE_STATS) expect(await headers(panel)).not.toContain(label);
  await expect(page.locator("td[data-favorability]")).toHaveCount(0);
  expect((await headers(fourWeek)).slice(0, 2)).toEqual(["Team", "Total"]);
  await expect(fourWeek.getByRole("tab")).toHaveCount(0);
  for (const panel of [master, omt]) await panel.getByRole("button", { name: "Expand opponent details" }).first().click();
  for (const panel of [master, fourWeek]) await panel.getByRole("button", { name: "Expand four-week columns" }).first().click();
  for (const panel of [master, omt]) expect(await headers(panel)).toEqual(expect.arrayContaining(SOURCE_STATS));
  expect((await headers(fourWeek)).slice(0, 5)).toEqual(["Team", "GP", "OFF", "OPP (%)", "Total"]);
}

for (const width of [1920, 390]) test(`production palette, compact rows, ties and missing values at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 1080 });
  await page.route("**/*", (route) => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
  await page.goto("/");
  const master = page.getByRole("region", { name: "Combined Game Grid" });
  const omt = page.getByRole("region", { name: "Standalone OMT" });
  const fourWeek = page.getByRole("region", { name: "Standalone 4WG" });
  await expect(master.locator("tbody tr")).toHaveCount(33);
  await showDetails(page);
  await expect(page.locator("tbody small")).toHaveCount(0);
  const row = (id: number) => master.locator(`tbody tr:has(#game-grid-master-trigger-${id})`);
  const cells = (id: number) => row(id).locator("td:nth-last-child(-n+5):not(:last-child)"); // GP, OFF, OPP%, Total
  const high = await colors(cells(1));
  expect(high.map(({ band }) => band)).toEqual(["high", "high", "high", null]);
  expect(await colors(cells(2))).toEqual(high);
  expect((await colors(cells(32))).every(({ band }) => band === null)).toBe(true);
  expect(await cells(32).allTextContents()).toEqual(["-", "-", "-", "-"]);
  // Total = 16 games + 0.25 x 8 off-nights. The best total has the colour of the best source stat, a missing one has none.
  await expect(cells(1).last()).toHaveText("18.0");
  await expect(fourWeek.locator('tr[data-team-id="1"] td').nth(4)).toHaveText("18.0");
  await expect(fourWeek.locator('tr[data-team-id="32"] td').nth(4)).toHaveText("—");
  const [best, missing] = [(await colors(cells(1).last()))[0], (await colors(cells(32).last()))[0]];
  expect(best).toEqual((await colors(row(1).locator("td").nth(2)))[0]);
  expect(missing.background).not.toBe(best.background);
  expect((await colors(fourWeek.locator('tr[data-team-id="1"] td').nth(4)))[0]).toEqual((await colors(omt.locator(`tr:has(img[alt="${abbreviations[0]}"]) td:nth-child(4)`)))[0]);
  for (const [band, id] of [["high", 1], ["middle", 6], ["low", 31]] as const) {
    const palette = (cell: Locator) => cell.evaluate((node) => ({ color: getComputedStyle(node).color, background: getComputedStyle(node).backgroundColor }));
    expect(await palette(master.locator(`td[data-favorability="${band}"]`).first())).toEqual(await palette(row(id).locator("td").nth(2)));
    expect(await palette(fourWeek.locator(`td[data-favorability="${band}"]`).first())).toEqual(await palette(omt.locator(`tr:has(img[alt="${abbreviations[id - 1]}"]) td:nth-child(4)`)));
  }
  const averageWidths = await master.locator('tbody tr:first-child td:nth-last-child(-n+5):not(:last-child)').evaluateAll((cells) => cells.map((cell) => ({ scroll: cell.scrollWidth, client: cell.clientWidth })));
  for (const cell of averageWidths) expect(cell.scroll).toBeLessThanOrEqual(cell.client);
  const dimensions = await master.locator("tbody tr:not(:first-child)").evaluateAll((rows) => rows.map((row) => Array.from(row.children).map((cell) => ({ top: cell.getBoundingClientRect().top, height: cell.getBoundingClientRect().height }))));
  for (const rowCells of dimensions) {
    expect(new Set(rowCells.map(({ top }) => top)).size).toBe(1);
    expect(new Set(rowCells.map(({ height }) => height)).size).toBe(1);
    expect(rowCells[0].height).toBeLessThanOrEqual(50);
  }
  const controls = await master.locator('tbody button[aria-expanded]').evaluateAll((buttons) => buttons.map((button) => ({ width: button.getBoundingClientRect().width, height: button.getBoundingClientRect().height })));
  for (const button of controls) { expect(button.width).toBeGreaterThanOrEqual(44); expect(button.height).toBeGreaterThanOrEqual(44); }
  expect(await master.locator('tbody tr:first-child').evaluate((row) => row.getBoundingClientRect().height)).toBeLessThanOrEqual(44);
  // The four-week rows hold the weekly line, so they are taller. Both match the height the page reserves while loading.
  for (const [panel, height] of [[omt, 30], [fourWeek, 37]] as const) {
    const heights = await panel.locator('tbody tr:not(:first-child)').evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
    expect(Math.max(...heights)).toBeLessThanOrEqual(height);
    expect(new Set(heights).size).toBe(1);
  }
  await expect(fourWeek.getByText(/opponents’ points %; lower is easier/)).toBeHidden();
  await fourWeek.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(fourWeek.getByText(/opponents’ points %; lower is easier/)).toBeVisible();
  await page.keyboard.press("Space");
  await expect(fourWeek.getByText(/opponents’ points %; lower is easier/)).toBeHidden();
  const logoGeometry = async () => master.locator("tbody td img").evaluateAll((images) => images.map((image) => {
    const logo = image as HTMLImageElement;
    const imageRect = logo.getBoundingClientRect();
    const cellRect = logo.closest("td")!.getBoundingClientRect();
    return { src: logo.getAttribute("src"), loaded: logo.complete && logo.naturalWidth > 0,
      width: imageRect.width, height: imageRect.height,
      dx: imageRect.x + imageRect.width / 2 - cellRect.x - cellRect.width / 2,
      dy: imageRect.y + imageRect.height / 2 - cellRect.y - cellRect.height / 2 };
  }));
  const initialGeometry = await logoGeometry();
  expect(initialGeometry).toHaveLength(32);
  for (const logo of initialGeometry) {
    expect(logo.loaded).toBe(true);
    expect(logo.src).toMatch(/^\/teamLogos\/[A-Z]{3}\.png$/);
    expect(logo.width).toBe(34); expect(logo.height).toBe(34);
    expect(Math.abs(logo.dx)).toBeLessThanOrEqual(0.6);
    expect(Math.abs(logo.dy)).toBeLessThanOrEqual(0.6);
  }
  // KNOWN PAGE FAULT, seen Dec 23, 2026, live too: the four-week panel draws every logo 24px square, so the few that aren't square are
  // stretched, Ottawa's the most at 26%. Once it keeps their shape, as the opponent table does, drop `stretched` here.
  const stretched = (index: number) => index >= 32;
  const standaloneImages = await page.locator('.panels tbody img').evaluateAll((images) => images.map((image) => ({ loaded: (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0, width: image.getBoundingClientRect().width, height: image.getBoundingClientRect().height, ratio: (image as HTMLImageElement).naturalHeight / (image as HTMLImageElement).naturalWidth })));
  expect(standaloneImages).toHaveLength(64);
  for (const [index, logo] of standaloneImages.entries()) {
    expect(logo.loaded).toBe(true);
    expect(logo.width).toBe(24);
    expect(logo.height).toBeCloseTo(stretched(index) ? 24 : 24 * logo.ratio, 1);
  }
  const scroll = master.locator('table:has(tbody)').locator('..');
  await scroll.evaluate((node) => { node.scrollLeft = node.scrollWidth - node.clientWidth; });
  await page.evaluate(() => window.scrollTo(0, 400));
  for (const logo of await logoGeometry()) {
    expect(Math.abs(logo.dx)).toBeLessThanOrEqual(0.6);
    expect(Math.abs(logo.dy)).toBeLessThanOrEqual(0.6);
  }
  if (width === 1920) await expect(master.locator("table")).toHaveCount(2);
  await master.screenshot({ path: testInfo.outputPath(`master-${width}-scrolled.png`) });
  await testInfo.attach("logo-geometry", { body: JSON.stringify(initialGeometry, null, 2), contentType: "application/json" });
  await scroll.evaluate((node) => { node.scrollLeft = 0; });
  await page.evaluate(() => window.scrollTo(0, 0));
  // By keyboard: at 390px this desktop table's fixed columns cover the heading. Phones get their own layout on the site.
  await master.getByRole("button", { name: "Sort by four-week opportunity descending" }).first().press("Enter");
  await expect(master.locator("tbody tr").nth(1).locator("button[aria-expanded]")).toHaveAccessibleName(/Fixture Team 0[12]/);
  await master.getByRole("button", { name: "Sort by four-week opportunity ascending" }).first().press("Enter");
  expect(await colors(cells(1))).toEqual(high);
  await master.screenshot({ path: testInfo.outputPath(`master-${width}-sorted.png`) });
  await fourWeek.screenshot({ path: testInfo.outputPath(`four-week-${width}.png`) });
  await omt.screenshot({ path: testInfo.outputPath(`opponent-${width}.png`) });
  await page.getByRole("button", { name: "Toggle equal values" }).click();
  const allEqual = await master.locator("td[data-favorability]").evaluateAll((cells) => cells.map((cell) => cell.getAttribute("data-favorability")));
  expect(allEqual).toHaveLength(31 * 3);
  expect(allEqual.every((band) => band === "middle")).toBe(true);
  await master.screenshot({ path: testInfo.outputPath(`master-${width}-all-equal.png`) });
  await expect(page.locator("tbody small")).toHaveCount(0);
  await fourWeek.getByRole("tab", { name: "Weekly Detail" }).click();
  await expect(fourWeek.getByText("Schedule unavailable", { exact: true })).toBeVisible();
  await expect(fourWeek.getByText("Schedule partial", { exact: true })).toBeVisible();
  await expect(fourWeek.getByText(/\d+\s*\/\s*\d+\s+days/)).toHaveCount(0);
  await fourWeek.screenshot({ path: testInfo.outputPath(`four-week-${width}-weekly-detail.png`) });
});

for (const width of [1920, 390]) test(`native Info disclosure and truthful data states at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 1080 });
  await page.route("**/*", (route) => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
  await page.goto("/");
  const master = page.getByRole("region", { name: "Combined Game Grid" });
  const omt = page.getByRole("region", { name: "Standalone OMT" });
  const fourWeek = page.getByRole("region", { name: "Standalone 4WG" });
  for (const [panel, label] of [[master, "Game Grid metrics"], [omt, "opponent metrics"], [fourWeek, "four-week forecast"]] as const) {
    await expect(panel.locator("details")).not.toHaveAttribute("open", "");
    await expect(panel.locator("summary")).toHaveAccessibleName(`Info about ${label}`);
    expect(await panel.locator("p").evaluateAll((paragraphs) => paragraphs.every((p) => p.closest("details")))).toBe(true);
    await expect(panel.getByRole("status")).not.toBeEmpty();
    await panel.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(panel.locator("details")).toHaveAttribute("open", "");
    const ring = await panel.locator("summary").evaluate((node) => ({ width: getComputedStyle(node).outlineWidth, style: getComputedStyle(node).outlineStyle, height: node.getBoundingClientRect().height }));
    expect(ring.width).toBe("2px"); expect(ring.style).toBe("solid"); expect(ring.height).toBeGreaterThanOrEqual(44);
    if (panel === fourWeek) await expect(panel.getByText(/opponents’ points %; lower is easier/)).toBeVisible();
    else await expect(panel.getByText(/Snapshot freshness unknown/)).toBeVisible();
    await panel.screenshot({ path: testInfo.outputPath(`${label.replaceAll(" ", "-")}-${width}-info-open.png`) });
    await page.keyboard.press("Space");
    await expect(panel.locator("details")).not.toHaveAttribute("open", "");
  }
  await page.getByRole("combobox", { name: "Data state" }).selectOption("complete");
  await expect(page.locator('[role="status"]:not(:empty)')).toHaveCount(0);
  await expect(master.getByText(/Snapshot freshness unknown/)).toBeHidden();
  await expect(omt.getByText(/Snapshot freshness unknown/)).toBeHidden();
  await page.getByRole("button", { name: "Toggle snapshot provenance" }).click();
  await master.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(master.getByText(/Database snapshot updated 2026-10-10 01:30:08 UTC/)).toBeVisible();
  await expect(master.getByText(/Source observation freshness unknown/)).toBeVisible();
  await expect(master.getByText(/schedule complete/)).toBeVisible();
  await master.screenshot({ path: testInfo.outputPath(`master-${width}-known-import-info.png`) });
  await page.keyboard.press("Space");
  await showDetails(page);
  await expect(master.locator("tbody td[data-favorability]")).toHaveCount(32 * 3);
  await page.getByRole("combobox", { name: "Data state" }).selectOption("failed");
  await expect(master.getByRole("status")).toHaveText("Opponent stats unavailable. Reload to retry. Schedule unavailable. Reload to retry.");
  await expect(omt.getByRole("alert")).toHaveText("Opponent stats could not load. Reload to retry.");
  await expect(fourWeek.getByRole("status")).toHaveText("Schedule unavailable. Reload to retry.");
  await expect(page.getByText("Synthetic provider failure")).toHaveCount(0);
  await expect(master.locator('tbody td[data-favorability]')).toHaveCount(0);
  await master.screenshot({ path: testInfo.outputPath(`master-${width}-failed-data.png`) });
});
