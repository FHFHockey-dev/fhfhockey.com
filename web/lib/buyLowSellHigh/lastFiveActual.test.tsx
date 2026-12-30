import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import LastFiveActualGames from "../../components/blshTrade/LastFiveActualGames";
import { lastFiveActual, MANUAL_JOB, NIGHTLY_JOB, readOn, UNAVAILABLE, type LastFiveActual, type ReadReceipt } from "./lastFiveActual";
import { GAME_COLUMNS, readLastFiveActual, RECEIPT_COLUMNS } from "./lastFiveActual.server";
import { CLOSED_FIVE_GAME_POLICY, verifyReviewedFiveGameWindow } from "./reviewedFiveGameWindow.server";

afterEach(cleanup);
const SEASON = 20262027, PLAYER = 900123, NAME = "Invented Skater";
/** Invented rows and receipts, in the shape our nightly update writes them. */
const row = (date: string, over: Record<string, unknown> = {}) => ({ date, season_id: SEASON, games_played: 1, opponent_team_abbrev: "BOS", goals: 1, assists: 2, points: 3, pp_points: 1,
  shots: 4, hits: 0, blocked_shots: 1, toi_per_game: 1105, ...over });
const nightly = (run_time: string, datesProcessed: unknown, over: Partial<ReadReceipt> = {}): ReadReceipt => ({ job_name: NIGHTLY_JOB, run_time, status: "success", url: "/api/v1/db/update-wgo-skaters?action=all",
  season: null, startDate: null, endDate: null, datesProcessed, failedDates: [], ...over });
const manual = (run_time: string, url: string, over: Partial<ReadReceipt> = {}) => nightly(run_time, null, { job_name: MANUAL_JOB, url, failedDates: null, ...over });
const DATES = ["2026-11-03", "2026-11-05", "2026-11-07", "2026-11-09", "2026-11-11", "2026-11-13"];
const next = (date: string) => new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
const receipts = DATES.map(d => nightly(next(d) + "T07:31:00.000Z", [d]));
const available = (value: LastFiveActual) => { if (value.status !== "available") throw new Error("expected games"); return value; };

describe("the last five games as played", () => {
  it("takes the latest five, newest first, and adds them up", () => {
    const got = available(lastFiveActual(DATES.map(d => row(d)), receipts, SEASON));
    expect(got.games.map(g => g.date)).toEqual([...DATES].reverse().slice(0, 5));
    expect(got.totals).toEqual({ goals: 5, assists: 10, points: 15, powerPlayPoints: 5, shots: 20, hits: 0, blocks: 5, seconds: 5525 });
    expect(got.games[0]).toMatchObject({ opponent: "BOS", readOn: "2026-11-14" });
  });
  it("shows fewer games as fewer and never reaches into another season", () => {
    const rows = [row("2026-11-03"), row("2026-11-05"), row("2026-04-10", { season_id: 20252026 }), row("2026-11-06", { games_played: 0 })];
    expect(available(lastFiveActual(rows, receipts, SEASON)).games.map(g => g.date)).toEqual(["2026-11-05", "2026-11-03"]);
    expect(available(lastFiveActual([], [], SEASON)).games).toEqual([]);
  });
  it.each([null, undefined, "2", Number.NaN, -1])("keeps an unknown number unknown, in the game and in the total (%s)", value => {
    const got = available(lastFiveActual([row("2026-11-03", { pp_points: value }), row("2026-11-05")], receipts, SEASON));
    expect(got.games[1].powerPlayPoints).toBeNull();
    expect(got.totals).toMatchObject({ powerPlayPoints: null, goals: 2 });
  });
  it("gives nothing when two rows claim one day or a day is unreadable", () => {
    expect(lastFiveActual([row("2026-11-03"), row("2026-11-03")], [], SEASON)).toEqual(UNAVAILABLE);
    expect(lastFiveActual([row("2026-11-31")], [], SEASON)).toEqual(UNAVAILABLE);
  });
});

