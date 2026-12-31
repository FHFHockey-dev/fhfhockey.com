// The real page on the real readers, with made-up skaters: every part stays on one edition
// while a publication lands during the load, and in a tab left open past one.
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { completeRankingMarkers, type FakeDb } from "lib/rankings/__acceptance__/fakeSupabase";

const db = vi.hoisted(() => ({ tables: {}, calls: [] }) as FakeDb);
const router = vi.hoisted(() => ({ query: {} as Record<string, string>, listeners: new Set<() => void>() }));
const beforeRead = vi.hoisted(() => ({ run: null as null | ((name: string) => void) }));
vi.mock("lib/supabase/server", async () => {
  const real = (await import("lib/rankings/__acceptance__/fakeSupabase")).createFakeSupabase(db);
  return { default: {
    from: (table: string) => { beforeRead.run?.(table); return real.from(table); },
    rpc: (name: string, args: never) => { beforeRead.run?.("rpc:" + name); return real.rpc(name, args); },
  } };
});
vi.mock("hooks/useCurrentSeason", () => ({
  useCurrentSeasonQuery: () => ({ data: { seasonId: 20262027 }, isError: false, isSuccess: true, isFetching: false, refetch: vi.fn() }),
}));
vi.mock("next/head", () => ({ default: () => null }));
vi.mock("next/router", () => ({
  useRouter: () => {
    const query = React.useSyncExternalStore(
      (listener) => { router.listeners.add(listener); return () => router.listeners.delete(listener); }, () => router.query);
    return { pathname: "/rankings", query, isReady: true, replace: async (to: { query: Record<string, string> }) => {
      router.query = to.query; router.listeners.forEach((listener) => listener());
    } };
  },
}));

import { buildContextualRankingComparisonSurface } from "lib/rankings/comparison";
import { clearEntityMetricRankingReaderCachesForTests } from "lib/rankings/entityMetricRankingReader";
import { getDefaultMatrixMetricColumns } from "lib/rankings/matrixMetricRegistry";
import { buildPlayerMatrixSurface, clearPlayerMatrixSurfaceCachesForTests, parsePlayerMatrixRequest } from "lib/rankings/playerMatrix";
import { buildContextualRankingSnapshotSurface } from "lib/rankings/snapshot";
import RankingsPage from "../../pages/rankings";

