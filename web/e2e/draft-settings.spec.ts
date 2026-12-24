import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { installDraftProFreeFixtures } from "./draft-pro-fixtures";

const settings = (page: Page) =>
  page.getByRole("dialog", { name: "Draft Settings", exact: true });
const session = (page: Page) =>
  page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("draft.snapshot.v2") || "{}"),
  );
const done = (page: Page) =>
  settings(page).getByRole("button", { name: "Done", exact: false }).click();
async function fitsViewport(page: Page) {
  expect(
    await page.evaluate(() => ({
      vertical: document.documentElement.scrollHeight <= innerHeight,
      horizontal: document.documentElement.scrollWidth <= innerWidth,
    })),
  ).toEqual({ vertical: true, horizontal: true });
}
async function fitsSettingsPanel(page: Page, domain: string) {
  const panel = page.locator(`#draft-domain-${domain}`);
  const controls = panel.locator("button:visible, input:visible, select:visible, textarea:visible, [role='button']:visible");
  expect(await controls.count()).toBeGreaterThan(0);
  // The current shell deliberately scrolls long domains. Each control must fit
  // within the panel horizontally, and the last control must be reachable.
  expect(await controls.evaluateAll((elements, panelId) => {
    const bounds = document.getElementById(panelId)!.getBoundingClientRect();
    return elements.every((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
    });
  }, `draft-domain-${domain}`)).toBe(true);
  await controls.last().scrollIntoViewIfNeeded();
  expect(await controls.last().evaluate((control) => {
    const rect = control.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight;
  })).toBe(true);
}

const workflowPlayers = [
  { player_id: 1001, Player_Name: "Fixture Center", Position: "C" },
  { player_id: 1002, Player_Name: "Fixture Wing", Position: "LW" },
  { player_id: 1003, Player_Name: "Fixture Defense", Position: "D" },
  ...["One", "Two", "Three", "Four"].map((name, index) => ({
    player_id: 2101 + index, Player_Name: `Fixture Goalie ${name}`, Position: "G",
  })),
].map((player) => ({
  ...player,
  Team_Abbreviation: "AAA",
  Games_Played: 82,
  Goals: 25,
  Assists: 40,
  Hits: 75,
  Wins_Goalie: player.Position === "G" ? 30 : 0,
  Saves_Goalie: player.Position === "G" ? 1400 : 0,
}));

const workflowCsv = {
  id: "custom_csv_browser_workflow",
  label: "Browser workflow fixture",
  playerType: "both",
  rows: workflowPlayers,
};

const workflowSourceControls = (builtInSources: string[]) => ({
  ...Object.fromEntries(builtInSources.map((id) => [id, { isSelected: false, weight: 0 }])),
  [workflowCsv.id]: { isSelected: true, weight: 1 },
});

async function activateDraftWorkflow(page: Page) {
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && !url.pathname.startsWith("/api/")) {
      return route.continue();
    }
    return route.abort();
  });
  await recoveryFixtures(page, { acceptDialogs: false });
  await page.route(/\/rest\/v1\/players(?:\?|$)/, (route) => route.fulfill({
    json: workflowPlayers.map((player) => ({
      id: player.player_id,
      fullName: player.Player_Name,
      position: player.Position,
      lastName: player.Player_Name.split(" ").at(-1),
    })),
  }));
  await page.goto("/draft-dashboard");
  await expect(settings(page)).toBeVisible();
  await recoveryImport(page, {
    v: 3,
    settings: {
      teamCount: 12,
      draftOrder: Array.from({ length: 12 }, (_, index) => `Team ${index + 1}`),
      draftOrderMode: "snake",
      rosterConfig: { C: 2, LW: 2, RW: 2, D: 4, G: 2, bench: 4, utility: 1 },
      scoringCategories: { GOALS: 3, ASSISTS: 2, HITS: 0.2 },
      leagueType: "points",
      isKeeper: false,
    },
    draftedPlayers: [],
    currentPick: 1,
    myTeamId: "Team 1",
    sourceControls: workflowSourceControls(["ag_skaters", "blake_ag_skaters", "nate_ag_skaters", "cullen_skaters", "dtz_skaters", "5v5_skaters"]),
    goalieSourceControls: workflowSourceControls(["cullen_goalies", "dtz_goalies", "5v5_goalies"]),
    goalieScoringCategories: { WINS_GOALIE: 4, SAVES_GOALIE: 0.2 },
    customCsvList: [workflowCsv],
    customSourceMetadata: [{ id: workflowCsv.id, label: workflowCsv.label }],
  });
  await expect.poll(async () => (await session(page)).sourceControls?.[workflowCsv.id]?.weight).toBe(1);
}

const settingsDomain = (page: Page, name: string) =>
  settings(page).getByRole("tab", { name: new RegExp(`^${name}(?: ⚠)?$`) }).click();

async function openDraftManagement(page: Page) {
  await recoveryOpen(page);
  await settingsDomain(page, "League & Draft");
  await settings(page).getByRole("button", { name: "Management", exact: true }).click();
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1728, height: 900 },
  { width: 1920, height: 1080 },
]) {
  test(`settings preserve the workspace at ${viewport.width} × ${viewport.height}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await activateDraftWorkflow(page);
    await expect(settings(page)).toBeVisible();
    await fitsViewport(page);
    await page.screenshot({ path: testInfo.outputPath("initial-settings.png") });
    await done(page);
    await expect(settings(page)).toBeHidden();
    await expect(
      page.locator("#mobile-draft-panel-players tbody tr").first(),
    ).toBeVisible({ timeout: 60_000 });
    await fitsViewport(page);
    const gridBefore = await page
      .locator("#mobile-draft-panel-players")
      .evaluate((el) => el.getBoundingClientRect().toJSON());
    await page.screenshot({ path: testInfo.outputPath("collapsed.png") });
    await recoveryOpen(page);
    await expect(settings(page)).toBeVisible();
    for (const domain of [
      "Roster",
      "Scoring",
      "Projections",
      "League & Draft",
    ]) {
      await settingsDomain(page, domain);
      await fitsViewport(page);
      if (domain !== "League & Draft")
        await fitsSettingsPanel(page, domain.toLowerCase());
    }
    await page.screenshot({ path: testInfo.outputPath("settings-reopened.png") });
    await done(page);
    for (const id of ["suggested", "players", "roster", "board"])
      await expect(page.locator(`#mobile-draft-panel-${id}`)).toBeVisible();
    expect(
      await page
        .locator("#mobile-draft-panel-players")
        .evaluate((el) => el.getBoundingClientRect().toJSON()),
    ).toEqual(gridBefore);
    expect(errors).toEqual([]);
  });
}