describe("read on", () => {
  const D = "2026-11-03", on = (...r: ReadReceipt[]) => readOn(D, r, SEASON);
  it("is the day in New York, not in UTC", () => { expect(on(nightly("2026-11-05T03:00:00Z", [D]))).toBe("2026-11-04"); });
  it("waits until 7:00 UTC, when the last West Coast game is over, and takes the nightly run at 7:31", () => {
    const run = (time: string) => on(nightly(`2026-11-04T${time}Z`, [D])), hand = (time: string) => on(manual(`2026-11-04T${time}Z`, `${MANUAL_JOB}?date=${D}`));
    for (const early of ["00:00:00", "00:30:00", "06:59:59.999"]) expect([early, run(early), hand(early)]).toEqual([early, null, null]); // 7:30 p.m. ET: the game may still be on
    for (const late of ["07:00:00", "07:31:53.826"]) expect([late, run(late), hand(late)]).toEqual([late, "2026-11-04", "2026-11-04"]);
  });
  it("moves to the newer date when a corrected game was read again", () => {
    const first = nightly("2026-11-04T07:31:00Z", [D]), again = manual("2026-11-20T15:00:00Z", `${MANUAL_JOB}?date=${D}`);
    expect(on(first)).toBe("2026-11-04"); expect(on(first, again)).toBe("2026-11-20"); expect(on(again, first)).toBe("2026-11-20");
  });
  it("counts a season run only for the days and season it names", () => {
    const run = (over: Partial<ReadReceipt>) => manual("2026-11-21T15:00:00Z", `${MANUAL_JOB}?action=season&season=20262027`, { season: SEASON, startDate: "2026-11-01", endDate: "2026-11-10", failedDates: [], ...over });
    expect(on(run({}))).toBe("2026-11-21"); expect(on(run({ season: "20262027" }))).toBe("2026-11-21");
    for (const over of [{ failedDates: [D] }, { failedDates: null }, { startDate: "2026-11-04" }, { endDate: null }, { season: 20252026 }]) expect(on(run(over))).toBeNull();
  });
  it.each([
    ["no receipt", []],
    ["another day", [nightly("2026-11-04T07:31:00Z", ["2026-11-02"])]],
    ["a day that failed in the receipt", [nightly("2026-11-04T07:31:00Z", [D], { failedDates: [D] })]],
    ["a failed run", [nightly("2026-11-04T07:31:00Z", [D], { status: "failure" })]],
    ["a run before the day was over", [nightly("2026-11-03T07:31:00Z", [D])]],
    ["an unreadable list", [nightly("2026-11-04T07:31:00Z", "2026-11-03")]],
    ["an unreadable failure list", [nightly("2026-11-04T07:31:00Z", [D], { failedDates: null })]],
    ["an unreadable time", [nightly("yesterday", [D])]],
    ["another job", [nightly("2026-11-04T07:31:00Z", [D], { job_name: "update-games" })]],
    ["a run for one player", [manual("2026-11-04T07:31:00Z", `${MANUAL_JOB}?playerId=900123`)]],
  ])("is unknown with %s", (_, list) => { expect(readOn(D, list as ReadReceipt[], SEASON)).toBeNull(); });
});

describe("the reader", () => {
  const fake = (games: unknown, audit: unknown) => {
    const calls: [string, string, unknown[]][] = [];
    return { calls, from: (table: string) => { const q: any = new Proxy({}, { get: (_t, name: string) => name === "then"
      ? (done: (v: unknown) => void) => done(table === "wgo_skater_stats" ? games : audit) : (...a: unknown[]) => { calls.push([table, name, a]); return q; } }); return q; } };
  };
  it("makes two bounded reads of our own tables and nothing else", async () => {
    const db = fake({ data: [...DATES].reverse().slice(0, 5).map(d => row(d)), error: null }, { data: receipts, error: null });
    const got = available(await readLastFiveActual(PLAYER, db));
    expect(got.games.map(g => g.readOn)).toEqual(["2026-11-14", "2026-11-12", "2026-11-10", "2026-11-08", "2026-11-06"]);
    expect(db.calls).toEqual([
      ["wgo_skater_stats", "select", [GAME_COLUMNS]], ["wgo_skater_stats", "eq", ["player_id", PLAYER]], ["wgo_skater_stats", "eq", ["season_id", SEASON]], ["wgo_skater_stats", "gt", ["games_played", 0]],
      ["wgo_skater_stats", "order", ["date", { ascending: false }]], ["wgo_skater_stats", "limit", [5]],
      ["cron_job_audit", "select", [RECEIPT_COLUMNS]], ["cron_job_audit", "in", ["job_name", [NIGHTLY_JOB, MANUAL_JOB]]], ["cron_job_audit", "gte", ["run_time", "2026-11-05"]],
      ["cron_job_audit", "order", ["run_time", { ascending: false }]], ["cron_job_audit", "limit", [400]]]);
  });
  it("keeps the games when the receipts can't be read, with unknown dates", async () => {
    const got = available(await readLastFiveActual(PLAYER, fake({ data: [row(DATES[0])], error: null }, { data: null, error: { message: "no" } })));
    expect(got.games).toHaveLength(1); expect(got.games[0].readOn).toBeNull();
  });
  it("tells a failed read from no games", async () => {
    expect(await readLastFiveActual(PLAYER, fake({ data: null, error: { message: "no" } }, null))).toEqual(UNAVAILABLE);
    expect(await readLastFiveActual(PLAYER, { from: () => { throw new Error("down"); } })).toEqual(UNAVAILABLE);
    expect(available(await readLastFiveActual(PLAYER, fake({ data: [], error: null }, null))).games).toEqual([]);
  });
});