const SEASON = 20262027, OLD = "2026-12-20", NEW = "2026-12-21", T0 = Date.parse("2026-12-22T13:46:30.000Z");
const IDS = Array.from({ length: 24 }, (_, index) => index + 1);
const METRICS = getDefaultMatrixMetricColumns({ strength: "5v5" }).map((column) => column.metricKey as string);
// OLD ranks skater 1 first; NEW reverses the order, so a rank names its edition.
const value = (id: number, date: string) => (date === NEW ? id : 100 - id);
const add = (date: string, marked = true) => {
  db.tables.entity_metric_rankings.push(...METRICS.flatMap((metric_key) => IDS.map((id) => ({
    entity_type: "skater", season_id: SEASON, snapshot_date: date, window_type: "season", window_size: 0, strength_state: "5v5",
    metric_key, peer_group_type: "all_skaters", peer_group_key: "all", entity_id: id, team_id: 22, position_group: id % 2 ? "forward" : "defense",
    deployment_bucket: "L1", raw_value: value(id, date), raw_rank: null, percentile: null, qualified_peer_count: null, minimum_sample_met: true,
    sample_confidence: "high", games_played: 30, toi_seconds: 30_000, tags: [], explanation_items: [], updated_at: date + "T12:00:00Z" }))));
  db.tables.skater_composite_ratings.push(...IDS.map((id) => ({
    player_id: id, season_id: SEASON, snapshot_date: date, window_type: "season", window_size: 0, strength_state: "5v5",
    peer_group_type: "all_skaters", peer_group_key: "all_skaters", mcm_score: value(id, date), beast_tier: null,
    offense_rating_overall: value(id, date), defense_rating_overall: value(id, date), results_luck_index: 0,
    updated_at: date + "T12:00:00Z", methodology_version: "test" })));
  if (marked) db.tables.ranking_publications.push(...completeRankingMarkers(SEASON, date, IDS.length));
};
const freshServer = () => {
  clearPlayerMatrixSurfaceCachesForTests(); clearEntityMetricRankingReaderCachesForTests();
};
// What rollback_ranking_pair does: all five markers of the date go back to "writing".
const withdraw = (date: string) => {
  db.tables.ranking_publications = db.tables.ranking_publications.map((marker) =>
    marker.snapshot_date === date ? { ...marker, status: "writing", completed_at: null } : marker);
};
type Answer = { part: string; url: string; edition?: string; dates: string[] };
let answers: Answer[] = [], beforeAnswer: ((part: string, url: string) => void) | null = null, hold: Record<string, Promise<void>> = {};
const fetchPage = async (url: string) => {
  const { pathname, searchParams } = new URL(url, "https://fhfh.test");
  const part = pathname.split("/").at(-1)!; const query = Object.fromEntries(searchParams);
  if (!["matrix", "comparison", "snapshot"].includes(part)) return { ok: false, json: async () => ({ error: "not in this test" }) };
  beforeAnswer?.(part, url);
  let body;
  try {
    body = part === "matrix" ? await buildPlayerMatrixSurface(parsePlayerMatrixRequest(query))
      : part === "comparison" ? await buildContextualRankingComparisonSurface(query) : await buildContextualRankingSnapshotSurface(query);
  } catch { return { ok: false, json: async () => ({ success: false, message: `Failed to build the ${part}.`, error: "CONTEXTUAL_RANKINGS_UNAVAILABLE" }) }; }
  await hold[part];
  answers.push({ part, url, edition: "meta" in body ? body.meta.editionDate : body.source?.editionDate,
    dates: [...new Set([...JSON.stringify(body).matchAll(/"snapshotDate":"([^"]+)"/g)].map((match) => match[1]))] });
  return { ok: true, json: async () => structuredClone(body) };
};
const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
let cache: Map<string, never>;
const open = async () => {
  cache = new Map<string, never>(); render(<SWRConfig value={{ provider: () => cache, shouldRetryOnError: false }}><RankingsPage /></SWRConfig>); await settle();
};
const names = () => screen.getAllByRole("button", { name: /^Select Skater / }).map((button) => Number(button.getAttribute("aria-label")!.match(/\d+/)![0]));
const newestAnswer = (part: string) => answers.filter((answer) => answer.part === part).at(-1);
// The header date, and the answer behind each visible part.
const shows = (date: string) => {
  expect(screen.getByText("Dataset snapshot").parentElement!.textContent).toContain(date === OLD ? "Dec 20, 2026" : "Dec 21, 2026");
  expect(["matrix", "comparison", "snapshot"].map((part) => newestAnswer(part)?.edition)).toEqual([date, date, date]);
};
const go = async (patch: Record<string, string>) => {
  answers = []; await act(async () => { router.query = { ...router.query, ...patch }; router.listeners.forEach((listener) => listener()); }); await settle();
};
const notice = () => screen.queryByText(/New rankings are available/);

beforeEach(() => {
  vi.useFakeTimers({ now: T0, toFake: ["Date"] });
  vi.stubGlobal("fetch", vi.fn(fetchPage));
  db.calls = []; answers = []; beforeAnswer = null; hold = {}; beforeRead.run = null;
  db.tables = { entity_metric_rankings: [], skater_composite_ratings: [], ranking_publications: [], rolling_player_game_metrics: [],
    rolling_player_metric_support_payloads: [], games: [], teams: [{ id: 22, abbreviation: "EDM", name: "Edmonton Oilers" }],
    players: IDS.map((id) => ({ id, fullName: `Skater ${id}`, position: "C", team_id: 22, image_url: null })) };
  add(OLD); freshServer();
  router.query = { season: String(SEASON), selected_player: "1", density: "detailed" };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("a publication during the page load", () => {
  it.each(["matrix", "snapshot", "comparison"])("lands just before the %s is read, on another server, after the others answered", async (last) => {
    const parts = ["matrix", "snapshot", "comparison"];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes(`/${last}?`) && !answers.some((answer) => answer.edition === NEW)) {
        await waitFor(() => expect(parts.filter((part) => part !== last).every((part) => newestAnswer(part))).toBe(true));
        freshServer(); if (!db.tables.ranking_publications.some((marker) => marker.snapshot_date === NEW)) add(NEW);
      }
      return fetchPage(url);
    }));
    await open(); await waitFor(() => expect(newestAnswer(last)?.edition).toBe(OLD)); await settle();
    // The late part was first answered from NEW, then asked again for the page's edition.
    expect(answers.filter((answer) => answer.part === last).map((answer) => answer.edition)).toEqual(expect.arrayContaining([NEW, OLD]));
    shows(OLD); expect(names().slice(0, 2)).toEqual([1, 2]);
  });
  it("lands between the Matrix and Comparison, on another server", async () => {
    beforeAnswer = (part) => { if (part === "comparison") { freshServer(); if (!db.tables.ranking_publications.some((m) => m.snapshot_date === NEW)) add(NEW); } };
    router.query = { season: String(SEASON), density: "detailed" }; // no selected skater: Comparison waits for the Matrix
    await open();
    expect(answers.map((answer) => [answer.part, answer.edition])).toEqual([["matrix", OLD], ["comparison", OLD]]);
    expect(newestAnswer("comparison")!.url).toContain("as_of_date=" + OLD);
  });
});

describe("a tab left open past a publication", () => {
  it("stays on its edition through paging, filters and selection, then moves whole when asked", async () => {
    await open(); shows(OLD); expect(notice()).toBeNull();
    const first = names();
    vi.setSystemTime(T0 + 86_400_000); add(NEW); beforeAnswer = () => freshServer();
    expect(notice()).toBeNull(); // nothing is asked for until the visitor acts

    await go({ page: "2" }); const second = names(); await go({ page: "3" }); const third = names();
    expect([...first, ...second, ...third]).toEqual(IDS);
    expect(notice()!.textContent).toBe("New rankings are available for Dec 21, 2026. This page still shows Dec 20, 2026.");
    for (const patch of [{ page: "1", selected_player: "2" }, { position: "F", selected_player: "3" }, { position: "all", sort_metric: "offense_rating" },
      { sort_direction: "asc", team: "" }] as Record<string, string>[]) { await go(patch); shows(OLD); }
    await go({ sort_direction: "desc", sort_metric: "points_per_60" }); expect(names()[0]).toBe(1);

    answers = []; fireEvent.click(screen.getByRole("button", { name: "Show new rankings" })); await settle(); await settle();
    shows(NEW); expect(answers.every((answer) => answer.edition === NEW)).toBe(true);
    expect(names()[0]).toBe(24); expect(notice()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Skater Rankings" }));
    await go({ page: "2" }); expect(names()[0]).toBe(14); expect(newestAnswer("matrix")!.edition).toBe(NEW);
  });
  it("shows the new edition everywhere after a browser refresh", async () => {
    await open(); add(NEW); vi.setSystemTime(T0 + 60_000); cleanup(); answers = []; await open(); shows(NEW); expect(notice()).toBeNull();
  });
  it("never shows old and new parts together while it moves", async () => {
    await open(); add(NEW); vi.setSystemTime(T0 + 60_000); await go({ page: "2" });
    let release!: () => void; hold.matrix = new Promise((resolve) => { release = resolve; }); answers = [];
    fireEvent.click(screen.getByRole("button", { name: "Show new rankings" })); await settle();
    expect(screen.queryAllByRole("button", { name: /^Select Skater / })).toHaveLength(0);
    expect(answers.length).toBeGreaterThan(0); expect(answers.every((answer) => answer.edition === NEW)).toBe(true);
    release(); await settle(); await settle(); shows(NEW);
  });
  it("moves the whole page and says so when its edition is withdrawn", async () => {
    add(NEW); await open(); shows(NEW);
    vi.setSystemTime(T0 + 60_000); db.tables.ranking_publications.at(-1)!.status = "writing"; beforeAnswer = () => freshServer();
    await go({ page: "2" }); await settle();
    shows(OLD); expect(names()[0]).toBe(11);
    expect(screen.getByText("The Dec 21, 2026 rankings are no longer available, so the whole page was reloaded.")).toBeTruthy();
  });
});

describe("an edition withdrawn while the server builds an answer", () => {
  const setUp = () => { cleanup(); answers = []; db.tables.entity_metric_rankings = []; db.tables.skater_composite_ratings = [];
    db.tables.ranking_publications = []; add(OLD); add(NEW); freshServer(); vi.setSystemTime(T0); };
  // Every answer holds one edition, and the visible parts are all the same one.
  const isWhole = () => {
    expect(answers.every((answer) => answer.dates.length === 1 && answer.dates[0] === answer.edition)).toBe(true);
    const date = newestAnswer("matrix")!.edition!; shows(date); return date;
  };
  it("shows one whole edition wherever it lands in the first load", async () => {
    const landing = async (at_read: number) => {
      setUp(); router.query = { season: String(SEASON), selected_player: "1", density: "detailed" }; let reads = 0;
      beforeRead.run = () => { if (reads++ === at_read) { withdraw(NEW); vi.setSystemTime(T0 + 31_000); } };
      await open(); await settle(); beforeRead.run = null; return reads;
    };
    const reads = await landing(Number.MAX_SAFE_INTEGER); expect(isWhole()).toBe(NEW); expect(reads).toBeGreaterThan(20);
    const shown = new Set<string>();
    // Every read passes too; the single-build test covers each one, so this takes every fifth.
    for (let read = 0; read < reads; read += 5) {
      await landing(read); const date = isWhole(); shown.add(date);
      expect(names()[0]).toBe(date === NEW ? 24 : 1);
    }
    expect([...shown].sort()).toEqual([OLD, NEW]);
  }, 60_000);
  it("moves an open page whole, with the notice, when it lands during page 2", async () => {
    setUp(); await open(); shows(NEW); vi.setSystemTime(T0 + 60_000); freshServer();
    beforeRead.run = (name) => { if (name.startsWith("rpc:")) withdraw(NEW); };
    await go({ page: "2" }); await settle(); expect(isWhole()).toBe(OLD); expect(names()[0]).toBe(11);
    expect(screen.getByText("The Dec 21, 2026 rankings are no longer available, so the whole page was reloaded.")).toBeTruthy();
  });
  it("shows an error and no rankings when the edition changes twice, then recovers whole on Retry", async () => {
    setUp(); add("2026-12-19"); await open(); shows(NEW); vi.setSystemTime(T0 + 60_000); freshServer(); answers = [];
    const left = [NEW, OLD]; // each attempt finds its edition gone
    beforeRead.run = (name) => { const date = name.startsWith("rpc:") ? left.shift() : undefined; if (date) withdraw(date); };
    await go({ page: "2" });
    expect(left).toEqual([]); expect(screen.getAllByText("Failed to build the matrix.").length).toBeGreaterThan(0);
    expect(screen.queryAllByRole("button", { name: /^Select Skater / })).toHaveLength(0); expect(answers).toEqual([]);
    expect(document.body.textContent).not.toMatch(/Dec (19|20), 2026/); // nothing from a later edition beside what is left
    freshServer(); fireEvent.click(screen.getByRole("button", { name: "Retry Rankings" })); await settle(); await settle();
    expect(names()).toHaveLength(10);
    for (const part of ["matrix", "snapshot", "comparison"]) expect(newestAnswer(part)!.dates).toEqual(["2026-12-19"]);
    expect(screen.getByText("Dataset snapshot").parentElement!.textContent).toContain("Dec 19, 2026");
    expect(screen.getByText(/rankings are no longer available, so the whole page was reloaded/)).toBeTruthy();
  });
});

it("asks seasons without markers exactly as before", async () => {
  db.tables.ranking_publications = []; await open(); await go({ page: "2" });
  expect(vi.mocked(fetch).mock.calls.every(([url]) => !/as_of_date|#/.test(String(url)))).toBe(true);
  expect(names()[0]).toBe(11);
});

describe("backlog55 R2 real Off column selection with the observed ranked-value gaps", () => {
  it("sorts by Offense Rating in the real page and gives Comparison a plain group sentence", async()=>{
    expect(METRICS).toHaveLength(21);
    // Invented analog of REC's counts-only live gap: SAX has no raw value
    // and nine in ten composite inputs are missing. Leave other stats valid.
    for (const row of db.tables.entity_metric_rankings) {
      if (row.position_group === "defense") row.deployment_bucket = "P1";
      if (row.metric_key === "sax_percentage" && Number(row.entity_id)%10) row.raw_value=null;
    }
    for (const row of db.tables.skater_composite_ratings) {
      if (Number(row.player_id)%10) row.offense_rating_overall=null;
    }
    freshServer();
    await open();
    const off=screen.getByRole("button",{name:/^Off$/});
    expect(off).toBeTruthy();
    await act(async()=>{fireEvent.click(off);}); await settle(); await settle();
    expect(new URL(newestAnswer("comparison")!.url,"https://fhfh.test").searchParams.get("sort_metric")).toBe("offense_rating");
    const cmp=within(screen.getByRole("complementary",{name:"Comparison context"}));
    expect(cmp.getByText("Each skater is ranked against all skaters.",{exact:true})).toBeTruthy();
    expect(cmp.queryByText(/for some values the group isn't known/)).toBeNull();
    expect(screen.getByRole("complementary",{name:"Player snapshot"})).toBeTruthy();
  });
});
