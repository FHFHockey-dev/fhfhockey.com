import { expect, test } from "@playwright/test";
import { RSO_FIXTURE_BRIDGE, routeCurrentPlanning, setPlanningTime } from "./roster-schedule-optimizer-fixtures";

const NOW = "2026-10-05T12:00:00Z", ISSUED = "2026-10-05T10:16:00Z", DAYS = ["2026-10-05", "2026-10-06", "2026-10-07"];
const PEOPLE: [string, string, string, Record<string, number>][] = [["Star Center", "BOS", "C", { GOALS: 0.6, SHOTS_ON_GOAL: 4 }], ["Steady Back", "BOS", "D", { GOALS: 0.1, SHOTS_ON_GOAL: 3 }],
  ["Depth Center", "NYR", "C", { GOALS: 0.2, SHOTS_ON_GOAL: 2 }], ["Useful Back", "TOR", "D", { GOALS: 0.3, SHOTS_ON_GOAL: 2 }], ["Listed Center", "EDM", "C", { GOALS: 0.3, SHOTS_ON_GOAL: 3 }]];
const TEAMS = ["BOS", "NYR", "TOR", "EDM"];

test("compares an uneven offer from pasted rosters, asking the server for dates only (TJ #352, #393)", async ({ page }, testInfo) => {
  await setPlanningTime(page, NOW);
  const players = PEOPLE.map(([name, team, position], index) => ({ id: String(index + 1), nhlId: index + 1, nhlTeamId: TEAMS.indexOf(team) + 1, rosterRevision: `r-${index}`, name, teamAbbreviation: team, eligiblePositions: [position], playerClass: "skater",
    availability: "unknown", ownership: null, canDrop: null, holdValue: null, reserveEligibility: [] }));
  const games = DAYS.flatMap(date => TEAMS.map(team => ({ id: `${team}-${date}`, scheduleRevision: `s-${team}-${date}`, date, startsAt: `${date}T23:00:00Z`, teamAbbreviation: team, opponent: "OPP", home: true, status: "scheduled" })));
  const forecasts = games.flatMap(game => players.filter(player => player.teamAbbreviation === game.teamAbbreviation).map(player => ({ playerId: player.id, gameId: game.id, stats: PEOPLE[Number(player.id) - 1][3], sourceKind: "detailed", sourceWatermark: "fixture",
    allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, conditioning: "unconditional", startProbability: null, confirmedStart: false, revisionId: RSO_FIXTURE_BRIDGE, modelVersion: "fixture", limitations: [],
    cutoffAt: ISSUED, issuedAt: ISSUED, expiresAt: game.startsAt, issuedContext: { version: "forge-issued-context-v1", playerId: player.id, gameId: game.id, nhlPlayerId: player.nhlId, seasonId: 20262027, teamId: player.nhlTeamId, scheduledAt: game.startsAt,
      scheduleRevision: game.scheduleRevision, rosterRevision: player.rosterRevision, observedAt: ISSUED, scheduleSourceUpdatedAt: null, scheduleFetchedAt: null, identityUpdatedAt: null, membershipCreatedAt: [] } })));
  let gap = false, short = false, off = false;
  const served = () => forecasts.filter(row => !(gap && row.playerId === "3" && row.gameId.endsWith(DAYS[1])) && !(short && row.gameId.endsWith(DAYS[2])) && !(off && row.gameId.endsWith(DAYS[1])));
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players, games: games.filter(game => !(off && game.date === DAYS[1])), forecasts: served(), evidence: { schedule: { source: "fixture", asOf: NOW, seasonId: 20262027, completeness: "complete", limitations: [] } } } } }));
  const sent: { url: string; headers: string; body: string | null }[] = [];
  page.on("request", request => { if (!/_next|\.(png|svg|woff2?|ico|css|js)(\?|$)/.test(request.url())) sent.push({ url: request.url(), headers: JSON.stringify(request.headers()), body: request.postData() }); });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto("/trade-analyzer");
    await page.getByLabel("Proposed effective date").fill(DAYS[0]);
    for (const [team, roster] of [["Team A", "Star Center | C | active\nSteady Back | D | active"], ["Team B", "Depth Center | C | active\nUseful Back | D | active"]]) {
      await page.getByLabel(`${team} full before-roster`).fill(roster);
      await page.getByLabel(`${team} maximum total players`).fill("2");
      for (const type of ["C", "D", "LW", "RW", "G", "F", "W", "UTIL"]) await page.getByLabel(`${team} ${type} starting slots`, { exact: true }).fill(["C", "D"].includes(type) ? "1" : "0");
      for (const what of ["complete roster and ownership", "total-player limit", "starting slots"]) await page.getByLabel(`I reviewed ${team}'s ${what}.`).check();
    }
    for (const offer of ["Offer Star Center (C)", "Offer Depth Center (C)", "Offer Useful Back (D)"]) await page.getByLabel(offer).check();
    await page.getByRole("button", { name: "Preview offer" }).click();
    await page.getByLabel("Point values, one per line").fill("G 3\nSOG 0.5");
    await page.getByLabel("Last date").fill(DAYS[2]);
    await page.getByLabel("Free agents to compare (optional)").fill("Listed Center | C");
    await page.getByLabel("Our league sets lineups daily.").check();
    expect(sent.filter(row => row.url.includes("/api/v1/roster-schedule-optimizer/"))).toEqual([]);
    await page.getByRole("button", { name: "Compare lineups" }).click();
    const a = page.getByRole("region", { name: "Team A roster impact" }), b = page.getByRole("region", { name: "Team B roster impact" });
    await expect(a.getByText(/Choose 1 more drop to see Team A's change/)).toBeVisible();
    await expect(b.getByText("+0.9 projected points")).toBeVisible();
    await page.getByLabel("Drop Team A: Steady Back").check();
    await expect(a.getByText("−6.3 projected points")).toBeVisible();
    await expect(page.getByText(/Projections: FORGE, updated Oct 5, 6:16 AM ET\./)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.getByRole("heading", { name: "Roster impact", exact: true }).scrollIntoViewIfNeeded();
    const path = (name: string) => process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/${name}-${width}.png` : testInfo.outputPath(`${name}-${width}.png`);
    await page.locator("section[aria-labelledby='roster-impact-heading']").screenshot({ path: path("impact") });
    const asked = sent.filter(row => row.url.includes("/api/v1/roster-schedule-optimizer/"));
    expect(asked).toHaveLength(1);
    expect(Object.fromEntries(new URL(asked[0].url).searchParams)).toEqual({ seasonId: "20262027", startDate: DAYS[0], endDate: DAYS[2], timeZone: "America/New_York" });
    // A traded player's missing date leaves both teams, and every total says how many dates it covers.
    gap = true;
    await page.getByRole("button", { name: "Compare lineups" }).click();
    await expect(page.getByText("Not counted: Oct 6. No projection for Depth Center. Left out for both teams, before and after.")).toBeVisible();
    for (const [card, points] of [[a, "−4.2"], [b, "+0.6"]] as const) {
      await expect(card.getByText("Result covers 2 of 3 NHL game dates.")).toBeVisible();
      await expect(card.getByText(`${points} projected points (partial)`)).toBeVisible();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.locator("section[aria-labelledby='roster-impact-heading']").screenshot({ path: path("impact-missing-date") });
    // A date beyond FORGE's range doesn't block a result, and the result says so.
    short = true;
    await page.getByRole("button", { name: "Compare lineups" }).click();
    const next = page.getByRole("button", { name: "Compare with the new projections" });
    await expect(next).toBeVisible();
    await next.click();
    await expect(page.getByText("Not counted: Oct 7. FORGE has no projections for that date yet.")).toBeVisible();
    for (const [card, points] of [[a, "−2.1"], [b, "+0.3"]] as const) {
      await expect(card.getByText("Too early to judge: this covers 1 of 3 NHL game dates; 1 is beyond FORGE's range.")).toBeVisible();
      await expect(card.getByText(`${points} projected points (partial)`)).toBeVisible();
    }
    await expect(page.locator("[data-change]")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.locator("section[aria-labelledby='roster-impact-heading']").screenshot({ path: path("impact-beyond-range") });
    // An NHL off-day is named apart, and a result over every game date isn't partial.
    gap = short = false; off = true;
    await page.getByRole("button", { name: "Compare lineups" }).click();
    await next.click();
    await expect(page.getByText("NHL off-days, not counted as game dates: Oct 6.")).toBeVisible();
    for (const [card, points] of [[a, "−4.2"], [b, "+0.6"]] as const) {
      await expect(card.getByText("Result covers 2 of 2 NHL game dates; 1 off-day isn't counted.")).toBeVisible();
      await expect(card.getByText(`${points} projected points`, { exact: true })).toBeVisible();
    }
    await page.locator("section[aria-labelledby='roster-impact-heading']").screenshot({ path: path("impact-off-day") });
    off = false;
    // No request of any kind carries a roster name.
    for (const row of sent) expect(decodeURIComponent(`${row.url} ${row.headers} ${row.body ?? ""}`)).not.toMatch(/Star Center|Steady Back|Depth Center|Useful Back|Listed Center/);
    sent.length = 0;
  }
  expect(errors).toEqual([]);
});