test("settings edits, validation, imports and reset preserve a live draft", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1728, height: 900 });
  await activateDraftWorkflow(page);
  await done(page);
  const players = page.locator("#mobile-draft-panel-players");
  await expect(players.locator("tbody tr").first()).toBeVisible({
    timeout: 60_000,
  });
  await page.getByLabel("Position filter").selectOption("G");
  for (let i = 0; i < 3; i++) {
    await players
      .getByRole("button", { name: "Draft", exact: true })
      .first()
      .click();
    await expect
      .poll(async () => (await session(page)).draftedPlayers?.length)
      .toBe(i + 1);
  }
  const before = await session(page);
  const rosterPoints = page
    .locator("#mobile-draft-panel-roster")
    .getByText("Projected Points", { exact: true })
    .locator("..")
    .locator("div")
    .nth(1);
  const pointsBefore = await rosterPoints.innerText();
  const row = players.locator('tr[data-player-id="2104"]');
  const selectedPlayerId = await row.getAttribute("data-player-id");
  await row.getByRole("checkbox").last().check();
  await row.getByRole("button", { name: /^Favorite / }).click();
  await row.getByRole("button", { name: /^Expand details/ }).click();
  const playerSortHeader = players.getByRole("columnheader", { name: "Player", exact: true });
  await playerSortHeader.getByRole("button", { name: "Player", exact: true }).click();
  const sortBefore = await playerSortHeader.getAttribute("aria-sort");
  expect(["ascending", "descending"]).toContain(sortBefore);
  await page.getByRole("textbox", { name: "Search players" }).fill("a");
  await page.getByLabel("Position filter").selectOption("G");
  await page.getByLabel("Available players per page").selectOption("15");
  await page.evaluate(() => {
    (window as any).settingsPreservationProbe = document.querySelector(
      '#mobile-draft-panel-players input[aria-label="Search players"]',
    );
  });
  const url = page.url();
  await recoveryOpen(page);
  await settings(page)
    .getByRole("tab", { name: "League & Draft", exact: true })
    .click();
  await page.getByLabel("Number of teams").fill("10");
  await expect(page.getByLabel("Number of teams")).toHaveValue("12");
  await expect(settings(page).getByRole("alert")).toContainText(
    "Team count is locked",
  );
  await settings(page).getByLabel("Dismiss settings message").click();
  await expect(
    page.getByRole("button", { name: "Standard", exact: true }),
  ).toBeDisabled();
  await settings(page)
    .getByRole("tab", { name: "Roster", exact: true })
    .click();
  await page.getByLabel("Increase bench spots").click();
  await settings(page)
    .getByRole("tab", { name: "Scoring", exact: true })
    .click();
  await page.getByLabel("GOALS skater weight", { exact: true }).fill("4");
  await page.getByLabel("WINS_GOALIE goalie weight", { exact: true }).fill("5");
  await done(page);
  await expect(
    page.getByRole("textbox", { name: "Search players", exact: true }),
  ).toHaveValue("a");
  await expect(page.getByLabel("Position filter")).toHaveValue("G");
  await expect(page.getByLabel("Available players per page")).toHaveValue("15");
  await expect(playerSortHeader).toHaveAttribute("aria-sort", sortBefore!);
  await expect(players.getByText("Compare (1)", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as any).settingsPreservationProbe ===
        document.querySelector(
          '#mobile-draft-panel-players input[aria-label="Search players"]',
        ),
    ),
  ).toBe(true);
  await expect(rosterPoints).not.toHaveText(pointsBefore);
  await page
    .getByRole("textbox", { name: "Search players", exact: true })
    .fill("");
  const selectedRow = players.locator(
    `tr[data-player-id="${selectedPlayerId}"]`,
  );
  await expect(selectedRow).toHaveAttribute("data-selected", "true");
  await expect(selectedRow).toHaveAttribute("data-expanded", "true");
  await expect(
    selectedRow.getByRole("button", { name: /^Unfavorite / }),
  ).toBeVisible();
  await page
    .getByRole("textbox", { name: "Search players", exact: true })
    .fill("a");
  expect(page.url()).toBe(url);
  expect((await session(page)).draftedPlayers).toEqual(before.draftedPlayers);
  expect((await session(page)).currentPick).toBe(before.currentPick);
  await recoveryOpen(page);
  await settingsDomain(page, "Scoring");
  await expect(
    page.getByLabel("GOALS skater weight", { exact: true }),
  ).toHaveValue("4");
  await settingsDomain(page, "Roster");
  await expect(page.getByTestId("roster-input-bench")).toHaveValue("5");
  await page.getByTestId("roster-input-bench").fill("0");
  await page.getByTestId("roster-input-G").fill("0");
  await expect(page.getByTestId("roster-input-G")).toHaveValue("2");
  await expect(settings(page).getByRole("alert")).toContainText(
    "drafted positions exceed",
  );
  await page.getByTestId("roster-input-bench").fill("5");
  await settingsDomain(page, "Scoring");
  await page.getByTitle("Manage / Add scoring stats").click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Remove HITS", exact: true }).click();
  expect(
    (await session(page)).draftSettings.scoringCategories.HITS,
  ).toBeUndefined();
  await settingsDomain(page, "Projections");
  await page.getByRole("button", { name: "Multipliers", exact: true }).click();
  await page.getByRole("button", { name: "Edit Weights", exact: true }).click();
  const skaterSources = page.getByRole("region", {
    name: "Skaters projection sources",
  });
  const sourceWeight = skaterSources.getByLabel(`${workflowCsv.label} numeric weight multiplier`);
  await sourceWeight.fill("0");
  await done(page);
  await expect(settings(page)).toHaveAttribute("data-open", "true");
  await expect(settings(page).getByRole("alert")).toContainText(
    "Skater projections need an enabled source",
  );
  await sourceWeight.fill("1");
  await done(page);
  expect((await session(page)).draftedPlayers).toEqual(before.draftedPlayers);
  await recoveryOpen(page);
  await settings(page)
    .getByRole("button", { name: "Import bookmark", exact: true })
    .click();
  await page
    .getByLabel("Import draft bookmark", { exact: true })
    .fill('{"v":3,"settings":{}}');
  await page
    .getByRole("button", { name: "Import Bookmark", exact: true })
    .click();
  await expect(settings(page).getByRole("alert").last()).toContainText(
    "Invalid bookmark settings",
  );
  expect((await session(page)).draftedPlayers).toEqual(before.draftedPlayers);
  await page
    .getByRole("button", { name: "Cancel Import", exact: true })
    .click();
  const downloadPromise = page.waitForEvent("download");
  await settings(page)
    .getByRole("button", { name: "Export bookmark", exact: true })
    .click();
  const download = await downloadPromise;
  expect(await download.failure()).toBeNull();
  const exportedBookmark = await readFile((await download.path())!, "utf8");
  expect(JSON.parse(exportedBookmark).draftedPlayers).toEqual(
    before.draftedPlayers,
  );
  await settings(page)
    .getByRole("button", { name: "Import bookmark", exact: true })
    .click();
  await page
    .getByLabel("Import draft bookmark", { exact: true })
    .fill(exportedBookmark);
  page.once("dialog", (dialog) => dialog.dismiss());
  await page
    .getByRole("button", { name: "Import Bookmark", exact: true })
    .click();
  await expect(
    page.getByLabel("Import draft bookmark", { exact: true }),
  ).toBeVisible();
  expect((await session(page)).draftedPlayers).toEqual(before.draftedPlayers);
  await page
    .getByRole("button", { name: "Cancel Import", exact: true })
    .click();
  await openDraftManagement(page);
  await page.getByTestId("reset-draft-btn").click();
  await page.getByRole("button", { name: "Cancel Reset", exact: true }).click();
  expect((await session(page)).draftedPlayers).toEqual(before.draftedPlayers);
  await page.getByTestId("reset-draft-btn").click();
  await page.getByTestId("reset-draft-btn").click();
  await expect
    .poll(async () => (await session(page)).draftedPlayers.length)
    .toBe(0);
  expect((await session(page)).currentPick).toBe(1);
  await settings(page)
    .getByRole("button", { name: "Import bookmark", exact: true })
    .click();
  await page
    .getByLabel("Import draft bookmark", { exact: true })
    .fill(exportedBookmark);
  await page
    .getByRole("button", { name: "Import Bookmark", exact: true })
    .click();
  await expect
    .poll(async () => (await session(page)).draftedPlayers)
    .toEqual(before.draftedPlayers);
  await done(page);
  await expect(
    page.getByRole("textbox", { name: "Search players", exact: true }),
  ).toHaveValue("a");
  expect(
    await page.evaluate(
      () =>
        (window as any).settingsPreservationProbe ===
        document.querySelector(
          '#mobile-draft-panel-players input[aria-label="Search players"]',
        ),
    ),
  ).toBe(true);
});

