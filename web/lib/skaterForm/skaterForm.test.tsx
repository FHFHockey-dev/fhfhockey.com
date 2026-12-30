import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SkaterForm from "../../components/SkaterForm/SkaterForm";
import { isNoindexPath } from "../seo";
import { ACTUAL_COLUMNS, NIGHTLY_JOB, type ActualStat, type ReadReceipt } from "../buyLowSellHigh/lastFiveActual";
import { shadeOf, skaterForm, type Change, type Comparison } from "./skaterForm";
import { FORM_COLUMNS, readSkaterForm } from "./skaterForm.server";

afterEach(() => { cleanup(); vi.unstubAllEnvs(); });
const SEASON = 20262027, ID = 9001234, player = { id: ID, name: "Invented Skater", position: "C" as const };
const day = (n: number) => new Date(Date.parse("2026-10-08") + n * 2 * 86_400_000).toISOString().slice(0, 10);
type Over = Record<string, unknown>;
/** Game n of an invented season; numbers repeat in a pattern so every average is known. */
const row = (n: number, over: Over = {}) => ({ date: day(n), season_id: SEASON, games_played: 1, team_abbrev: "DET", opponent_team_abbrev: "TOR", goals: 0, assists: n % 2, points: n % 2, pp_points: 0,
  shots: 2 + (n % 3), hits: 1, blocked_shots: n % 2, toi_per_game: 1080 + 60 * (n % 3), ...over });
const season = (n: number, last: Over = {}, all: Over = {}) => Array.from({ length: n }, (_, i) => row(i, i >= n - 5 ? { ...all, ...last } : all));
const receipts: ReadReceipt[] = Array.from({ length: 60 }, (_, n) => ({ job_name: NIGHTLY_JOB, run_time: new Date(Date.parse(day(n)) + 86_400_000 + 27_060_000).toISOString(), status: "success", url: null, season: null, startDate: null, endDate: null, datesProcessed: [day(n)], failedDates: [] }));
const form = (rows: Over[]) => skaterForm(player, rows, receipts, SEASON);
const compared = (rows: Over[]): Comparison => { const f = form(rows); if (f.status !== "available" || !f.comparison) throw new Error("expected a comparison"); return f.comparison; };
const of = (c: Comparison, stat: ActualStat): Change => c.changes.find(x => x.stat === stat)!;

describe("what is compared", () => {
  it("sets the last five beside this season's earlier games, and keeps the two apart", () => {
    const c = compared(season(21, { shots: 6 }));
    expect(c.earlierGames).toBe(16);
    expect(of(c, "shots")).toMatchObject({ recent: 6, from: 16 });
    expect(of(c, "shots").earlier).toBe(2.9); // (2 * 6 + 3 * 5 + 4 * 5) / 16: the sixes are not in here
    expect(of(c, "shots").change).toBe(3.1); // adds up as shown
    expect(c.changes.map(x => x.stat)).toEqual(Object.keys(ACTUAL_COLUMNS));
  });
  it("starts at ten earlier games", () => {
    const f = (n: number) => { const x = form(season(n)); return x.status === "available" && x.comparison !== null; };
    expect([4, 5, 14, 15].map(f)).toEqual([false, false, false, true]);
  });
  it("takes no game of another season, no playoff-style extra and no missed game", () => {
    const c = compared([...season(15), row(-60, { season_id: 20252026, shots: 99 }), row(-3, { games_played: 0, shots: 99 })]);
    expect(c.earlierGames).toBe(10); expect(of(c, "shots").earlier).toBeLessThan(5);
  });
  it("leaves a missing number out, says from how many games, and never calls it 0", () => {
    const rows = season(21); rows[3] = row(3, { hits: null });
    expect(of(compared(rows), "hits")).toMatchObject({ earlier: 1, recent: 1, from: 15 });
    rows[18] = row(18, { blocked_shots: null });
    expect(of(compared(rows), "blocks")).toMatchObject({ recent: null, change: null, shade: null });
    const few = season(16); few[2] = row(2, { goals: null }); few[4] = row(4, { goals: undefined }); // nine known earlier games
    expect(of(compared(few), "goals")).toMatchObject({ earlier: null, change: null, shade: null, from: 9 });
  });
});

