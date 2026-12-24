import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAccountabilityHandler } from "lib/forge-accountability/accountabilityApi.server";
import { loadAccountabilityDrift, loadAccountabilityWindow } from "lib/forge-accountability/accountabilityData.server";
import { FIXTURE_NOW, fixtureTables, type FixtureTables } from "../../__tests__/fixtures/forgeAccountabilityFixture";
import { postgrestFixture } from "../../__tests__/fixtures/postgrestFixture";
import { seasonFixture, type SeasonFixture } from "../../__tests__/fixtures/forgeSeasonFixture";
import { loadAccountabilitySeason, seasonReadiness } from "lib/forge-accountability/accountabilitySeason.server";
import { DriftLine } from "./AccountabilityTables";
import ForgeAccountability from "./ForgeAccountability";

/** The page over the real handler and made-up rows. Layout, charts and real keyboard use belong to the browser spec. */
const TABLES = fixtureTables({ start: "2026-11-10" }), page = globalThis.fetch;
let requests: URLSearchParams[], down: (view: string) => boolean;
function open(tables: Partial<FixtureTables> = TABLES, whole?: SeasonFixture) {
  const db = postgrestFixture(tables), handler = createAccountabilityHandler({ ...(whole ? { loadSeason: range => loadAccountabilitySeason(whole.client, range), seasonReady: seasonReadiness(whole.client) } : {}), loadWindow: request => loadAccountabilityWindow(db, request), loadDrift: request => loadAccountabilityDrift(db, request), now: () => new Date(FIXTURE_NOW) });
  globalThis.fetch = (async (input: string) => {
    const params = new URL(input, "http://localhost").searchParams;
    requests.push(params);
    if (down(params.get("view")!)) return { ok: false, json: async () => ({ success: false }) };
    let status = 200, body: unknown;
    const res: any = { setHeader: () => undefined, status(code: number) { status = code; return this; }, json(value: unknown) { body = value; return this; } };
    await handler({ method: "GET", query: Object.fromEntries(params) } as any, res);
    return { ok: status === 200, json: async () => JSON.parse(JSON.stringify(body)) };
  }) as any;
  return render(<QueryClientProvider client={new QueryClient()}><ForgeAccountability /></QueryClientProvider>);
}
const tile = async (label: string) => (await screen.findByText(label, { selector: "dt" })).parentElement!;
beforeEach(() => {
  requests = []; down = () => false;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(FIXTURE_NOW));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); globalThis.fetch = page; vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("FORGE accountability page", () => {
  it("leads with the overall numbers, states what they mean and names no skater winner", async () => {
    open();
    expect((await tile("Average miss (MAE)")).textContent).toMatch(/\d\.\d\d.*per player-game/);
    expect((await tile("FORGE vs. last-5 average")).textContent).toMatch(/on the same [\d,]+ player-games\. We don't name a winner/);
    expect((await tile("Lean (bias)")).textContent).toMatch(/(Too high|Too low|About even)\. Projected \d/);
    expect((await tile("FORGE vs. last-5 average")).textContent).not.toMatch(/\bbeats?\b|\btrails?\b|was closer/);
    expect((await tile("Projected, didn't dress")).textContent).toMatch(/never in the averages/);
    expect((await tile("Results in")).textContent).toMatch(/[\d,]+ of [\d,]+.*waiting.*Only settled games are graded/);
    expect((await tile("Forecast coverage")).textContent).toMatch(/Unavailable.*player list is missing for \d+ of \d+ game dates/);
    fireEvent.click(screen.getByRole("button", { name: "7 days" }));
    await waitFor(async () => expect((await tile("Forecast coverage")).textContent).toMatch(/9\d\.\d%.*eligible player-games had a FORGE projection/));
    fireEvent.click(screen.getByRole("button", { name: "30 days" }));
    expect(screen.getByText(/There were games on Dec 9/)).toBeTruthy();
    expect(screen.getByText(/Captured serving checkpoints/)).toBeTruthy();
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.getByText(/“About even” when the lean, before rounding, is less than 5% of that stat's actual average\. Averages below 0\.01 count as 0\.01\./)).toBeTruthy();
  });
  it("shows skaters only by default and says why", async () => {
    open();
    expect((await screen.findByRole("note")).textContent).toBe("Goalie forecast accuracy metrics are temporarily unavailable during an evaluation period. Skater metrics remain available.");
    expect(screen.getByRole("note").textContent).not.toMatch(/Feb|2027/);
    expect(screen.queryByRole("button", { name: "Goalies" })).toBeNull();
    expect(requests.every(params => params.get("class") === "skater")).toBe(true);
  });
  it("opens a game with its stats, kept times and only the checkpoint that exists", async () => {
    open();
    const player = (await screen.findAllByRole("button", { name: /Sample Skater/ }))[0];
    fireEvent.click(player);
    expect(player.getAttribute("aria-expanded")).toBe("true");
    expect(await screen.findAllByText("Not captured", { selector: "dd" })).toHaveLength(3);
    expect(screen.getByText("Forecast issued").parentElement!.textContent).toMatch(/5:05 AM ET/);
    expect(screen.getByText("Saved, inferred from the last-5 row").parentElement!.textContent).toMatch(/7:40 AM ET/);
    expect(document.querySelector("svg[aria-label^='Projection at each']")).toBeNull();
    fireEvent.click(player);
    expect(player.getAttribute("aria-expanded")).toBe("false");
  });
  it("says a missing time was not recorded", async () => {
    open({ ...TABLES, forge_served_forecast_ledger: TABLES.forge_served_forecast_ledger.filter(row => row.source !== "naive_last5").map(row => ({ ...row, issued_at: null })) });
    fireEvent.click((await screen.findAllByRole("button", { name: /Sample Skater/ }))[0]);
    expect(screen.getAllByText("Not recorded")).toHaveLength(2);
  });
  it("counts games saved with two numbers and says earlier saves aren't kept", async () => {
    const exact = TABLES.forge_served_forecast_ledger.find(row => row.source === "bridge_exact" && row.player_class === "skater" && row.served_date === "2026-12-10")!;
    open({ ...TABLES, forge_served_forecast_ledger: [...TABLES.forge_served_forecast_ledger, { ...exact, source: "bridge_reaimed", exp_fantasy_points: "9.0000" }] });
    expect(await screen.findByText(/1 player-game was saved with two FORGE numbers/)).toBeTruthy();
    expect(screen.getByText(/earlier ones aren't kept/)).toBeTruthy();
  });
  it("draws a gap where a checkpoint is missing", () => {
    const at = (leadDays: number, projected: number | null) => ({ leadDays, projected, captured: projected !== null });
    const { container } = render(<DriftLine points={[at(6, 1), at(3, 2), at(1, null), at(0, 4)]} />);
    expect([container.querySelectorAll("line").length, container.querySelectorAll("circle").length]).toEqual([1, 3]);
    expect(screen.getByRole("img").getAttribute("aria-label")).toMatch(/1 day out not captured/);
  });
  it("switches to totals, filters, and offers a way back from no matches", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Totals" }));
    fireEvent.change(screen.getByLabelText("Team"), { target: { value: "TOR" } });
    fireEvent.change(screen.getByLabelText("Position"), { target: { value: "D" } });
    const table = await screen.findByRole("region", { name: "Totals by player" });
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(7));
    fireEvent.change(screen.getByLabelText("Player"), { target: { value: "zzzz" } });
    expect(await screen.findByText("No players match these filters.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByRole("region", { name: "Totals by player" })).toBeTruthy();
  });
  it("announces the sort order", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Miss" }));
    expect(screen.getByRole("columnheader", { name: /^Miss/ }).getAttribute("aria-sort")).toBe("descending");
    await waitFor(() => expect(requests.at(-1)!.get("sort")).toBe("error"));
  });
  it("starts at page 1 when the dates change, and keeps the filters", async () => {
    open();
    fireEvent.change(await screen.findByLabelText("Position"), { target: { value: "C" } });
    const next = async () => { const button = await screen.findByRole("button", { name: "Next" }); fireEvent.click(button); };
    await next();
    await waitFor(() => expect(requests.at(-1)!.get("page")).toBe("2"));
    fireEvent.click(screen.getByRole("button", { name: "Yesterday" }));
    await waitFor(() => expect(requests.filter(params => params.get("view") === "games").at(-1)!.get("start")).toBe("2026-12-21"));
    const last = requests.filter(params => params.get("view") === "games").at(-1)!;
    expect([last.get("page"), last.get("position")]).toEqual(["1", "C"]);
    await waitFor(() => expect(screen.queryByText(/^Loading Dec 21/)).toBeNull());
    expect((await screen.findAllByRole("button", { name: /Sample Skater/ })).length).toBeGreaterThan(0);
  });
  it("ignores Next while other dates are loading", async () => {
    open();
    const wait = { timeout: 10_000 }; // A busy machine can need more than the usual second.
    for (const page of ["2", "3"]) { fireEvent.click(await screen.findByRole("button", { name: "Next" }, wait)); await screen.findByText(new RegExp(`page ${page} of`), {}, wait); }
    fireEvent.click(screen.getByRole("button", { name: "Yesterday" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull(), wait);
    expect((await screen.findAllByRole("button", { name: /Sample Skater/ }, wait)).length).toBeGreaterThan(0);
    expect(requests.filter(params => params.get("start") === "2026-12-21" && params.get("view") === "games").map(params => params.get("page"))).toEqual(["1"]);
  }, 40_000);
  it("keeps the page when the search box settles without a new search", async () => {
    open();
    fireEvent.change(await screen.findByLabelText("Player"), { target: { value: "a" } }); // One letter doesn't search.
    fireEvent.click(await screen.findByRole("button", { name: "Next" }, { timeout: 10_000 }));
    await new Promise(done => setTimeout(done, 450));
    expect(await screen.findByText(/page 2 of/, {}, { timeout: 10_000 })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Player"), { target: { value: "Sample" } });
    expect(await screen.findByText(/page 1 of/, {}, { timeout: 10_000 })).toBeTruthy();
  }, 40_000);
  it("keeps keyboard focus on Next at the last page", async () => {
    open();
    fireEvent.change(await screen.findByLabelText("Position"), { target: { value: "D" } });
    fireEvent.click(screen.getByRole("button", { name: "7 days" }));
    await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
    const button = () => screen.getByRole("button", { name: "Next" });
    for (let turn = 0; turn < 20 && (await screen.findByRole("button", { name: "Next" })).getAttribute("aria-disabled") !== "true"; turn++) { button().focus(); fireEvent.click(button()); await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull()); }
    expect(button().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button());
    const before = requests.length;
    fireEvent.click(button());
    expect(requests).toHaveLength(before);
  });
  it("says what is loading while the old numbers are still up, and when the numbers were made", async () => {
    open();
    await tile("Average miss (MAE)");
    expect((await screen.findAllByText("Numbers as of Dec 22, 12:00 PM ET.")).length).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "7 days" }));
    expect(screen.getAllByText("Loading Dec 15 to Dec 21. Still showing Nov 22 to Dec 21…").length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByText(/^Loading Dec 15/)).toBeNull());
  });
  it("says what FORGE's number means, and mentions the older meaning only for older dates", async () => {
    open();
    expect((await screen.findByText(/FORGE's number assumes the skater plays, and is 0 if he was reported out/)).textContent).not.toMatch(/Before Nov 13|allows for|too low/);
    expect((await tile("Lean (bias)")).textContent).not.toMatch(/Expect|sit-outs/);
    expect((await tile("FORGE vs. last-5 average")).textContent).toMatch(/We don't name a winner\.$/);
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-11-25" } });
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-11-05" } });
    expect(await screen.findByText(/Before Nov 13, FORGE could also lower the number/)).toBeTruthy();
  });
  it("names rows without a FORGE number and moved games, and counts them apart", async () => {
    open();
    expect((await tile("Graded player-games")).textContent).toMatch(/\d+ more dressed without a FORGE number/);
    expect((await tile("Projected, didn't dress")).textContent).toMatch(/never in the averages\. \d+ more were reported out before the save/);
    expect(screen.getByText(/player rows were saved for a game that was then moved or called off/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-12-03" } });
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-12-03" } });
    await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
    expect((await screen.findAllByText("Moved or called off", { selector: "td" })).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-12-06" } });
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-12-06" } });
    expect((await screen.findAllByText("No FORGE number", { selector: "td" })).length).toBeGreaterThan(0);
  });
  it("says how many rows are left out because the player can't be confirmed as a skater", async () => {
    open({ ...TABLES, players: TABLES.players.map((row, index) => index === 0 ? { ...row, position: "" } : row) });
    expect(await screen.findByText(/^\d+ player rows are left out because we can't confirm the player is a skater\.$/)).toBeTruthy();
  });
  it("shows on the coverage tile how many listed players have no position", async () => {
    const day = "2026-12-10", some = TABLES.forge_served_forecast_universe.find(row => row.player_class === "skater" && row.served_date === day)!.player_id;
    open({ ...TABLES, players: TABLES.players.map(row => row.id === some ? { ...row, position: null } : row) });
    await tile("Forecast coverage");
    fireEvent.change(screen.getByLabelText("From"), { target: { value: day } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: day } });
    expect(await screen.findByText(/eligible player-games had a FORGE projection\. 1 of them has no confirmed position and counts as not covered$/)).toBeTruthy();
  });
  it("explains a range that is too long and never requests it", async () => {
    open();
    await tile("Average miss (MAE)");
    const before = requests.length;
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-11-01" } });
    expect(screen.getByRole("alert").textContent).toBe("Choose 31 days or fewer.");
    expect(screen.getByLabelText("From").getAttribute("aria-invalid")).toBe("true");
    expect(requests).toHaveLength(before);
    fireEvent.click(screen.getByRole("button", { name: "7 days" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(await screen.findByText("Small sample.")).toBeTruthy();
  });
  it("retries a failed read, and says plainly when nothing was saved", async () => {
    down = view => view === "overview";
    const view = open({});
    expect((await screen.findByRole("alert")).textContent).toMatch(/didn't load/);
    down = () => false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect((await tile("Forecast coverage")).textContent).toMatch(/Unavailable.*no game dates in this range/);
    expect((await tile("Average miss (MAE)")).textContent).not.toMatch(/0\.00/);
    expect(await screen.findByText("No FORGE projections were saved for these dates.")).toBeTruthy();
    view.unmount();
  });
});

describe("season so far", () => {
  const wait = { timeout: 10_000 }, press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const enter = async (whole = seasonFixture(TABLES)) => { open(TABLES, whole); await screen.findByRole("button", { name: "Season so far" }, wait); press("Season so far"); return whole; };
  it("shows no button and nothing new while the database can't answer", async () => {
    open(TABLES, seasonFixture(TABLES, { installed: false }));
    await tile("Average miss (MAE)");
    expect(screen.queryByText(/season so far|season view/i)).toBeNull();
    expect(requests.some(params => params.get("view")!.startsWith("season"))).toBe(false);
  }, 40_000);
  it("gives the season headline with its real first date, the same words and no winner", async () => {
    await enter();
    // These made-up rows start on Nov 10, so that is the date it names.
    expect((await screen.findByText(/^Season so far:/, { selector: "strong" }, wait)).parentElement!.textContent).toBe("Season so far: Nov 10, 2026 to Dec 21, 2026. Tracking started Nov 10, and nothing before it is filled in.");
    expect((await tile("FORGE vs. last-5 average")).textContent).toMatch(/on the same [\d,]+ player-games\. We don't name a winner/);
    expect((await tile("Forecast coverage")).textContent).toMatch(/Unavailable.*the saved player lists aren't complete or can't be fully confirmed$/);
    expect(screen.getByText("Player rows we can't confirm as skaters are left out.")).toBeTruthy();
    // The season mixes both kinds of FORGE number, so both notes about mid-November belong here.
    expect(screen.getByText(/Before Nov 13, FORGE could also lower the number for a skater who was day-to-day, benched or hadn't played lately\./)).toBeTruthy();
    expect(screen.getByText(/Before mid-November we couldn't confirm some sit-outs, so those players show “No result recorded”\./)).toBeTruthy();
    expect((await tile("Graded player-games")).textContent).not.toMatch(/without a FORGE number/);
    expect((await tile("Results in")).textContent).toMatch(/168 waiting|\d+ waiting, \d+ with no result/);
    expect(screen.getByRole("note").textContent).toMatch(/^Goalie forecast accuracy metrics are temporarily unavailable/);
    expect(screen.queryByText("Accuracy by stat")).toBeNull();
    expect(screen.getByText(/For accuracy by stat, projected vs\. actual, the size of misses, partly captured dates and single games, choose 31 days or fewer\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Season so far" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "30 days" }).getAttribute("aria-pressed")).toBe("false");
    expect([(screen.getByLabelText("From") as HTMLInputElement).value, (screen.getByLabelText("To") as HTMLInputElement).value, screen.queryByRole("alert")]).toEqual(["2026-10-22", "2026-12-21", null]);
    expect(requests.filter(params => params.get("view")!.startsWith("season")).every(params => !params.has("class") && !params.has("start") && !params.has("end"))).toBe(true);
  }, 40_000);
  it("shows the same season coverage text for every position", async () => {
    const added = TABLES.players.find(row => /Skater 001/.test(row.fullName))!.id, texts: string[] = [];
    for (const position of ["C", "G", null]) {
      await enter(seasonFixture({ ...TABLES, players: TABLES.players.map(row => row.id === added ? { ...row, position } : row) }));
      await screen.findByText(/^Season so far:/, { selector: "strong" }, wait);
      texts.push((await tile("Forecast coverage")).textContent!, [...document.querySelectorAll("p")].map(node => node.textContent!).filter(text => /confirm|position|goalie/i.test(text)).join("|"));
      cleanup();
    }
    expect(new Set([texts[0], texts[2], texts[4]]).size).toBe(1);
    expect(new Set([texts[1], texts[3], texts[5]]).size).toBe(1);
  }, 40_000);
  it("lists season totals per player, keeps the filters and goes back to single games", async () => {
    await enter();
    fireEvent.change(await screen.findByLabelText("Position"), { target: { value: "D" } });
    const table = await screen.findByRole("region", { name: "Totals by player" }, wait);
    await waitFor(() => expect([...table.querySelectorAll("tbody th small")].map(item => item.textContent).every(text => text === "D")).toBe(true), wait);
    expect(screen.queryByRole("button", { name: "Per game" })).toBeNull();
    press("7 days");
    expect(await screen.findByRole("button", { name: "Per game" })).toBeTruthy();
    expect((screen.getByLabelText("Position") as HTMLSelectElement).value).toBe("D");
    expect((await screen.findAllByRole("button", { name: /Sample Skater/ }, wait)).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Season so far" }).getAttribute("aria-pressed")).toBe("false");
  }, 40_000);
  it("says that a team filter still counts a traded player's whole season", async () => {
    await enter();
    await screen.findByRole("region", { name: "Totals by player" }, wait);
    expect([screen.queryByText(/traded player's totals/), screen.getByText(/^The whole season\. To choose dates yourself, up to 31 days at a time$/) !== null]).toEqual([null, true]);
    fireEvent.change(screen.getByLabelText("Team"), { target: { value: "BOS" } });
    expect(await screen.findByText("A traded player's totals cover his whole season, not only his games for BOS.")).toBeTruthy();
    // A shorter range counts only the chosen team's games, so the sentence would be wrong there.
    press("30 days"); fireEvent.click(await screen.findByRole("button", { name: "Totals" }));
    await waitFor(() => expect(screen.queryByText(/traded player's totals/)).toBeNull());
  }, 40_000);
  it("goes back to the dates with one quiet line when the functions disappear", async () => {
    const whole = seasonFixture(TABLES); open(TABLES, whole);
    await screen.findByRole("button", { name: "Season so far" }, wait);
    whole.installed = false; press("Season so far");
    expect(await screen.findByText("The season view isn't available right now.", {}, wait)).toBeTruthy();
    expect([screen.queryByRole("button", { name: "Season so far" }), screen.queryByRole("alert"), screen.getByRole("button", { name: "30 days" }).getAttribute("aria-pressed")]).toEqual([null, null, "true"]);
    expect((await tile("Average miss (MAE)")).textContent).toMatch(/\d\.\d\d/);
    expect((screen.getByLabelText("From") as HTMLInputElement).value).toBe("2026-11-22");
  }, 40_000);
  it("offers a retry when the season read fails for another reason", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const whole = seasonFixture(TABLES); open(TABLES, whole);
    await screen.findByRole("button", { name: "Season so far" }, wait);
    whole.failing = true; press("Season so far");
    expect(await screen.findByText("The season numbers didn't load.", {}, wait)).toBeTruthy();
    whole.failing = false; fireEvent.click(screen.getAllByRole("button", { name: "Try again" })[0]);
    expect(await screen.findByText(/^Season so far:/, { selector: "strong" }, wait)).toBeTruthy();
  }, 40_000);
});