// Recovery cases use fictional projections and intercept every data request.
const recoveryDialog = (page: Page) => page.getByRole("dialog", { name: "Draft Settings", exact: true });
const recoverySnapshot = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("draft.snapshot.v2") || "{}"));
const recoveryCsv = { id: "custom_csv_fixture", label: "Recovery fixture", playerType: "skater", rows: [
  { player_id: 1001, Player_Name: "Fixture Center", Position: "C", Team_Abbreviation: "AAA", Goals: 30, Games_Played: 84 },
  { player_id: 1002, Player_Name: "Fixture Center Two", Position: "C", Team_Abbreviation: "CCC", Goals: 25, Games_Played: 84 },
] };
const recoveryBookmark = () => ({ v: 3, settings: { teamCount: 2, draftOrder: ["Team 1", "Team 2"], draftOrderMode: "custom", reversedRounds: [2], rosterConfig: { C: 1, LW: 0, RW: 0, D: 0, G: 1, bench: 2, utility: 0 }, scoringCategories: { GOALS: 3 }, leagueType: "points", isKeeper: false }, draftedPlayers: [] as Array<{ playerId: string; teamId: string; pickNumber: number; round: number; pickInRound: number }>, currentPick: 1, myTeamId: "Team 1", sourceControls: { dtz_skaters: { isSelected: true, weight: 0.3 }, custom_csv_fixture: { isSelected: true, weight: 0.7 } }, goalieSourceControls: { dtz_goalies: { isSelected: true, weight: 1 } }, goalieScoringCategories: { WINS_GOALIE: 4 }, customCsvList: [recoveryCsv] as typeof recoveryCsv[] | undefined, customSourceMetadata: [{ id: recoveryCsv.id, label: recoveryCsv.label }], keepers: [], pickTrades: [] as Array<{ round: number; pickInRound: number; currentTeamId: string }> });
async function recoveryFixtures(page: Page, { acceptDialogs = true } = {}) {
  await page.route("**/api/**", route => route.fulfill({ json: route.request().url().endsWith("/season") ? { seasonId: 20262027 } : [] }));
  await installDraftProFreeFixtures(page, { seedSnapshot: false, skaterCount: 5 });
  await page.route("**/api/v1/roster-schedule-optimizer/schedule**", route => route.fulfill({ json: { success: true, data: { gameKey: "477", startWeek: 1, endWeek: 27, games: [], version: "recovery-fixture", freshness: { latestFetchedAt: "2026-10-02T00:00:00Z", oldestFetchedAt: "2026-10-02T00:00:00Z", rowCount: 0 } } } }));
  await page.route("**/rest/v1/yahoo_matchup_weeks**", route => route.fulfill({ json: [] }));
  if (acceptDialogs) page.on("dialog", dialog => dialog.accept());
}
async function recoveryOpen(page: Page) {
  if (!await recoveryDialog(page).isVisible()) {
    if ((page.viewportSize()?.width ?? 1280) < 800) await page.getByRole("tab", { name: "Setup", exact: true }).click();
    else await page.getByRole("button", { name: "Open full draft settings", exact: true }).click();
  }
}
async function recoveryImport(page: Page, data: unknown, fromFile = false) {
  await recoveryOpen(page);
  await recoveryDialog(page).getByRole("button", { name: "Import bookmark", exact: true }).click();
  if (fromFile) {
    await page.getByLabel("Read draft bookmark file", { exact: true }).setInputFiles({ name: "recovery.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)) });
    await expect(page.getByLabel("Import draft bookmark", { exact: true })).toHaveValue(JSON.stringify(data));
  } else await page.getByLabel("Import draft bookmark", { exact: true }).fill(JSON.stringify(data));
  await page.getByRole("button", { name: "Import Bookmark", exact: true }).click();
}
const recoveryCsvSidecar = (page: Page) => page.evaluate(() =>
  JSON.parse(sessionStorage.getItem("draft.customCsvList.v3") ?? "[]"),
);

function replacementRecoveryBookmark(teamCount: number, label: string) {
  const bookmark = recoveryBookmark();
  const draftOrder = Array.from({ length: teamCount }, (_, index) => `New Team ${index + 1}`);
  return {
    ...bookmark,
    settings: { ...bookmark.settings, teamCount, draftOrder },
    myTeamId: draftOrder[0],
    customCsvList: [{
      ...recoveryCsv,
      label,
      rows: recoveryCsv.rows.map((row) => ({ ...row, Goals: row.Goals + 3 })),
    }],
    customSourceMetadata: [{ id: recoveryCsv.id, label }],
  };
}

async function reloadWithoutCsvSidecar(page: Page) {
  await expect.poll(async () => (await recoverySnapshot(page)).customSourceMetadata?.[0]?.label)
    .toBe(recoveryCsv.label);
  expect(await recoveryCsvSidecar(page)).toEqual([recoveryCsv]);
  await page.evaluate(() => sessionStorage.removeItem("draft.customCsvList.v3"));
  await page.reload();
  await expect(recoveryDialog(page)).toContainText(`Imported projection CSV rows are unavailable for ${recoveryCsv.label}`);
}

async function recoveryDone(page: Page) {
  await recoveryDialog(page).getByRole("button", { name: "Done", exact: true }).click();
  await expect(recoveryDialog(page)).toBeHidden();
  await expect(page.locator("#mobile-draft-panel-players tbody tr").first()).toBeVisible();
  await expect(page.getByText("Loading player projections…", { exact: true })).toHaveCount(0);
}

test.describe("recovery port", () => {
  test.use({ actionTimeout: 15_000 });
  test.setTimeout(120_000);
  for (const key of ["draft.snapshot.v2", "draftDashboard.session.v1"]) {
    test(`failed ${key} resume preserves original records and retries after storage is freed`, async ({ page }) => {
      await recoveryFixtures(page);
      const bookmark = recoveryBookmark();
      const saved = { ...bookmark, v: 2, configured: true, draftSettings: bookmark.settings, currentPick: 2,
        draftedPlayers: [{ playerId: "1002", teamId: "Team 1", pickNumber: 1, round: 1, pickInRound: 1 }] };
      const original = JSON.stringify(saved);
      await page.addInitScript(({ key, original }) => {
        if (!sessionStorage.getItem("recoveryResumeSeeded")) {
          (key.startsWith("draft.snapshot") ? sessionStorage : localStorage).setItem(key, original);
          if (key.startsWith("draft.snapshot")) localStorage.setItem("draftDashboard.session.v1", original);
          sessionStorage.setItem("recoveryResumeSeeded", "true");
          sessionStorage.setItem("recoveryResumeBlocked", "true");
        }
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          if (this === sessionStorage && name === "draft.customCsvList.v3" && sessionStorage.getItem("recoveryResumeBlocked") === "true") throw new DOMException("Fixture quota", "QuotaExceededError");
          return set.call(this, name, value);
        };
      }, { key, original });
      await page.goto("/draft-dashboard");
      await expect(recoveryDialog(page)).toBeVisible();
      await expect(recoveryDialog(page)).toContainText("saved draft is retained and automatic saving is paused");
      await recoveryDialog(page).getByRole("button", { name: "Done", exact: true }).click();
      await page.getByRole("button", { name: "Retry saved draft recovery", exact: true }).click();
      const retained = await page.evaluate(() => ({ tab: sessionStorage.getItem("draft.snapshot.v2"), device: localStorage.getItem("draftDashboard.session.v1"), csv: sessionStorage.getItem("draft.customCsvList.v3") }));
      expect(retained.tab).toBe(key.startsWith("draft.snapshot") ? original : null);
      expect(retained.device).toBe(original);
      expect(retained.csv).toBeNull();
      await expect(recoveryDialog(page)).not.toContainText("current draft has not changed");
      await page.reload();
      await expect(recoveryDialog(page)).toContainText("saved draft is retained");
      await page.evaluate(() => sessionStorage.setItem("recoveryResumeBlocked", "false"));
      await page.getByRole("button", { name: "Retry saved draft recovery", exact: true }).click();
      await expect(page.getByRole("button", { name: "Retry saved draft recovery", exact: true })).toHaveCount(0);
      await expect.poll(async () => (await recoverySnapshot(page)).draftedPlayers).toEqual(saved.draftedPlayers);
      const restored = await recoverySnapshot(page);
      expect(restored.draftSettings.teamCount).toBe(2);
      expect(restored.sourceControls.custom_csv_fixture.weight).toBe(0.7);
      // Imported rows are kept in their own record beside the draft.
      expect(await recoveryCsvSidecar(page)).toEqual([recoveryCsv]);
      await recoveryDone(page);
      await page.reload();
      // The saved records are there before the page starts, so wait until it has read them.
      await expect(page.locator("#mobile-draft-panel-players tbody tr").first()).toBeVisible();
      await expect.poll(async () => (await recoverySnapshot(page)).draftedPlayers).toEqual(saved.draftedPlayers);
      expect(await recoveryCsvSidecar(page)).toEqual([recoveryCsv]);
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem("draftDashboard.session.v1")!).draftSettings.teamCount)).toBe(2);
    });
  }
  for (const width of [1440, 390, 320]) {
    test(`missing CSV repair and reload settle at ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 760 });
      await recoveryFixtures(page);
      await page.goto("/draft-dashboard"); await expect(recoveryDialog(page)).toBeVisible();
      await recoveryImport(page, recoveryBookmark());
      await recoveryDone(page);
      await reloadWithoutCsvSidecar(page);

      await settingsDomain(page, "Projections");
      const sources = recoveryDialog(page).getByRole("region", { name: "Skaters projection sources" });
      const reimport = sources.getByRole("button", { name: "Reimport Recovery fixture" });
      const remove = sources.getByRole("button", { name: "Remove Recovery fixture" });
      await expect(sources.getByText(recoveryCsv.label, { exact: true })).toBeVisible();
      await expect(reimport).toBeVisible();
      await expect(remove).toBeVisible();
      expect((await recoverySnapshot(page)).sourceControls.custom_csv_fixture.weight).toBe(0.7);
      const bounds = await sources.evaluate(node => ({ scroll: node.scrollWidth, client: node.clientWidth }));
      expect(bounds.scroll).toBeLessThanOrEqual(bounds.client + 1);
      await page.screenshot({ path: testInfo.outputPath(`missing-${width}.png`) });
      await expect(page.locator('button[title="Loading draft sources"]')).toHaveCount(0);
      await expect(page.getByText("Loading player projections…", { exact: true })).toHaveCount(0);

      await recoveryDialog(page).getByRole("button", { name: "Done", exact: true }).click();
      await expect(recoveryDialog(page)).toBeVisible();
      await reimport.click();
      const csvDialog = page.getByRole("dialog", { name: "Import Projections (CSV)" });
      await expect(csvDialog.getByLabel("CSV File Input")).toBeAttached();
      await csvDialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(csvDialog).toBeHidden();
      await expect(recoveryDialog(page)).toBeVisible();
      await expect(recoveryDialog(page).getByRole("tab", { name: /^Projections/ })).toHaveAttribute("aria-selected", "true");

      await remove.click();
      await expect(sources.getByText(recoveryCsv.label, { exact: true })).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem("draft.customCsvList.v3"))).toBe("[]");
      await recoveryDone(page);
    });
  }

  test("CSV write failure preserves the draft and duplicate retry persists once", async ({ page }) => {
    await recoveryFixtures(page); await page.goto("/draft-dashboard"); await expect(recoveryDialog(page)).toBeVisible();
    await expect(recoveryDialog(page)).toBeVisible();
    const before = await recoverySnapshot(page);
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      (window as any).recoveryWriteBlocked = true; (window as any).recoveryCsvWrites = 0;
      Storage.prototype.setItem = function (key, value) {
        if (this === sessionStorage && key === "draft.customCsvList.v3") {
          if ((window as any).recoveryWriteBlocked) throw new DOMException("Fixture quota", "QuotaExceededError");
          (window as any).recoveryCsvWrites++;
        }
        return original.call(this, key, value);
      };
    });
    await recoveryImport(page, recoveryBookmark());
    await expect(page.getByLabel("Import draft bookmark", { exact: true })).toBeVisible();
    await expect(recoveryDialog(page).getByRole("alert").last()).toContainText("current draft has not changed");
    expect((await recoverySnapshot(page)).draftSettings).toEqual(before.draftSettings);
    await page.evaluate(() => { (window as any).recoveryWriteBlocked = false; });
    await page.getByRole("button", { name: "Import Bookmark", exact: true }).click({ clickCount: 2 });
    await expect(page.getByLabel("Import draft bookmark", { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).recoveryCsvWrites)).toBe(1);
    await recoveryDone(page); await page.reload();
    await expect(page.locator("#mobile-draft-panel-players tbody tr").first()).toBeVisible();
    expect((await recoverySnapshot(page)).draftSettings.teamCount).toBe(2);
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("draft.customCsvList.v3")!)[0].rows.length)).toBe(2);
  });

  test("decline, replacement, reload and confirmed new draft preserve unrelated storage", async ({ page }) => {
    await recoveryFixtures(page); await page.goto("/draft-dashboard"); await expect(recoveryDialog(page)).toBeVisible();
    await recoveryImport(page, recoveryBookmark()); await recoveryDone(page);
    await page.evaluate(() => { localStorage.setItem("unrelated-auth-fixture", "preserved"); sessionStorage.setItem("unrelated-fixture", "preserved"); });
    page.removeAllListeners("dialog"); page.once("dialog", dialog => dialog.dismiss());
    await page.reload();
    await expect(recoveryDialog(page)).toBeVisible();
    await expect.poll(async () => {
      const draft = await recoverySnapshot(page);
      return { teamCount: draft.draftSettings?.teamCount, picks: draft.draftedPlayers, sources: draft.customSourceMetadata };
    }).toEqual({ teamCount: 12, picks: [], sources: [] });
    expect(await page.evaluate(() => sessionStorage.getItem("draft.customCsvList.v3"))).toBeNull();

    page.on("dialog", dialog => dialog.accept());
    const replacement = replacementRecoveryBookmark(10, "Second recovery fixture");
    await recoveryImport(page, replacement);
    await settingsDomain(page, "Projections");
    const sources = recoveryDialog(page).getByRole("region", { name: "Skaters projection sources" });
    await expect(sources.getByText("Second recovery fixture", { exact: true })).toBeVisible();
    await expect(sources.getByText(recoveryCsv.label, { exact: true })).toHaveCount(0);
    await recoveryDone(page);
    await page.reload();
    await expect(page.locator("#mobile-draft-panel-players tbody tr").first()).toBeVisible();
    await expect.poll(async () => (await recoverySnapshot(page)).draftSettings?.teamCount).toBe(10);
    expect((await recoverySnapshot(page)).customSourceMetadata[0].label).toBe("Second recovery fixture");
    expect(await recoveryCsvSidecar(page)).toEqual(replacement.customCsvList);

    await openDraftManagement(page);
    await recoveryDialog(page).getByRole("button", { name: "Start New Draft", exact: true }).click();
    await recoveryDialog(page).getByRole("button", { name: "Cancel New Draft", exact: true }).click();
    expect(await recoveryCsvSidecar(page)).toEqual(replacement.customCsvList);
    await recoveryDialog(page).getByRole("button", { name: "Start New Draft", exact: true }).click();
    await recoveryDialog(page).getByRole("button", { name: "Confirm Start New Draft", exact: true }).click();
    await expect.poll(async () => {
      const draft = await recoverySnapshot(page);
      return { teamCount: draft.draftSettings?.teamCount, picks: draft.draftedPlayers, sources: draft.customSourceMetadata };
    }).toEqual({ teamCount: 12, picks: [], sources: [] });
    expect(await recoveryCsvSidecar(page)).toEqual([]);
    expect(await page.evaluate(() => localStorage.getItem("unrelated-auth-fixture"))).toBe("preserved");
    expect(await page.evaluate(() => sessionStorage.getItem("unrelated-fixture"))).toBe("preserved");
  });

  test("JSON file bookmark replaces a missing source and invalid file preserves the replacement", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await recoveryFixtures(page);
    await page.goto("/draft-dashboard");
    await expect(recoveryDialog(page)).toBeVisible();
    await recoveryImport(page, recoveryBookmark());
    await recoveryDone(page);
    await reloadWithoutCsvSidecar(page);

    const replacement = replacementRecoveryBookmark(8, "File recovery fixture");
    await recoveryImport(page, replacement, true);
    await expect(page.getByLabel("Import draft bookmark", { exact: true })).toHaveCount(0);
    await settingsDomain(page, "Projections");
    const sources = recoveryDialog(page).getByRole("region", { name: "Skaters projection sources" });
    await expect(sources.getByText("File recovery fixture", { exact: true })).toBeVisible();
    await expect(sources.getByText(recoveryCsv.label, { exact: true })).toHaveCount(0);
    await expect.poll(async () => (await recoverySnapshot(page)).draftSettings?.teamCount).toBe(8);
    expect(await recoveryCsvSidecar(page)).toEqual(replacement.customCsvList);
    await recoveryDone(page);
    await page.reload();
    await expect(page.locator("#mobile-draft-panel-players tbody tr").first()).toBeVisible();
    await expect.poll(async () => (await recoverySnapshot(page)).customSourceMetadata?.[0]?.label)
      .toBe("File recovery fixture");
    expect(await recoveryCsvSidecar(page)).toEqual(replacement.customCsvList);

    const absent = { id: "custom_csv_absent", label: "Absent recovery fixture" };
    const requiredSource = { [absent.id]: { isSelected: true, weight: 0.7 } };
    await recoveryImport(page, {
      ...replacement,
      customCsvList: undefined,
      customSourceMetadata: [absent],
      sourceControls: { dtz_skaters: replacement.sourceControls.dtz_skaters, ...requiredSource },
      goalieSourceControls: { ...replacement.goalieSourceControls, ...requiredSource },
    });
    await expect(recoveryDialog(page).getByRole("alert").last()).toContainText("must be reimported or removed");
    await expect(page.getByLabel("Import draft bookmark", { exact: true })).toHaveCount(0);
    const acceptedSidecar = await recoveryCsvSidecar(page);

    await recoveryDialog(page).getByRole("button", { name: "Import bookmark", exact: true }).click();
    const file = page.getByLabel("Read draft bookmark file", { exact: true });
    const invalid = "{not valid json}";
    await file.setInputFiles({ name: "invalid.json", mimeType: "application/json", buffer: Buffer.from(invalid) });
    await expect(page.getByLabel("Import draft bookmark", { exact: true })).toHaveValue(invalid);
    await page.getByRole("button", { name: "Import Bookmark", exact: true }).click();
    await expect(recoveryDialog(page).getByRole("alert").last()).toContainText("Unsupported bookmark");
    await expect(file).toBeVisible();
    expect((await recoverySnapshot(page)).draftSettings.teamCount).toBe(8);
    expect(await recoveryCsvSidecar(page)).toEqual(acceptedSidecar);
  });

  test("abandoned file read cannot replace a subsequent bookmark and invalid input stays open", async ({ page }) => {
    await recoveryFixtures(page); await page.goto("/draft-dashboard"); await expect(recoveryDialog(page)).toBeVisible(); await expect(recoveryDialog(page)).toBeVisible();
    await page.evaluate(() => { File.prototype.text = function () { return new Promise(resolve => { (window as any).finishRecoveryFile = resolve; }); }; });
    await recoveryDialog(page).getByRole("button", { name: "Import bookmark", exact: true }).click();
    await page.getByLabel("Read draft bookmark file", { exact: true }).setInputFiles({ name: "slow.json", mimeType: "application/json", buffer: Buffer.from("pending") });
    await expect(page.getByRole("button", { name: "Reading bookmark…", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Cancel Import", exact: true }).click();
    await recoveryDialog(page).getByRole("button", { name: "Import bookmark", exact: true }).click();
    await page.getByLabel("Import draft bookmark", { exact: true }).fill("{invalid}");
    await page.evaluate(() => { (window as any).finishRecoveryFile("{stale}"); });
    await expect(page.getByLabel("Import draft bookmark", { exact: true })).toHaveValue("{invalid}");
    await page.getByRole("button", { name: "Import Bookmark", exact: true }).click();
    await expect(recoveryDialog(page).getByRole("alert").last()).toContainText("Unsupported bookmark");
    await expect(page.getByLabel("Import draft bookmark", { exact: true })).toBeVisible();
    expect((await recoverySnapshot(page)).draftSettings.teamCount).toBe(12);
  });

  for (const width of [1440, 390]) {
    test(`reversal keyboard feedback, export opt-in and traded pick ownership at ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 760 });
      await recoveryFixtures(page); await page.goto("/draft-dashboard"); await expect(recoveryDialog(page)).toBeVisible(); await recoveryImport(page, recoveryBookmark());
      const round = recoveryDialog(page).getByRole("button", { name: "Round 2, reversed", exact: true });
      await expect(round).toHaveAttribute("aria-pressed", "true");
      const selected = await round.evaluate(node => ({ color: getComputedStyle(node).color, background: getComputedStyle(node).backgroundColor, radius: getComputedStyle(node).borderRadius }));
      await round.focus(); await round.press("Enter");
      const forward = recoveryDialog(page).getByRole("button", { name: "Round 2, forward", exact: true });
      await expect(forward).toBeFocused(); await expect(forward).toHaveAttribute("aria-pressed", "false");
      const unselected = await forward.evaluate(node => ({ color: getComputedStyle(node).color, background: getComputedStyle(node).backgroundColor, radius: getComputedStyle(node).borderRadius }));
      expect(selected.color).not.toBe(unselected.color); expect(selected.background).not.toBe(unselected.background); expect(selected.radius).toBe(unselected.radius);
      await forward.press("Enter"); await recoveryDone(page); await recoveryOpen(page);
      await expect(recoveryDialog(page).getByRole("button", { name: "Round 2, reversed", exact: true })).toHaveAttribute("aria-pressed", "true");
      const downloadPromise = page.waitForEvent("download"); await recoveryDialog(page).getByRole("button", { name: "Export bookmark", exact: true }).click();
      const exported = JSON.parse(await readFile((await (await downloadPromise).path())!, "utf8"));
      expect(exported.customCsvList).toBeUndefined(); expect(exported.customSourceMetadata[0].label).toBe(recoveryCsv.label);
      await page.getByLabel("Include imported projections in export", { exact: true }).check();
      const includedDownload = page.waitForEvent("download"); await recoveryDialog(page).getByRole("button", { name: "Export bookmark", exact: true }).click();
      expect(JSON.parse(await readFile((await (await includedDownload).path())!, "utf8")).customCsvList[0].rows.length).toBe(2);
      const traded = recoveryBookmark(); traded.draftedPlayers = [{ playerId: "1001", teamId: "Team 2", pickNumber: 1, round: 1, pickInRound: 1 }]; traded.currentPick = 2; traded.pickTrades = [{ round: 1, pickInRound: 1, currentTeamId: "Team 2" }];
      await recoveryImport(page, traded, true); await recoveryDone(page); await page.reload();
      expect((await recoverySnapshot(page)).pickTrades[0].currentTeamId).toBe("Team 2");
      expect((await recoverySnapshot(page)).draftedPlayers[0].teamId).toBe("Team 2");
      await recoveryOpen(page); await recoveryDialog(page).getByRole("button", { name: "Management", exact: true }).click();
      await page.screenshot({ path: testInfo.outputPath(`management-${width}.png`) });
      expect(await recoveryDialog(page).evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    });
  }
});


