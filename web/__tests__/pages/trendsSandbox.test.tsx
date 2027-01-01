import { readFileSync } from "node:fs";
import { compileString } from "sass";
import sandboxStyles from "../../pages/trends/sandbox.module.scss";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";

const { router, routerMode, supabaseFromMock } = vi.hoisted(() => ({
  router: { isReady: true, pathname: "/trendsSandbox", query: {} as Record<string, string>, replace: vi.fn() },
  // Next returns a new router object after router.replace; "fresh" mimics that.
  routerMode: { fresh: false },
  supabaseFromMock: vi.fn(),
}));

vi.mock("next/router", () => ({ useRouter: () => (routerMode.fresh ? { ...router } : router) }));
vi.mock("lib/supabase/client", () => ({ default: { from: supabaseFromMock } }));

import TrendsSandboxPage from "../../pages/trendsSandbox";
import type { SandboxScoreRow } from "lib/sustainability/entitySurface";

const legacyRow: SandboxScoreRow = {
  entityType: "skater", entityId: 1, entityName: "Test Skater", entitySubtitle: null,
  teamId: null, playerId: 1, snapshotDate: "2026-10-19", seasonId: 20262027,
  metricScope: "overall", windowCode: "l5", baselineValue: null, recentValue: null,
  expectedValue: null, zScore: null, rawScore: 1.2, score: 70, expectationState: "unavailable",
  components: {}, provenance: { score_semantics: "process_support_index" }, computedAt: null,
};

function mockScoreResponse(row: SandboxScoreRow, rows: SandboxScoreRow[] = [row]) {
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input, "http://localhost");
    const common = { success: true, snapshotDate: row.snapshotDate, windowCode: "l5" };
    let body: Record<string, unknown>;
    if (url.pathname === "/api/v1/sustainability/entity-scores") {
      body = { ...common, totalRows: rows.length, rows, selectedRow: row };
    } else if (url.pathname === "/api/v1/sustainability/entity-bands") {
      body = { ...common, currentRows: [], historyRows: [] };
    } else if (url.pathname === "/api/v1/sustainability/entity-history") {
      body = { ...common, rows: [] };
    } else if (url.pathname === "/api/v1/sustainability/entity-options") {
      body = { success: true, options: [] };
    } else {
      throw new Error(`Unexpected test request: ${input}`);
    }
    return { ok: true, json: async () => body };
  }));
}