describe("what a visitor sees", () => {
  const show = (actual?: LastFiveActual) => { render(<LastFiveActualGames name={NAME} actual={actual} />); return within(screen.getByRole("region", { name: `${NAME}: last five games played` })); };
  const cells = (r: HTMLElement) => [...r.querySelectorAll("th,td")].map(c => c.textContent);
  it("shows each game with its own read date, and the totals", () => {
    const view = show(lastFiveActual(DATES.map(d => row(d)), receipts, SEASON)), rows = view.getAllByRole("row");
    expect(rows).toHaveLength(7);
    expect(cells(rows[1])).toEqual(["Nov 13Read on Nov 14, 2026", "BOS", "1", "2", "3", "1", "4", "0", "1", "18:25"]);
    expect(cells(rows[6])).toEqual(["Total, 5 games", "5", "10", "15", "5", "20", "0", "5", "92:05"]);
    expect(view.queryByText(/played this season/)).toBeNull();
    // Beside the game's date, so it is on screen on a phone too, where the numbers scroll.
    expect(within(rows[1]).getByRole("rowheader").textContent).toContain("Read on Nov 14, 2026");
    expect(view.getByText("NHL numbers, with the day we read them.")).toBeTruthy();
    expect(view.getByText("These games show what happened. They aren’t part of BLSH’s track record.")).toBeTruthy();
  });
  it.each([[1, "1 game played this season.", "Total, 1 game"], [3, "3 games played this season.", "Total, 3 games"]])("says how many when there are only %s", (n, lead, total) => {
    const view = show(lastFiveActual(DATES.slice(0, n).map(d => row(d)), receipts, SEASON));
    expect(view.getByText(lead)).toBeTruthy(); expect(view.getByText(total)).toBeTruthy(); expect(view.getAllByRole("row")).toHaveLength(n + 2);
  });
  it("tells no games, no data and an unknown number apart", () => {
    expect(show(lastFiveActual([], [], SEASON)).getByText("No games played this season.")).toBeTruthy(); cleanup();
    for (const none of [UNAVAILABLE, undefined]) { expect(show(none).getByText("Game data is unavailable right now.")).toBeTruthy(); cleanup(); }
    const rows = show(lastFiveActual([row(DATES[0], { hits: null, opponent_team_abbrev: null })], [], SEASON)).getAllByRole("row");
    expect(cells(rows[1])).toEqual(["Nov 3Read date unknown", "Unavailable", "1", "2", "3", "1", "4", "Unavailable", "1", "18:25"]);
    expect(cells(rows[2])[6]).toBe("Unavailable");
  });
  it("carries no buy, sell, score or forecast word", () => {
    show(lastFiveActual(DATES.map(d => row(d)), receipts, SEASON));
    expect(document.body.textContent).not.toMatch(/buy|sell|score|forecast|predict|expected|due|luck/i);
  });
});

describe("the track record stays apart", () => {
  const five = available(lastFiveActual(DATES.map(d => row(d)), receipts, SEASON));
  it("says so in the data itself", () => { for (const x of [five, UNAVAILABLE]) expect(x).toMatchObject({ kind: "actual_games_read_later", countsTowardTrackRecord: false }); });
  it("is refused by the evidence check", () => {
    const target = { playerId: PLAYER, eventThroughDate: five.games[0].date }, manifestBytes = new TextEncoder().encode(JSON.stringify(five));
    const verdict = verifyReviewedFiveGameWindow({ target, manifestBytes, artifacts: new Map() }, "2026-11-14T12:00:00Z", CLOSED_FIVE_GAME_POLICY);
    expect(verdict.qualified).toBe(false);
  });
  it("is imported by nothing that judges, counts, scores or captures", () => {
    const web = join(__dirname, "../..");
    for (const file of ["lib/buyLowSellHigh/reviewedFiveGameWindow.server.ts", "lib/buyLowSellHigh/currentProcessEvidence.server.ts", "lib/buyLowSellHigh/armCCandidate.server.ts", "lib/buyLowSellHigh/armCExport.server.ts",
      "lib/buyLowSellHigh/supportGap.ts", "lib/buyLowSellHigh/productionReference.ts", "lib/buyLowSellHigh/currentWindows.ts", "lib/buyLowSellHigh/displayProfile.ts", "lib/buyLowSellHigh/opportunity.ts",
      "scripts/blsh/prepareV6Observation.ts", "lib/blsh/nativeCaptureV6/handler.ts", "lib/blsh/nativeCaptureV6/officialPilotAcquisition.ts"])
      expect([file, /lastFiveActual/i.test(readFileSync(join(web, file), "utf8"))]).toEqual([file, false]);
  });
});