for (const width of [320, 390]) {
  test(`mobile working tabs retain one draft status summary at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await activateDraftWorkflow(page);
    await done(page);

    const summary = page.getByRole("region", { name: "Draft Status summary", exact: true });
    for (const tab of ["Suggested", "Roster", "Players"]) {
      await page.getByRole("tab", { name: tab, exact: true }).click();
      await expect(summary).toHaveCount(1);
      await expect(summary).toBeVisible();
      await expect(summary).toContainText("Pick");
      await expect(summary).toContainText("On clock");
      await expect(summary).toContainText("Next pick");
      await expect(page.getByRole("region", { name: "Draft Status", exact: true })).toBeHidden();
    }
    await expect(page.getByRole("textbox", { name: "Search players" })).toBeVisible();
    expect(await page.evaluate(() => ({
      viewport: innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      statusAnnouncements: document.querySelectorAll('[aria-label="Draft Status summary"] [aria-live]').length,
    }))).toEqual({ viewport: width, documentWidth: width, statusAnnouncements: 0 });

    if (width === 390) {
      page.once("dialog", (dialog) => dialog.accept());
      await page.reload();
      await expect(summary).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Search players" })).toBeVisible();
      await expect(page.getByText("Runtime Error", { exact: true })).toHaveCount(0);
    }
    await page.getByRole("tab", { name: "Setup", exact: true }).click();
    await expect(settings(page)).toBeVisible();
    await expect(summary).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test("advanced table settings preserve focus, background state, and table state", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await activateDraftWorkflow(page);
  await done(page);
  const players = page.locator("#mobile-draft-panel-players");
  const center = players.locator('tr[data-player-id="1001"]');
  const search = players.getByRole("textbox", { name: "Search players" });
  const position = players.getByLabel("Position filter");
  const perPage = players.getByLabel("Available players per page");
  await search.fill("Fixture");
  await position.selectOption("C");
  await perPage.selectOption("15");
  const compare = center.getByRole("checkbox", { name: "Select Fixture Center for comparison" });
  await compare.check();
  await players.getByLabel("Player table options").click();

  const backgroundState = () => page.evaluate(() => ({
    inert: document.querySelectorAll("[inert]").length,
    hidden: document.querySelectorAll('[aria-hidden="true"]').length,
    overflow: document.body.style.overflow,
    overscroll: document.body.style.overscrollBehavior,
  }));
  const before = await backgroundState();
  const trigger = players.getByRole("button", { name: "Open settings drawer" });
  await trigger.focus();
  await page.keyboard.press("Enter");

  const drawer = page.getByRole("dialog", { name: "Advanced Settings" });
  const close = drawer.getByRole("button", { name: "Close settings" });
  await expect(drawer).toBeVisible();
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  expect(await drawer.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await drawer.getByLabel("Value band scope").selectOption("overall");
  const background = await backgroundState();
  expect(background.inert).toBeGreaterThan(before.inert);
  expect(background.hidden).toBeGreaterThan(before.hidden);
  expect(background).toMatchObject({ overflow: "hidden", overscroll: "contain" });

  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(search).toHaveValue("Fixture");
  await expect(position).toHaveValue("C");
  await expect(perPage).toHaveValue("15");
  await expect(compare).toBeChecked();

  await trigger.click();
  await expect(drawer.getByLabel("Value band scope")).toHaveValue("overall");
  await close.click();
  await expect(drawer).toHaveCount(0);
  await expect.poll(backgroundState).toEqual(before);
  await expect(trigger).toBeFocused();
});

test("CSV-backed pick, undo, and utility move survive reload", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await activateDraftWorkflow(page);
  await done(page);

  const players = page.locator("#mobile-draft-panel-players");
  const roster = page.locator("#mobile-draft-panel-roster");
  const center = players.locator('tr[data-player-id="1001"]');
  const undo = page.getByTestId("undo-pick-btn");
  const draftCenter = async () => {
    await center.getByRole("button", { name: "Draft", exact: true }).click();
    await expect.poll(async () => (await session(page)).draftedPlayers?.[0]?.playerId).toBe("1001");
  };
  const undoPick = async () => {
    await openDraftManagement(page);
    await expect(undo).toBeEnabled();
    await undo.click();
    await expect.poll(async () => {
      const saved = await session(page);
      return { pick: saved.currentPick, players: saved.draftedPlayers, overrides: saved.positionOverrides };
    }).toEqual({ pick: 1, players: [], overrides: {} });
    await done(page);
  };

  await draftCenter();
  await undoPick();
  await draftCenter();
  await roster.getByRole("button", { name: "C 1: Fixture Center", exact: true }).click();
  await roster.getByRole("button", { name: "UTILITY 1: Open", exact: true }).click();
  const moved = roster.getByRole("button", { name: "UTILITY 1: Fixture Center", exact: true });
  await expect(moved).toBeVisible();
  await expect.poll(async () => (await session(page)).positionOverrides?.["1001"]).toBe("UTILITY");

  page.once("dialog", (dialog) => dialog.accept());
  await page.reload();
  await expect(moved).toBeVisible();
  expect((await session(page)).positionOverrides?.["1001"]).toBe("UTILITY");
  expect((await session(page)).draftHistory).toHaveLength(1);
  await undoPick();

  await players.getByLabel("Position filter").selectOption("G");
  const goalie = players.locator('tr[data-player-id="2101"]');
  await goalie.getByRole("button", { name: "Draft", exact: true }).click();
  await expect.poll(async () => (await session(page)).draftedPlayers?.[0]?.playerId).toBe("2101");
  const goalieSlot = roster.getByRole("button", { name: "G 1: Fixture Goalie One", exact: true });
  const utility = roster.getByRole("button", { name: "UTILITY 1: Open", exact: true });
  await goalieSlot.click();
  await utility.click();
  await expect(goalieSlot).toBeVisible();
  await expect(utility).toBeVisible();
  expect((await session(page)).positionOverrides?.["2101"]).toBeUndefined();
  expect(errors).toEqual([]);
});

test("a pasted keeper without a pick is locked after the first ordinary pick, however its cost is written", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await activateDraftWorkflow(page);
  await settingsDomain(page, "League & Draft");
  await settings(page).getByRole("group", { name: "Keeper League:" }).getByRole("button", { name: "Yes", exact: true }).click();
  const savedKeepers = async () => ((await session(page)).keepers ?? []).map((keeper: { playerId: string; cost: string }) => [keeper.playerId, keeper.cost]);
  const paste = async (rows: string) => {
    await settings(page).getByLabel(/^Bulk keepers/).fill(rows);
    await settings(page).getByRole("button", { name: "Import Keepers", exact: true }).click();
  };

  await paste("[]");
  await expect(settings(page).getByRole("alert")).toHaveText("Paste at least one keeper row.");
  await paste("playerId,teamId,cost\n1002,Team 2,NONE");
  await expect(settings(page).getByText("1 keeper imported.", { exact: true })).toBeVisible();
  await expect.poll(savedKeepers).toEqual([["1002", "none"]]);
  await done(page);

  await page.locator('#mobile-draft-panel-players tr[data-player-id="1001"]').getByRole("button", { name: "Draft", exact: true }).click();
  await expect.poll(async () => (await session(page)).draftedPlayers?.map((pick: { playerId: string }) => pick.playerId)).toContain("1001");
  await recoveryOpen(page);
  await settingsDomain(page, "League & Draft");
  for (const rows of ["playerId,teamId,cost\n1003,Team 3,NONE", '[{"playerId":"1003","teamId":"Team 3","cost":" NoNe "}]']) {
    await paste("[]"); // Clears the previous answer, so each one below is new.
    await expect(settings(page).getByRole("alert")).toHaveText("Paste at least one keeper row.");
    await paste(rows);
    await expect(settings(page).getByRole("alert")).toHaveText("Keepers without assigned picks are locked after the first ordinary pick.");
  }
  expect(await savedKeepers()).toEqual([["1002", "none"]]);
  expect(errors).toEqual([]);
});