describe("the color", () => {
  const usual = (values: number[]) => { const m = values.reduce((a, b) => a + b, 0) / values.length, v = values.reduce((a, b) => a + (b - m) ** 2, 0) / (values.length - 1); return Math.sqrt(v * (1 / 5 + 1 / values.length)); };
  const times = [1000, 1100, 1200, 1000, 1100, 1200, 1000, 1100, 1200, 1100], mean = 1100, swing = usual(times);
  it.each([[2.5, "top"], [2.49, "above"], [1.5, "above"], [1.49, null], [0, null], [-1.49, null], [-1.5, "below"], [-2.49, "below"], [-2.5, "bottom"]])("is set by usual swings: %s is %s", (size, shade) => {
    expect(shadeOf(times, mean + (size as number) * swing + (size as number) * 1e-9, "seconds")).toBe(shade);
  });
  it("needs a bigger change from a skater whose games differ more", () => {
    const calm = [1090, 1100, 1110, 1090, 1100, 1110, 1090, 1100, 1110, 1100];
    expect(shadeOf(calm, 1130, "seconds")).toBe("top"); expect(shadeOf(times, 1130, "seconds")).toBeNull();
  });
  it("never takes a count's spread smaller than chance alone, so one goal after a run of ones is not a color", () => {
    expect(shadeOf([1, 1, 1, 1, 1, 1, 1, 1, 1, 1], 1.4, "hits")).toBeNull();
    expect(shadeOf([1, 1, 1, 1, 1, 1, 1, 1, 1, 1], 3, "hits")).toBe("top");
  });
  it("gives none when the skater never had that number before", () => {
    expect(shadeOf([0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, "goals")).toBeNull();
    expect(shadeOf([1100, 1100, 1100, 1100, 1100, 1100, 1100, 1100, 1100, 1100], 1200, "seconds")).toBeNull();
  });
  it("gives none to a change that shows as 0.0", () => {
    const rows = season(65, { toi_per_game: 1100.3 }, { toi_per_game: 1100 }); rows[0] = row(0, { toi_per_game: 1100.1 });
    expect(of(compared(rows), "seconds")).toMatchObject({ change: 0, shade: null });
  });
  it("uses the Game Grid's four shades and names, not a scale of its own", () => {
    const css = readFileSync(join(__dirname, "../../components/SkaterForm/SkaterForm.module.scss"), "utf8"), grid = readFileSync(join(__dirname, "../../components/GameGrid/TeamDetails.module.scss"), "utf8"), shades = readFileSync(join(__dirname, "../../components/GameGrid/_shades.scss"), "utf8");
    for (const f of [css, grid]) expect(f).toContain('@use "components/GameGrid/shades"');
    for (const color of ["#00ff99", "#104434", "#ffdc4d", "#423a1f", "#ffa04d", "#49301f", "#ff7f9b", "#482631"]) { expect(shades).toContain(color); expect(css).not.toContain(color); }
    for (const f of [css, grid]) expect(f).toContain("@each $level, $color, $base in shades.$levels {");
  });
});

describe("the reader", () => {
  const fake = (answers: Record<string, unknown>) => { const calls: [string, string, unknown[]][] = [];
    return { calls, from: (t: string) => { const q: any = new Proxy({}, { get: (_x, n: string) => n === "then" ? (done: (v: unknown) => void) => done(answers[t]) : (...a: unknown[]) => { calls.push([t, n, a]); return q; } }); return q; } }; };
  const who = { data: { id: ID, fullName: "Invented Skater", position: "C" }, error: null }, games = { data: season(20).reverse(), error: null }, audit = { data: receipts, error: null };
  it("makes three bounded reads of our own tables, this season only", async () => {
    const db = fake({ players: who, wgo_skater_stats: games, cron_job_audit: audit }), f = await readSkaterForm(ID, db);
    expect(f).toMatchObject({ status: "available", player: { name: "Invented Skater", position: "C" }, team: "DET", comparison: { earlierGames: 15 } });
    expect(new Set(db.calls.map(c => c[0]))).toEqual(new Set(["players", "wgo_skater_stats", "cron_job_audit"]));
    expect(db.calls).toContainEqual(["wgo_skater_stats", "select", [FORM_COLUMNS]]); expect(db.calls).toContainEqual(["wgo_skater_stats", "eq", ["season_id", SEASON]]); expect(db.calls).toContainEqual(["wgo_skater_stats", "limit", [100]]);
    expect(db.calls).toContainEqual(["cron_job_audit", "gte", ["run_time", day(15)]]);
  });
  it("tells an unknown skater, a goalie, a failed read and no games apart", async () => {
    expect(await readSkaterForm(ID, fake({ players: { data: null, error: null } }))).toBeNull();
    expect(await readSkaterForm(ID, fake({ players: { data: { ...who.data, position: "G" }, error: null } }))).toMatchObject({ status: "goalie" });
    expect(await readSkaterForm(ID, fake({ players: { data: null, error: { message: "no" } } }))).toMatchObject({ status: "unavailable", player: null });
    expect(await readSkaterForm(ID, fake({ players: who, wgo_skater_stats: { data: null, error: { message: "no" } } }))).toMatchObject({ status: "unavailable", player });
    expect(await readSkaterForm(ID, fake({ players: who, wgo_skater_stats: { data: [], error: null } }))).toMatchObject({ status: "available", comparison: null, team: null, lastFive: { games: [] } });
  });
});

describe("what a visitor sees", () => {
  const show = (rows: Over[]) => { render(<SkaterForm form={form(rows)} />); return within(screen.getByRole("article", { name: "Invented Skater" })); };
  const line = (v: ReturnType<typeof show>, name: string) => within(v.getByRole("rowheader", { name: new RegExp(`^${name}`) }).closest("tr")!);
  it("shows sign and number, and says the shade in words", () => {
    const v = show(season(21, { shots: 8, toi_per_game: 1140 }));
    const shots = line(v, "Shots on goal"); expect(shots.getByText("+5.1").closest("td")!.getAttribute("data-shade")).toBe("top"); expect(shots.getByText("much higher")).toBeTruthy();
    const hits = line(v, "Hits"); expect(hits.getByText("0.0").closest("td")!.getAttribute("data-shade")).toBeNull();
    expect(v.getByText(/^More shots on goal \(\+5\.1\)\.$/)).toBeTruthy(); expect(v.getByText("Center · DET")).toBeTruthy(); expect(v.getByText("16 earlier games")).toBeTruthy();
    expect(v.getByText("Shaded when a change is at least one and a half times this skater’s usual five-game swing this season. About one number in eight is shaded just by chance.")).toBeTruthy();
  });
  it("puts a drop in its own sentence, with a real minus", () => {
    const v = show(season(31, { shots: 0, toi_per_game: 1400 })); expect(v.getByText(/^More ice time \(\+4:2\d\)\. Fewer shots on goal \(−\d\.\d\)\.$/)).toBeTruthy(); expect(line(v, "Shots on goal").getByText("much lower")).toBeTruthy();
  });
  it("says so when nothing stands out", () => { expect(show(season(21)).getByText("Nothing stands out from this skater’s usual five-game swings.")).toBeTruthy(); });
  it("shows the games but no comparison when it is too early, and no games as none", () => {
    const early = show(season(8)); expect(early.getByText("Too early to compare. A comparison needs the last five games and ten earlier ones this season.")).toBeTruthy(); expect(early.queryByText(/usual five-game/)).toBeNull(); expect(early.getAllByText(/^Read on /)).toHaveLength(5); cleanup();
    const none = show([]); expect(none.getByText("No games played this season.")).toBeTruthy(); expect(none.queryByText(/These games/)).toBeNull(); // no sentence about games that aren't there
  });
  it("shows a missing number as missing, in both tables", () => {
    const rows = season(21); rows[19] = row(19, { hits: null }); rows[2] = row(2, { goals: null }); const v = show(rows);
    expect(line(v, "Hits").getAllByText("Unavailable")).toHaveLength(2); expect(line(v, "Goals").getByText("from 15 games")).toBeTruthy(); expect(v.getAllByText("Unavailable").length).toBeGreaterThan(3);
  });
  it("covers skaters only, and tells a failed read apart", () => {
    render(<SkaterForm form={{ status: "goalie", player: { ...player, position: "G" } }} />); expect(screen.getByText("Skater Form covers skaters only.")).toBeTruthy(); cleanup();
    render(<SkaterForm form={{ status: "unavailable", player }} />); expect(screen.getByText("Game data is unavailable right now.")).toBeTruthy();
  });
  it("has no word of advice, prediction or BLSH, and none that suggests later NHL corrections are in", () => {
    for (const rows of [season(21, { shots: 8 }), season(21, { shots: 0 }), season(8), []]) { show(rows); expect(document.body.textContent).not.toMatch(/\b(buy|sell|due|hot|cold|lucky?|unlucky|scores?|forecasts?|predict\w*|expect\w*|rebound\w*|regress\w*|BLSH|track record)\b/i); expect(document.body.textContent).not.toMatch(/correct|updated|up to date|latest|current|final|official|live\b/i); cleanup(); }
  });
});

describe("the page", () => {
  const ask = (page: typeof import("../../pages/skater-form/[[...player]]")) => async (player?: string[]): Promise<any> => { let kept: unknown; const answer = await page.getServerSideProps({ params: { player }, res: { setHeader: (name: string, value: unknown) => { if (name === "Cache-Control") kept = value; } } } as any); return { ...answer, kept }; };
  const load = async () => { vi.resetModules(); const read = vi.fn(async (id: number) => id === ID ? form(season(21)) : id === 9009999 ? { status: "unavailable" as const, player: null } : null);
    vi.doMock("lib/skaterForm/skaterForm.server", () => ({ readSkaterForm: read })); return { read, page: await import("../../pages/skater-form/[[...player]]") }; };
  it("reads only for a well-formed skater number", async () => {
    const { read, page } = await load(), get = ask(page);
    expect(await get()).toMatchObject({ props: { form: null } }); for (const bad of [["x"], ["0900123"], ["9001234", "2"], ["1"], ["90012345"]]) expect(await get(bad)).toMatchObject({ notFound: true }); expect(read).not.toHaveBeenCalled();
    expect(await get([String(ID)])).toMatchObject({ props: { form: { status: "available" } } }); expect(await get(["9000001"])).toMatchObject({ notFound: true }); expect(await get(["9009999"])).toMatchObject({ props: { form: { status: "unavailable" } } }); expect(read).toHaveBeenCalledTimes(3);
    const { kept: _, ...answer } = await get([String(ID)]); expect(JSON.parse(JSON.stringify(answer))).toEqual(answer); // Next refuses undefined
  });
  it("keeps an answer for an hour and never serves an older one, a failed read for a minute", async () => {
    const { page } = await load(), get = ask(page), hour = "public, s-maxage=3600";
    for (const [player, kept] of [[undefined, hour], [["x"], hour], [[String(ID)], hour], [["9000001"], hour], [["9009999"], "public, s-maxage=60"]] as const) expect([player, (await get(player && [...player])).kept]).toEqual([player, kept]);
    expect(page).not.toHaveProperty("getStaticProps"); // that way an old page is shown first, however old, and refreshed only after it
  });
  it("is open to search engines through its entry page only, and leaves both old pages closed", async () => {
    const web = join(__dirname, "../.."), text = (f: string) => readFileSync(join(web, f), "utf8");
    expect(text("pages/skater-form/[[...player]].tsx")).not.toMatch(/noindex|nofollow/); expect(isNoindexPath("/skater-form/9001234")).toBe(false); expect(text("pages/server-sitemap.xml.ts")).not.toContain("skater-form");
    for (const f of ["trade", "preview"]) expect(text(`pages/buy-low-sell-high/${f}.tsx`)).toContain('if (process.env.NODE_ENV === "production") return { notFound: true };');
  });
  it("takes nothing from the score, the lists, the capture or a forecast", () => {
    for (const f of ["lib/skaterForm/skaterForm.ts", "lib/skaterForm/skaterForm.server.ts", "components/SkaterForm/SkaterForm.tsx", "pages/skater-form/[[...player]].tsx"])
      expect([f, /supportGap|productionReference|displayProfile|opportunity|researchSnapshot|reviewedFiveGame|nativeCapture|forge|projection/i.test(readFileSync(join(__dirname, "../..", f), "utf8"))]).toEqual([f, false]);
  });
});