describe("sandbox expectation presentation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    router.query = { entityType: "skater", entityId: "1", date: "2026-10-19" };
    supabaseFromMock.mockImplementation((table: string) => {
      if (!["players", "wgo_skater_stats", "nst_gamelog_as_counts", "nst_gamelog_as_counts_oi"].includes(table)) {
        throw new Error(`Unexpected test table: ${table}`);
      }
      const query: any = {
        select: () => query, eq: () => query, gt: () => query, gte: () => query,
        lt: () => query, order: () => query,
        maybeSingle: async () => ({ data: { id: 1, fullName: "Test Skater" }, error: null }),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
      };
      return query;
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    routerMode.fresh = false;
  });

  it("keeps a deep-linked skater after the URL sync replaces the router", async () => {
    routerMode.fresh = true;
    mockScoreResponse(legacyRow);
    render(<TrendsSandboxPage />);
    await waitFor(() =>
      expect((screen.getByPlaceholderText("Search skaters by name") as HTMLInputElement).value).toBe("Test Skater")
    );
    await waitFor(() =>
      expect(router.replace).toHaveBeenLastCalledWith(
        expect.objectContaining({ query: expect.objectContaining({ entityId: "1", playerId: "1" }) }),
        undefined,
        expect.anything()
      )
    );
  });

  it("fills the skater search from Slate Snapshot without re-running the search", async () => {
    router.query = { entityType: "skater", date: "2026-10-19" };
    mockScoreResponse({ ...legacyRow, entitySubtitle: "DET · R" });
    render(<TrendsSandboxPage />);
    const snapshot = (await screen.findByRole("heading", { name: "Slate Snapshot" })).closest("section")!;
    fireEvent.click(await within(snapshot).findByRole("button", { name: /Test Skater/ }));
    const search = screen.getByPlaceholderText("Search skaters by name") as HTMLInputElement;
    expect(search.value).toBe("Test Skater");
    expect(search.getAttribute("aria-describedby")).toBe("entity-search-tag");
    expect(document.getElementById("entity-search-tag")?.textContent).toBe("DET · RW");
    await new Promise((resolve) => setTimeout(resolve, 400));
    const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map(([url]) => String(url));
    expect(calls.some((url) => url.includes("/entity-options"))).toBe(false);
  });

  it("gives tied Slate Snapshot scores a shared rank", async () => {
    router.query = { entityType: "skater", date: "2026-10-19" };
    const tied = [
      { ...legacyRow, entityId: 1, entityName: "First Skater", score: 100 },
      { ...legacyRow, entityId: 2, entityName: "Second Skater", score: 100 },
      { ...legacyRow, entityId: 3, entityName: "Third Skater", score: 99.9 },
    ];
    mockScoreResponse(tied[0], tied);
    render(<TrendsSandboxPage />);
    const snapshot = (await screen.findByRole("heading", { name: "Slate Snapshot" })).closest("section")!;
    await within(snapshot).findByRole("button", { name: /Third Skater/ });
    const ranks = within(snapshot).getAllByRole("button").map((button) => button.textContent?.match(/^\d+/)?.[0]);
    expect(ranks).toEqual(["1", "1", "3"]);
  });

  it("shows the contract note, row count and entity type in development only", async () => {
    router.query = { entityType: "skater", date: "2026-10-19" };
    mockScoreResponse(legacyRow);
    render(<TrendsSandboxPage />);
    expect(await screen.findByText("Contract Note")).toBeTruthy();
    expect(screen.getByText("Rows Loaded")).toBeTruthy();
    expect(screen.getByText("Entity Type")).toBeTruthy();
    cleanup();

    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    try {
      const { default: ProductionPage } = await import("../../pages/trendsSandbox");
      render(<ProductionPage />);
      await screen.findByRole("heading", { name: "Controls" });
      expect(screen.queryByText("Contract Note")).toBeNull();
      expect(screen.queryByText("Rows Loaded")).toBeNull();
      expect(screen.queryByText("Entity Type")).toBeNull();
      expect(screen.queryByText(/legacy production tables/)).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("asks before Reset clears the controls", async () => {
    mockScoreResponse(legacyRow);
    render(<TrendsSandboxPage />);
    const search = screen.getByPlaceholderText("Search skaters by name") as HTMLInputElement;
    await waitFor(() => expect(search.value).toBe("Test Skater"));

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    const confirm = screen.getByRole("group", { name: "Reset all controls?" });
    expect(document.activeElement).toBe(within(confirm).getByRole("button", { name: "No" }));
    fireEvent.keyDown(confirm, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Reset all controls?" })).toBeNull();
    expect(search.value).toBe("Test Skater");

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    await waitFor(() =>
      expect((screen.getByPlaceholderText("Search skaters by name") as HTMLInputElement).value).toBe("")
    );
  });

  it("closes the Reset confirm after five seconds without clearing", async () => {
    mockScoreResponse(legacyRow);
    render(<TrendsSandboxPage />);
    const search = screen.getByPlaceholderText("Search skaters by name") as HTMLInputElement;
    await waitFor(() => expect(search.value).toBe("Test Skater"));
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("button", { name: "Reset" }));
      act(() => vi.advanceTimersByTime(4900));
      expect(screen.getByRole("group", { name: "Reset all controls?" })).toBeTruthy();
      act(() => vi.advanceTimersByTime(100));
      expect(screen.queryByRole("group", { name: "Reset all controls?" })).toBeNull();
      expect(search.value).toBe("Test Skater");
    } finally {
      vi.useRealTimers();
    }
  });

  it("defaults to the visitor's local date, not the UTC date", async () => {
    const previousTz = process.env.TZ;
    process.env.TZ = "America/New_York";
    vi.useFakeTimers({ toFake: ["Date"] });
    // 7:30 PM Eastern on Nov 22 is already Nov 23 in UTC.
    vi.setSystemTime(new Date("2026-11-23T00:30:00Z"));
    try {
      router.query = { entityType: "skater" };
      mockScoreResponse(legacyRow);
      render(<TrendsSandboxPage />);
      await waitFor(() =>
        expect((screen.getByLabelText("Date") as HTMLInputElement).value).toBe("2026-11-22")
      );
    } finally {
      vi.useRealTimers();
      process.env.TZ = previousTz;
    }
  });

  it.each([
    ["2:59 a.m. is still last night", new Date(2026, 9, 24, 2, 59), {}, "2026-10-23"],
    ["3:00 a.m. is the new day", new Date(2026, 9, 24, 3, 0), {}, "2026-10-24"],
    ["a date in the address wins", new Date(2026, 9, 24, 12, 0), { date: "2026-10-19" }, "2026-10-19"],
  ])("opens a page saved on another day without a fault: %s", async (_name, now, query, day) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-20T12:00:00Z") });
    router.query = { entityType: "skater", ...query };
    mockScoreResponse(legacyRow);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined), recovered = vi.fn();
    const box = document.createElement("div");
    document.body.append(box);
    box.innerHTML = renderToString(<TrendsSandboxPage />);
    expect(box.textContent).not.toMatch(/on (2026-\d\d-\d\d)?\./);
    vi.setSystemTime(now);
    let root!: ReturnType<typeof hydrateRoot>;
    await act(async () => { root = hydrateRoot(box, <TrendsSandboxPage />, { onRecoverableError: recovered }); });
    try {
      expect(box.querySelector<HTMLInputElement>("#entity-date")!.value).toBe(day);
      expect(recovered).not.toHaveBeenCalled();
      expect(errors.mock.calls.filter(([message]) => /did not match|hydrat/i.test(String(message)))).toEqual([]);
      const asked = vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url), "http://localhost")).filter((url) => url.pathname.endsWith("/entity-scores"));
      expect(new Set(asked.map((url) => url.searchParams.get("date")))).toEqual(new Set([day]));
    } finally {
      act(() => root.unmount());
      box.remove();
      errors.mockRestore();
      vi.useRealTimers();
    }
  });

  it("waits for the linked date before loading scores", async () => {
    mockScoreResponse(legacyRow);
    render(<TrendsSandboxPage />);
    await screen.findByRole("heading", { name: "Process Support Index" });
    const scoreDates = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
      .map(([url]) => new URL(String(url), "http://localhost"))
      .filter((url) => url.pathname.endsWith("/entity-scores"))
      .map((url) => url.searchParams.get("date"));
    expect(scoreDates.length).toBeGreaterThan(0);
    expect(new Set(scoreDates)).toEqual(new Set(["2026-10-19"]));
    for (const [arg] of router.replace.mock.calls) {
      expect((arg as { query: Record<string, string> }).query.date).toBe("2026-10-19");
    }
  });

  it("retries a failed scores load from the error notice", async () => {
    mockScoreResponse(legacyRow);
    const workingFetch = fetch as unknown as ReturnType<typeof vi.fn>;
    let failScores = true;
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (failScores && String(input).includes("/entity-scores")) {
        return { ok: false, json: async () => ({ success: false, message: "Scores are down." }) };
      }
      return workingFetch(input);
    }));
    render(<TrendsSandboxPage />);
    const notice = await screen.findByRole("alert");
    // Test env is development: plain copy plus the server detail.
    expect(within(notice).getByText("Couldn't load the readings right now. (Scores are down.)")).toBeTruthy();
    failScores = false;
    fireEvent.click(within(notice).getByRole("button", { name: "Try again" }));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Controls" }));
    expect(screen.getByText("Reloading scores…").getAttribute("aria-live")).toBe("polite");
    expect(await screen.findByRole("heading", { name: "Process Support Index" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("exposes the selected toggles with aria-pressed", async () => {
    mockScoreResponse(legacyRow);
    render(<TrendsSandboxPage />);
    const entity = screen.getByRole("group", { name: "Entity type" });
    expect(within(entity).getByRole("button", { name: "Skaters" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(entity).getByRole("button", { name: "Teams" }).getAttribute("aria-pressed")).toBe("false");
    const windowGroup = screen.getByRole("group", { name: "Window" });
    expect(within(windowGroup).getByRole("button", { name: "L5 (last 5 games)" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(windowGroup).getByRole("button", { name: "L10 (last 10 games)" }));
    expect(within(windowGroup).getByRole("button", { name: "L10 (last 10 games)" }).getAttribute("aria-pressed")).toBe("true");
    const chartView = screen.getByRole("tablist", { name: "Chart view" });
    const elasticity = within(chartView).getByRole("tab", { name: "Usual Range" });
    expect(elasticity.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(elasticity.id);
    fireEvent.keyDown(elasticity, { key: "ArrowRight" });
    const metric = within(chartView).getByRole("tab", { name: "Metric Streaks" });
    expect(metric.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(metric);
    expect(elasticity.getAttribute("tabindex")).toBe("-1");
  });

  it("skip link lands on the selected entity tab", async () => {
    mockScoreResponse(legacyRow);
    render(<TrendsSandboxPage />);
    fireEvent.click(screen.getByRole("link", { name: "Skip to sandbox" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Skaters" }));
  });

  it("shows only this season through the selected date, including a real zero", async () => {
    mockScoreResponse(legacyRow);
    const from = supabaseFromMock.getMockImplementation()!;
    supabaseFromMock.mockImplementation((table: string) => {
      const query = from(table);
      if (table === "nst_gamelog_as_counts") {
        const data = ["2026-04-01", "2026-10-10", "2026-10-11", "2026-10-12", "2026-10-20"]
          .map((date_scraped, i) => ({ date_scraped, season: i ? 20262027 : 20252026,
            gp: 1, ixg: [99, 0, 0.5, 1, 99][i], toi: 900 }));
        query.then = (resolve: (result: unknown) => unknown) => resolve({ data, error: null });
      }
      return query;
    });
    render(<TrendsSandboxPage />);
    expect(await screen.findByText(/2.00 · 3 of 5 games/)).toBeTruthy();
    expect(screen.getByText(/may include games from last season/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "SOG/60 (Shots / 60)" }));
    expect(screen.getByText(/— · 0 of 5 games/)).toBeTruthy();
  });

  describe("skater appearance samples", () => {
    const count = (day: number, ixg: number | null) => ({
      date_scraped: `2026-10-${String(day).padStart(2, "0")}`, season: 20262027,
      gp: 1, ixg, toi: 900, shots: 3, total_points: 1
    });
    const box = (day: number, goals: number) => ({
      date: count(day, null).date_scraped, season_id: 20262027, games_played: 1,
      goals, points: goals, assists: 0, pp_points: 0, shots: 0, hits: 0, blocked_shots: 0
    });
    const games = [count(10, 0.25), count(11, 0.5), count(12, 0.75)];

    function showGames(
      counts: ReturnType<typeof count>[],
      boxscores: Record<string, unknown>[],
      windowCode = "l5",
      chartSurfaceTab = "metricStreaks",
      onIce: Record<string, unknown>[] = []
    ) {
      router.query = { ...router.query, date: "2026-10-12", windowCode, chartSurfaceTab };
      mockScoreResponse({ ...legacyRow, snapshotDate: "2026-10-12", windowCode });
      const tables: Record<string, unknown[]> = {
        wgo_skater_stats: boxscores,
        nst_gamelog_as_counts: counts,
        nst_gamelog_as_counts_oi: onIce
      };
      const from = supabaseFromMock.getMockImplementation()!;
      supabaseFromMock.mockImplementation((table: string) => {
        const query = from(table);
        if (tables[table]) {
          query.then = (resolve: (result: unknown) => unknown) =>
            resolve({ data: tables[table], error: null });
        }
        return query;
      });
      render(<TrendsSandboxPage />);
    }


    it("switches to raw single-game values without asking for an unqualified model window and returns", async () => {
      showGames([count(9,0),count(10,.25),count(11,null),count(12,.75)], [], "l3");
      await screen.findByRole("img", {name:/L3 Avg/});
      const before=(fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
      const rawButton=screen.getByRole("button",{name:/L1.*single.game/i});
      fireEvent.click(rawButton);
      const chart=await screen.findByRole("img",{name:/Single.game.*ixG/i});
      expect(rawButton.getAttribute("aria-pressed")).toBe("true");
      expect([...chart.querySelectorAll("circle[data-game-value]")].map(el=>el.getAttribute("data-game-value"))).toEqual(["0","1","3"]);
      expect(chart.getAttribute("aria-label")).not.toMatch(/rolling|baseline|percentile|band|streak/i);
      expect(screen.getByText(/other panels.*Last 3/i)).toBeTruthy();
      expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(before);
      expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.some(([url])=>String(url).includes("windowCode=l1"))).toBe(false);
      fireEvent.click(screen.getByRole("button",{name:/L3.*last 3/i}));
      expect(await screen.findByRole("img",{name:/L3 Avg/})).toBeTruthy();
      expect(rawButton.getAttribute("aria-pressed")).toBe("false");
      expect(screen.queryByRole("img",{name:/Single.game.*ixG/i})).toBeNull();
      fireEvent.click(screen.getByRole("tab",{name:"Usual Range"}));
      expect(screen.queryByRole("button",{name:/L1.*single.game/i})).toBeNull();
      fireEvent.click(screen.getByRole("tab",{name:"Metric Streaks"}));
      expect(screen.getByRole("button",{name:/L1.*single.game/i}).getAttribute("aria-pressed")).toBe("false");
      fireEvent.click(screen.getByRole("button",{name:"Teams"}));
      fireEvent.click(screen.getByRole("tab",{name:"Metric Streaks"}));
      expect(screen.queryByRole("button",{name:/L1.*single.game/i})).toBeNull();
    });

    it("limits single-game tooltip and list precision without rounding the recorded dot value", async () => {
      showGames([count(9, 0), count(10, 1.234567 / 4), count(11, null), count(12, .75)], [], "l3");
      await screen.findByRole("img", {name:/L3 Avg/});
      fireEvent.click(screen.getByRole("button", {name:/L1.*single.game/i}));
      const chart = await screen.findByRole("img", {name:/Single.game.*ixG/i});
      const dots = [...chart.querySelectorAll("circle[data-game-value]")];
      expect(dots.map(dot=>dot.getAttribute("data-game-value"))).toEqual(["0","1.234567","3"]);
      expect(dots.map(dot=>dot.querySelector("title")?.textContent)).toEqual(["2026-10-09: 0","2026-10-10: 1.235","2026-10-12: 3"]);
      const list = screen.getByText("Read individual game values").parentElement!;
      expect([...list.querySelectorAll("li")].map(item=>item.textContent)).toEqual(["2026-10-09: 0","2026-10-10: 1.235","2026-10-12: 3"]);
    });

    it("keeps the historical NST sample when only a future box score exists", async () => {
      showGames(games, [box(19, 2)]);
      expect(await screen.findByText(/2\.00 · 3 of 5 games/)).toBeTruthy();
      expect(screen.getByRole("img", { name: /L5 Avg 2\.00 · 3 of 5 games/ })).toBeTruthy();
    });

    it("includes NST-only dates before taking the last three appearances", async () => {
      showGames([count(9, 3), ...games], [box(9, 3), box(10, 0), box(12, 1)], "l3");
      expect(await screen.findByText(/2\.00 · 3 of 3 games/)).toBeTruthy();
      expect(screen.getByRole("img", { name: /L3 Avg 2\.00 · 3 of 3 games/ })).toBeTruthy();
    });

    it("keeps an on-ice-only appearance in the window without inventing ixG", async () => {
      showGames([count(9, 3), games[0], games[2]], [], "l3", "metricStreaks",
        [{ date_scraped: "2026-10-11", season: 20262027, gp: 1, toi: 900 }]);
      expect(await screen.findByText(/2\.00 · 2 of 3 games/)).toBeTruthy();
      expect(screen.getByRole("img", { name: /L3 Avg 2\.00 · 2 of 3 games/ })).toBeTruthy();
    });

    it("excludes NST-only games from fantasy scores and paired correlations", async () => {
      showGames(games, [], "l5", "scoreStreaks");
      expect(await screen.findByText(/2\.00 · 3 of 5 games/)).toBeTruthy();
      expect(screen.getByText("0 paired games")).toBeTruthy();
      expect(screen.queryByRole("img", { name: /Score Streaks:/ })).toBeNull();
      expect(screen.getByText("No season score history for this skater yet.")).toBeTruthy();
      expect(screen.getByText("FHFH Fantasy Avg").nextElementSibling?.textContent).toBe("—");
      expect(screen.getByText("Hits / Game").nextElementSibling?.textContent).toBe("—");
      expect(screen.getByText("Shots / Game").nextElementSibling?.textContent).toBe("3.00");
    });

    it("counts a genuine fantasy zero but leaves a missing game's slot empty", async () => {
      showGames([count(9, 3), ...games], [box(9, 3), box(10, 0), box(12, 1)], "l3", "scoreStreaks");
      const chart = await screen.findByRole("img", { name: /Score Streaks:/ });
      expect(chart.getAttribute("aria-label")).toContain("L3 Avg 1.50 · 2 of 3 games");
      expect(screen.getByText("3 paired games")).toBeTruthy();
      expect(screen.getByText("FHFH Fantasy Avg").nextElementSibling?.textContent).toBe("4.00");
    });

    it("does not complete partial fantasy inputs with zero", async () => {
      showGames(games, [box(10, 0), { ...box(11, 2), hits: null }, box(12, 1)], "l5", "scoreStreaks");
      const chart = await screen.findByRole("img", { name: /Score Streaks:/ });
      expect(chart.getAttribute("aria-label")).toContain("L5 Avg 1.50 · 2 of 5 games");
      expect(screen.getByText("2 paired games")).toBeTruthy();
    });
  });

  it("CW9843 renders above, below and within-band dots with the exact approved red, blue and white palette", async () => {
    mockScoreResponse(legacyRow);
    const baseFetch = fetch as unknown as ReturnType<typeof vi.fn>;
    const historyRows = ([
      ["2026-10-10", "hot", 2.3],
      ["2026-10-11", "cold", 0.2],
      ["2026-10-12", "neutral", 1.4],
    ] as const).map(([snapshotDate, status, observed]) => ({
      entityType: "skater", entityId: 1, entityName: "Test Skater", metricKey: "ixg_per_60",
      metricLabel: "ixG / 60", windowCode: "l5", snapshotDate, seasonId: null,
      distribution: { usualRange: { status, lower: 0.5, upper: 2, observed, baseline: 1.2 } },
      gameContext: null,
    }));
    vi.stubGlobal("fetch", vi.fn(async (input: string) => String(input).includes("/entity-bands")
      ? { ok: true, json: async () => ({ success: true, snapshotDate: "2026-10-19", windowCode: "l5", currentRows: [], historyRows }) }
      : baseFetch(input)));
    render(<TrendsSandboxPage />);
    const chart = await screen.findByRole("img", { name: /ixG \/ 60 usual-range chart, 3 games/ });
    const dots = [...chart.querySelectorAll("circle")].filter(dot => dot.classList.contains(sandboxStyles.bandChartDot));
    expect(dots).toHaveLength(3);
    expect(dots.map(dot => [sandboxStyles.bandChartDotHot, sandboxStyles.bandChartDotCold, sandboxStyles.bandChartDotNeutral].map(cls => dot.classList.contains(cls)))).toEqual([
      [true, false, false], [false, true, false], [false, false, true],
    ]);
    const css = compileString(readFileSync("pages/trends/sandbox.module.scss", "utf8"), { loadPaths: [".", "styles"] }).css;
    const rule = (name: string) => css.match(new RegExp("[.]" + name + "\\s*[{]([^}]+)[}]"))?.[1];
    expect(rule("bandChartDotHot")).toContain("fill: rgba(255, 99, 132, 0.92);");
    expect(rule("bandChartDotCold")).toContain("fill: rgba(20, 162, 210, 0.92);");
    expect(rule("bandChartDotNeutral")).toContain("fill: #ffffff;");
  });

  it("names the band chart and reads games with the arrow keys", async () => {
    // Eastern time: "2026-10-12" must stay Oct 12 (UTC parsing showed Oct 11).
    const previousTz = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      mockScoreResponse(legacyRow);
      const baseFetch = fetch as unknown as ReturnType<typeof vi.fn>;
      const historyRow = (snapshotDate: string, observed: number, gameContext: unknown = null) => ({
        entityType: "skater", entityId: 1, entityName: "Test Skater", metricKey: "ixg_per_60",
        metricLabel: "ixG / 60", windowCode: "l5", snapshotDate, seasonId: null,
        distribution: { usualRange: { status: "neutral", lower: 0.5, upper: 2, observed, baseline: 1.2 } },
        gameContext,
      });
      vi.stubGlobal("fetch", vi.fn(async (input: string) => {
        if (String(input).includes("/entity-bands")) {
          const body = { success: true, snapshotDate: "2026-10-19", windowCode: "l5", currentRows: [],
            historyRows: [historyRow("2026-10-10", 1.1), historyRow("2026-10-12", 1.4, {
              teamAbbreviation: "EDM", opponentAbbreviation: "CAR", homeRoad: "H",
            })] };
          return { ok: true, json: async () => body };
        }
        return baseFetch(input);
      }));
      render(<TrendsSandboxPage />);
      const chart = await screen.findByRole("img", { name: /ixG \/ 60 usual-range chart, 2 games/ });
      expect(chart).toBeTruthy();
      const reader = screen.getByRole("group", { name: /Use the left and right arrow keys/ });
      fireEvent.focus(reader);
      // Opponent by team name, not the abbreviation.
      await waitFor(() => expect(screen.getByText(/Oct 12, 2026 vs Hurricanes: 1\.40, usual range 0\.50 to 2\.00\./)).toBeTruthy());
      expect(screen.getByText("vs Hurricanes")).toBeTruthy();
      fireEvent.keyDown(reader, { key: "ArrowLeft" });
      await waitFor(() => expect(screen.getByText(/Oct 10, 2026: 1\.10/)).toBeTruthy());
    } finally {
      process.env.TZ = previousTz;
    }
  });

  it("lists only z-score drivers, not model settings, in Why This Reading", async () => {
    mockScoreResponse({ ...legacyRow, components: { z_ixg60: 1.76, z_ipp: -0.14, extremeThreshold: 5, extremeFlag: false } });
    render(<TrendsSandboxPage />);
    expect(await screen.findByRole("heading", { name: "Why This Reading" })).toBeTruthy();
    expect(screen.getByText("Chance creation")).toBeTruthy();
    expect(screen.queryByText(/ExtremeThreshold/i)).toBeNull();
  });

  it("keeps signed skater drivers without baseline sentences", async () => {
    mockScoreResponse({ ...legacyRow, components: { z_ixg60: 1.76, z_ipp: -0.14 } });
    render(<TrendsSandboxPage />);
    const reasons = within((await screen.findByText("Chance creation")).closest("section")!);
    expect(reasons.getByText("+1.76")).toBeTruthy();
    expect(reasons.getByText("IPP")).toBeTruthy();
    expect(reasons.getByText("-0.14")).toBeTruthy();
    expect(reasons.queryAllByText(/running (above|below) baseline/i)).toHaveLength(0);
  });

  it("omits only the skater ixG baseline description and keeps its label and sample", async () => {
    mockScoreResponse(legacyRow);
    render(<TrendsSandboxPage />);
    const sample = await screen.findByText(/This season through 2026-10-19/);
    const note = sample.parentElement!;
    expect(within(note).getByText("ixG / 60")).toBeTruthy();
    expect(sample.textContent).toContain("0 of 5 games");
    expect(note.textContent).not.toContain("Chance creation compared against the skater's baseline expectation.");
    fireEvent.click(screen.getByRole("button", { name: "SOG/60 (Shots / 60)" }));
    expect(note.textContent).toContain("Shots / 60: Shot volume sustainability over recent rolling windows.");
  });

  const overview = "Read whether a team, skater, or goalie is running hotter or colder than their usual level using rolling windows and baseline checks.";

  it("omits the skater introduction without leaving an empty paragraph", async () => {
    mockScoreResponse(legacyRow);
    render(<TrendsSandboxPage />);
    await screen.findByText(/This season through 2026-10-19/);
    const title = screen.getByRole("heading", { name: "Sustainability Sandbox" });
    expect(screen.queryByText(overview)).toBeNull();
    expect(title.parentElement!.querySelector("p")).toBeNull();
  });

  it("keeps the skater five-on-five points label and sample without an expected pace", async () => {
    mockScoreResponse(legacyRow);
    render(<TrendsSandboxPage />);
    const sample = await screen.findByText(/This season through 2026-10-19/);
    fireEvent.click(screen.getByRole("button", { name: /^Pts\/60 5v5/i }));
    const note = sample.parentElement!;
    expect(within(note).getByText("Points / 60 (5v5)")).toBeTruthy();
    expect(sample.textContent).toContain("0 of 5 games");
    expect(note.textContent).not.toContain("Recent even-strength point production versus expected scoring pace.");
    expect(note.textContent).toBe(`Points / 60 (5v5)${sample.textContent}`);
  });

  it("keeps the team metric description and signed driver sentence", async () => {
    router.query = { entityType: "team", entityId: "6", date: "2026-10-19" };
    mockScoreResponse({ ...legacyRow, entityType: "team", entityId: 6, playerId: null, teamId: 6,
      entityName: "Test Team", components: { z_xgf_pct: 1.76 }, provenance: { supplied: "unified" } });
    render(<TrendsSandboxPage />);
    expect(await screen.findByText("Xgf Pct is running above baseline by 1.76 standard deviations.")).toBeTruthy();
    expect(screen.getByText(overview)).toBeTruthy();
    expect(screen.getByText("+1.76")).toBeTruthy();
    const picker = screen.getByRole("group", { name: "Focus metric" });
    expect(picker.parentElement?.textContent).toContain("xGF%: Territorial control versus the club's season expectation.");
  });

  it("hides the server's error detail from fans in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    try {
      vi.stubGlobal("fetch", vi.fn(async () => ({
        ok: false,
        json: async () => ({ success: false, message: "canceling statement due to statement timeout" }),
      })));
      const { default: ProductionPage } = await import("../../pages/trendsSandbox");
      render(<ProductionPage />);
      const notice = await screen.findByRole("alert");
      expect(within(notice).getByText("Couldn't load the readings right now.")).toBeTruthy();
      expect(screen.queryByText(/statement timeout/)).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("says a picked team has no reading instead of asking to select one", async () => {
    router.query = { entityType: "team", entityId: "6", date: "2026-10-19" };
    mockScoreResponse(legacyRow);
    const baseFetch = fetch as unknown as ReturnType<typeof vi.fn>;
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (String(input).includes("/entity-scores")) {
        const body = { success: true, snapshotDate: null, windowCode: "l5", totalRows: 0, rows: [], selectedRow: null };
        return { ok: true, json: async () => body };
      }
      return baseFetch(input);
    }));
    render(<TrendsSandboxPage />);
    const barometer = (await screen.findByRole("heading", { name: "Form Barometer" })).closest("article")!;
    await waitFor(() => expect(within(barometer).getByText(/^No reading for .+ on 2026-10-19\.$/)).toBeTruthy());
    expect(within(barometer).getByText("No reading")).toBeTruthy();
    expect(screen.queryByText(/Select an entity/)).toBeNull();
    const snapshot = screen.getByRole("heading", { name: "Slate Snapshot" }).closest("section")!;
    expect(within(snapshot).getByText("No teams running hot on 2026-10-19.")).toBeTruthy();
    expect(within(snapshot).getByText("On Pace")).toBeTruthy();
  });

  it("folds a missing Usual Level into one line under the score", async () => {
    mockScoreResponse(legacyRow);
    render(<TrendsSandboxPage />);
    expect(
      await screen.findByText("Usual-level numbers aren't available for this reading yet.")
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Usual Level" })).toBeNull();
  });

  it("picks the focus metric from the metric cards", async () => {
    mockScoreResponse(legacyRow);
    render(<TrendsSandboxPage />);
    const picker = await screen.findByRole("group", { name: "Focus metric" });
    // Short visible labels; the accessible name starts with them, then the full name.
    const ixg = within(picker).getByRole("button", { name: "ixG/60 (ixG / 60)" });
    expect(ixg.textContent).toBe("ixG/60");
    expect(ixg.getAttribute("aria-pressed")).toBe("true");
    const shots = within(picker).getByRole("button", { name: "SOG/60 (Shots / 60)" });
    expect(shots.getAttribute("title")).toBe("Shots / 60");
    fireEvent.click(shots);
    expect(shots.getAttribute("aria-pressed")).toBe("true");
    expect(ixg.getAttribute("aria-pressed")).toBe("false");
    expect(picker.parentElement?.textContent).toContain("Shots / 60: ");
    await waitFor(() => {
      const urls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map(([url]) => String(url));
      expect(urls.some((url) => url.includes("/entity-bands") && url.includes("metricKey=shots_per_60"))).toBe(true);
    });
    expect(screen.queryByRole("combobox", { name: /focus metric/i })).toBeNull();
  });

  it("keeps a deep-linked team selected after entity-type hydration", async () => {
    router.query = { entityType: "team", entityId: "6", date: "2026-10-19" };
    mockScoreResponse({ ...legacyRow, entityType: "team", entityId: 6, playerId: null, teamId: 6,
      entityName: "Test Team", provenance: { supplied: "unified" } });
    render(<TrendsSandboxPage />);
    await waitFor(() => expect((screen.getByLabelText("Team") as HTMLSelectElement).value).toBe("6"));
  });

  it("renders the numeric canonical process index without hot/cold or stable performance claims", async () => {
    mockScoreResponse(legacyRow);
    render(<TrendsSandboxPage />);
    const heading = await screen.findByRole("heading", { name: "Process Support Index" });
    const panel = heading.closest("article")!;
    expect(within(panel).getByText("70.00")).toBeTruthy();
    expect(within(panel).getByText("Raw index")).toBeTruthy();
    // Said once: no repeated "Performance comparison" row or empty gap row.
    expect(within(panel).queryByText("Performance comparison")).toBeNull();
    expect(within(panel).queryByText("Gap vs Usual")).toBeNull();
    expect(within(panel).getByText("1.20")).toBeTruthy();
    expect(within(panel).getAllByText("Performance unavailable")).not.toHaveLength(0);
    expect(within(panel).getByText(/does not measure observed performance against an expectation/)).toBeTruthy();
    for (const text of ["Cold", "Hot", "Usual Range", "On Pace", "Stable", "Running Hot", "Running Cold"]) {
      expect(within(panel).queryByText(text)).toBeNull();
    }
    expect(panel.querySelector('[class*="barometerPointer"]')).toBeNull();
    const snapshot = screen.getByRole("heading", { name: "Slate Snapshot" }).closest("section")!;
    expect(within(snapshot).getByText(/performance comparison unavailable/i)).toBeTruthy();
    expect(within(snapshot).getByRole("button", { name: /Test Skater/ })).toBeTruthy();
    expect(within(snapshot).queryByText("Stable")).toBeNull();
    // No drivers: the section is hidden, with no padded "Awaiting signal" cards.
    expect(screen.queryByRole("heading", { name: "Why This Reading" })).toBeNull();
    expect(screen.queryByText("Awaiting signal")).toBeNull();
  });

  it.each([
    ["overperforming", "Running Hot"],
    ["underperforming", "Running Cold"],
    ["stable", "On Pace"],
  ] as const)("retains the supplied unified %s presentation", async (state, label) => {
    router.query = { entityType: "team", entityId: "6", date: "2026-10-19" };
    mockScoreResponse({ ...legacyRow, entityType: "team", entityId: 6, playerId: null, teamId: 6,
      entityName: "Test Team", expectationState: state, provenance: { supplied: "unified" } });
    render(<TrendsSandboxPage />);
    // Select through the live control after entity-type initialization resets
    // selection; these tests concern the supplied score, not query hydration.
    fireEvent.change(await screen.findByLabelText("Team"), { target: { value: "6" } });
    await waitFor(() => expect(screen.getAllByText(label)).not.toHaveLength(0));
    const panel = screen.getByRole("heading", { name: "Form Barometer" }).closest("article")!;
    expect(within(panel).getByText("70.00")).toBeTruthy();
    expect(within(panel).getByText("Cold")).toBeTruthy();
    expect(within(panel).getByText("Hot")).toBeTruthy();
    expect(panel.querySelector('[class*="barometerPointer"]')).not.toBeNull();
    expect(within(panel).queryByText("Performance unavailable")).toBeNull();
  });
});
