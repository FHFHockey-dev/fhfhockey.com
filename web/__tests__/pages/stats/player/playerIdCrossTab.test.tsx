import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Same fixture, all five tabs: counts, denominators, season context and SH%
// must agree. Only chart canvases and the search bar are stubbed.
const { fromMock, radarMock } = vi.hoisted(() => ({
  fromMock: vi.fn(),
  radarMock: vi.fn((_props: Record<string, unknown>) => null)
}));
vi.mock("lib/supabase", () => ({ default: { from: fromMock } }));
vi.mock("next/router", () => ({
  useRouter: () => ({ query: { playerId: "8485406" } })
}));
vi.mock("next-seo", () => ({ NextSeo: () => null }));
vi.mock("components/StatsPage/PlayerSearchBar", () => ({ default: () => null }));
vi.mock("components/PlayerStats/PlayerRadarChart", () => ({ PlayerRadarChart: radarMock }));
vi.mock("components/PlayerStats/PlayerStatsChart", () => ({ PlayerStatsChart: () => null }));

import PlayerStatsPage, { getServerSideProps } from "pages/stats/player/[playerId]";

import dach from "./fixtures/dach-2026-11-29.json";

type Row = Record<string, unknown> & { date: string };

const day = (month: number, d: number, year = 2026) =>
  `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

const skaterRow = (date: string, goals: number, shots: number, extra: Record<string, unknown> = {}): Row => ({
  date,
  games_played: 1,
  goals,
  assists: 0,
  points: goals,
  shots,
  shooting_percentage: shots > 0 ? goals / shots : null,
  fow_percentage: 0.5,
  toi_per_game: 900,
  ...extra
});

const schedule = (date: string, extra: Record<string, unknown> = {}) => ({
  date,
  gameId: Number(date.replace(/-/g, "")),
  homeTeamId: 1,
  awayTeamId: 2,
  isPlayoff: false,
  seasonId: 20262027,
  ...extra
});

function renderPage(props: Record<string, unknown>) {
  return render(
    React.createElement(PlayerStatsPage, {
      player: { id: 8485406, fullName: "Fixture Skater", position: "C", team_id: 1 },
      playoffGameLog: [],
      seasonTotals: [],
      isGoalie: false,
      availableSeasons: [],
      availableSeasonsFormatted: [],
      asOfDate: "2026-10-20",
      ...props
    } as any)
  );
}

const openTab = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

// Value rendered immediately before / after a label in the stat groups.
const valueBefore = (label: string) =>
  screen.getByText(label).previousElementSibling?.textContent;
const valueAfter = (label: string) =>
  screen.getByText(label).nextElementSibling?.textContent;

function snapshotAllTabs() {
  openTab("Overview");
  const strip = screen.queryByRole("region", { name: /^Summary/ });
  const stripValue = (label: string) =>
    strip ? within(strip).getByText(label).nextElementSibling?.textContent ?? null : null;
  const overview = {
    stripGames: stripValue("Games"),
    stripShooting: stripValue("SH%"),
    availability: screen.queryByText(/possible games|games played \(/)?.textContent ?? null,
    shooting: screen.queryByText("Shooting %") ? valueAfter("Shooting %") : null,
    calendarGames: screen.queryByText("Games Played") ? valueBefore("Games Played") : null,
    calendarMissed: screen.queryByText("Missed Games") ? valueBefore("Missed Games") : null,
    calendarUpcoming: screen.queryByText("Upcoming Games") ? valueBefore("Upcoming Games") : null
  };

  openTab("Advanced");
  const advanced = {
    availability: screen.queryByText(/possible games|games played \(/)?.textContent ?? null,
    radar: radarMock.mock.lastCall?.[0],
    tableGames: screen.queryByText(/^Games: /)?.textContent ?? null
  };

  openTab("Trends");
  fireEvent.click(screen.getByLabelText("SHOOTING PERCENTAGE"));
  // The control bar's selected-stat chips repeat abbreviations, so read the
  // summary panel itself.
  const summaryPanel = document.querySelector<HTMLElement>('[class*="summarySection"]');
  const summaryLabel = summaryPanel ? within(summaryPanel).queryByText("SH%") : null;
  const trends = {
    shooting: summaryLabel ? summaryLabel.nextElementSibling?.textContent ?? null : null,
    gamesPlayed: screen.queryAllByText(/games played$/)[0]?.textContent ?? null
  };

  openTab("Calendar");
  const calendar = {
    games: screen.queryByText("Games Played") ? valueBefore("Games Played") : null,
    missed: screen.queryByText("Missed Games") ? valueBefore("Missed Games") : null,
    upcoming: screen.queryByText("Upcoming Games") ? valueBefore("Upcoming Games") : null
  };

  openTab("Gamelog");
  const gamelog = {
    header: screen.queryByText(/^Games: /)?.textContent ?? null,
    rows: Math.max(0, screen.queryAllByRole("row").length - 1),
    missedRows: screen.queryAllByAltText("Missed Game").length
  };

  return { overview, advanced, trends, calendar, gamelog };
}

function mockTables(tables: Record<string, Record<string, any>[]>) {
  const fakeQuery = (rows: Record<string, any>[]) => {
    let out = [...rows];
    let single = false;
    let columns = "*";
    const q: any = {
      select: (fields: string) => ((columns = fields), q),
      eq: (c: string, v: unknown) => ((out = out.filter((r) => String(r[c]) === String(v))), q),
      gt: (c: string, v: any) => ((out = out.filter((r) => r[c] > v)), q),
      gte: (c: string, v: any) => ((out = out.filter((r) => r[c] >= v)), q),
      lt: (c: string, v: any) => ((out = out.filter((r) => r[c] < v)), q),
      lte: (c: string, v: any) => ((out = out.filter((r) => r[c] <= v)), q),
      in: (c: string, vs: unknown[]) => ((out = out.filter((r) => vs.map(String).includes(String(r[c])))), q),
      or: (expr: string) => {
        const parts = expr.split(",").map((p) => p.split(".eq."));
        out = out.filter((r) => parts.some(([c, v]) => String(r[c]) === v));
        return q;
      },
      order: (c: string, opts?: { ascending?: boolean }) => {
        const dir = opts?.ascending === false ? -1 : 1;
        out.sort((a, b) => (a[c] > b[c] ? dir : a[c] < b[c] ? -dir : 0));
        return q;
      },
      range: (from: number, to: number) => ((out = out.slice(from, to + 1)), q),
      limit: (n: number) => ((out = out.slice(0, n)), q),
      maybeSingle: () => ((single = true), q),
      single: () => ((single = true), q),
      then: (resolve: (v: unknown) => void, reject?: (e: unknown) => void) =>
        {
          const projected = columns === "*" ? out : out.map(row =>
            Object.fromEntries(columns.split(",").map(c => c.trim()).map(c => [c, row[c]]))
          );
          return Promise.resolve({ data: single ? (projected[0] ?? null) : projected, error: null }).then(resolve, reject);
        }
    };
    return q;
  };
  fromMock.mockImplementation((table: string) => fakeQuery(tables[table] ?? []));
}

describe("player page cross-tab contract", () => {
  beforeEach(() => {
    fromMock.mockReset();
    radarMock.mockClear();
  });
  afterEach(cleanup);

  it("early season: future games are not absences and every tab counts 10 games", () => {
    // Provider order is newest first; the opener is on Sept 30 / Oct 1.
    const gameLog = [
      skaterRow(day(10, 18), 1, 3),
      skaterRow(day(10, 16), 0, 2),
      skaterRow(day(10, 14), 1, 2),
      skaterRow(day(10, 11), 0, 1),
      skaterRow(day(10, 9), 0, 0),
      skaterRow(day(10, 7), 0, 1),
      skaterRow(day(10, 5), 0, 0),
      skaterRow(day(10, 3), 0, 1),
      skaterRow(day(10, 1), 0, 0),
      skaterRow(day(9, 30), 0, 1)
    ];
    const missedGames = [
      schedule(day(10, 22), { isFuture: true }),
      schedule(day(10, 24), { isFuture: true }),
      schedule(day(10, 27), { isFuture: true }),
      schedule(day(10, 29), { isFuture: true }),
      schedule(day(10, 31), { isFuture: true })
    ];

    renderPage({ gameLog, missedGames, mostRecentSeason: 20262027 });
    const tabs = snapshotAllTabs();

    expect(tabs.overview.availability).toBe("10 of 10 possible games");
    expect(tabs.advanced.availability).toBe("10 of 10 possible games");
    expect(tabs.overview.calendarGames).toBe("10");
    expect(tabs.calendar.games).toBe("10");
    expect(tabs.overview.calendarMissed).toBe("0");
    expect(tabs.calendar.missed).toBe("0");
    expect(tabs.overview.calendarUpcoming).toBe("5");
    expect(tabs.calendar.upcoming).toBe("5");
    expect(tabs.advanced.tableGames).toBe("Games: 10");
    expect(tabs.gamelog.header).toBe("Games: 10");
    expect(tabs.gamelog.rows).toBe(10);
    expect(tabs.gamelog.missedRows).toBe(0);
    expect(tabs.trends.gamesPlayed).toBe("10 games played");

    // 2 goals on 11 shots, everywhere.
    expect(tabs.overview.stripGames).toBe("10");
    expect(tabs.overview.stripShooting).toBe("18.2%");
    expect(tabs.overview.shooting).toBe("18.2%");
    expect(tabs.trends.shooting).toBe("18.2%");

    expect(tabs.advanced.radar).toMatchObject({
      seasonId: 20262027,
      timeFrame: "season",
      usedGameLogFallback: false
    });
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("game log shows a 1-goal/3-shot row as 33.3%, not 0.3%", () => {
    renderPage({ gameLog: [skaterRow(day(10, 18), 1, 3)], missedGames: [], mostRecentSeason: 20262027 });
    openTab("Trends");
    fireEvent.click(screen.getByLabelText("SHOOTING PERCENTAGE"));
    openTab("Gamelog");
    expect(screen.getByText("33.3%")).toBeTruthy();
    expect(screen.queryByText("0.3%")).toBeNull();
  });

  it("historical season: elapsed absences agree across tabs", () => {
    const gameLog = [
      skaterRow("2024-01-10", 1, 4),
      skaterRow("2024-01-06", 0, 2),
      skaterRow("2024-01-02", 1, 2)
    ];
    const missedGames = [
      schedule("2024-01-04", { seasonId: 20232024 }),
      schedule("2024-01-08", { seasonId: 20232024 })
    ];
    renderPage({ gameLog, missedGames, mostRecentSeason: 20232024 });
    const tabs = snapshotAllTabs();

    expect(tabs.overview.availability).toBe("3 of 5 possible games (2 missed)");
    expect(tabs.advanced.availability).toBe("3 of 5 possible games (2 missed)");
    expect(tabs.overview.calendarGames).toBe("3");
    expect(tabs.calendar.games).toBe("3");
    expect(tabs.calendar.missed).toBe("2");
    expect(tabs.calendar.upcoming).toBe("0");
    expect(tabs.gamelog.header).toBe("Games: 3 | Missed: 2");
    expect(tabs.gamelog.rows).toBe(5);
    expect(tabs.gamelog.missedRows).toBe(2);
    expect(tabs.advanced.radar).toMatchObject({ seasonId: 20232024 });
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("no shots: SH% is unavailable rather than 0%", () => {
    const gameLog = [skaterRow(day(10, 3), 0, 0), skaterRow(day(10, 1), 0, 0)];
    renderPage({ gameLog, missedGames: [], mostRecentSeason: 20262027 });
    const tabs = snapshotAllTabs();
    expect(tabs.overview.shooting).toBeNull();
    expect(tabs.trends.shooting).toBe("-");
    expect(tabs.overview.stripShooting).toBe("-");
    expect(tabs.gamelog.header).toBe("Games: 2");
  });

  it("partial provider data: a row without games_played is not counted anywhere", () => {
    const gameLog = [
      skaterRow(day(10, 5), 1, 2),
      skaterRow(day(10, 3), 0, 1, { games_played: null }),
      skaterRow(day(10, 1), 0, 2)
    ];
    renderPage({ gameLog, missedGames: [], mostRecentSeason: 20262027 });
    const tabs = snapshotAllTabs();
    expect(tabs.overview.availability).toBe("2 of 2 possible games");
    expect(tabs.overview.stripGames).toBe("2");
    expect(tabs.calendar.games).toBe("2");
    expect(tabs.advanced.tableGames).toBe("Games: 2");
    expect(tabs.gamelog.header).toBe("Games: 2");
    expect(tabs.trends.gamesPlayed).toBe("2 games played");
  });

  it("unknown schedule: availability is reported unavailable, not 100%", () => {
    const gameLog = [skaterRow(day(10, 3), 0, 1)];
    renderPage({ gameLog, missedGames: null, mostRecentSeason: 20262027 });
    const tabs = snapshotAllTabs();
    expect(tabs.overview.availability).toBe("1 games played (schedule unavailable)");
    expect(tabs.advanced.availability).toBe("1 games played (schedule unavailable)");
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("no games: every tab renders without inventing counts", () => {
    renderPage({ gameLog: [], missedGames: [], mostRecentSeason: 20262027 });
    const tabs = snapshotAllTabs();
    expect(tabs.overview.availability).toBeNull();
    expect(tabs.calendar.games).toBeNull();
    // Honest empty state instead of a zero-count table.
    expect(tabs.gamelog.header).toBeNull();
    expect(tabs.gamelog.rows).toBe(0);
    expect(screen.getByText("No game data available")).toBeTruthy();
    expect(tabs.trends.shooting).toBeNull();
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("season reads are bounded by date: a 2012 row labelled 20242025 is ignored everywhere", async () => {
    // In-memory stand-in for the PostgREST builder; supports the filters the
    // route uses and nothing else.
    const tables: Record<string, Record<string, any>[]> = {
      players: [{ id: 8485406, fullName: "Window Skater", position: "C", team_id: 1 }],
      wgo_skater_stats_totals: [{ player_id: 8485406, season: "20242025", games_played: 3 }],
      wgo_skater_stats: [
        skaterRow("2024-10-10", 1, 3, { player_id: 8485406, season_id: 20242025, team_abbrev: "NJD", game_id: 1 }),
        skaterRow("2024-10-12", 0, 2, { player_id: 8485406, season_id: 20242025, team_abbrev: "NJD", game_id: 2 }),
        skaterRow("2024-10-15", 1, 2, { player_id: 8485406, season_id: 20242025, team_abbrev: "NJD", game_id: 5 }),
        // Mislabelled provider row from another era.
        skaterRow("2012-03-01", 3, 3, { player_id: 8485406, season_id: 20242025 }),
        // A teammate's row proves the 2024-10-13 box score was loaded.
        skaterRow("2024-10-13", 0, 1, { player_id: 999, season_id: 20242025, team_abbrev: "NJD", game_id: 3 })
      ],
      wgo_skater_stats_playoffs: [],
      nst_gamelog_as_counts: [],
      nst_gamelog_as_counts_oi: [],
      nst_gamelog_as_rates: [],
      nst_gamelog_as_rates_oi: [],
      player_lineup_deployment_tallies: [],
      seasons: [{ id: 20242025, startDate: "2024-10-04", endDate: "2025-06-17", regularSeasonEndDate: "2025-04-17" }],
      games: [
        // 2024-10-14 has no provider rows for the team at all (ingestion gap).
        ...["2024-10-10", "2024-10-12", "2024-10-13", "2024-10-14", "2024-10-15"].map((date, i) => ({
          id: i + 1, date, seasonId: 20242025, type: 2, homeTeamId: 1, awayTeamId: 2
        })),
        { id: 99, date: "2012-03-02", seasonId: 20242025, type: 2, homeTeamId: 1, awayTeamId: 2 }
      ]
    };
    mockTables(tables);

    const result: any = await getServerSideProps({
      query: { playerId: "8485406", season: "20242025" }
    } as any);
    expect(result.props.gameLog.map((g: Row) => g.date).sort()).toEqual([
      "2024-10-10",
      "2024-10-12",
      "2024-10-15"
    ]);
    // Only a game whose box score is loaded can be an absence; a team game
    // with no provider rows is awaiting data, not missed.
    expect(
      result.props.missedGames.filter((g: any) => !g.isUnconfirmed).map((g: Row) => g.date)
    ).toEqual(["2024-10-13"]);
    expect(
      result.props.missedGames.filter((g: any) => g.isUnconfirmed).map((g: Row) => g.date)
    ).toEqual(["2024-10-14"]);

    fromMock.mockReset();
    renderPage(result.props);
    const tabs = snapshotAllTabs();
    expect(tabs.overview.availability).toBe(
      "3 of 4 possible games (1 missed) · 1 awaiting box score"
    );
    expect(tabs.calendar.games).toBe("3");
    expect(tabs.calendar.missed).toBe("1");
    expect(tabs.gamelog.header).toBe("Games: 3 | Missed: 1");
    expect(tabs.trends.gamesPlayed).toBe("3 games played");
    // 2 goals on 7 shots; the 2012 row's 3-for-3 would make it 5/10.
    expect(tabs.overview.shooting).toBe("28.6%");
    expect(tabs.trends.shooting).toBe("28.6%");
  });
});

// The schedule and positive box-score keys are projected from the retained
// season snapshot. Appearance provenance is recorded alongside the offline receipt.
const season = 20262027;
const dachId = 8481523;
function dachTables() {
  const games = dach.schedule.map(([id, date, homeTeamId, awayTeamId]) =>
    ({ id: Number(id), date: String(date), homeTeamId, awayTeamId, seasonId: season, type: 2 })
  );
  const gameRow = (id: number, team: string, player: number) => {
    const game = games.find(g => g.id === id)!;
    return skaterRow(game.date, 0, 0, {
      player_id: player, season_id: season, game_id: id, team_abbrev: team
    });
  };
  return {
    // The retained Montréal roster row was still open after the trade.
    rosters: [{
      playerId: dachId, seasonId: season, teamId: 8,
      created_at: "2026-09-19T00:57:29.601322+00:00", ended_at: null as string | null
    }],
    players: [{ id: dachId, fullName: "Kirby Dach", position: "C", team_id: 17, sweater_number: 17 }],
    seasons: [{ id: season, startDate: "2026-09-29", endDate: "2027-06-30" }],
    // Distinct sentinel scoring totals catch accidental recomputation from the fixture log.
    wgo_skater_stats_totals: [{ player_id: dachId, season: String(season), games_played: 25, goals: 6, assists: 8, points: 14 }],
    wgo_skater_stats_playoffs: [] as Row[],
    wgo_skater_stats: [
      ...dach.montrealAppearances.map(id => gameRow(id, "MTL", dachId)),
      ...dach.detroitAppearances.map(id => gameRow(id, "DET", dachId)),
      ...dach.boxScores.map(([id, team]) => gameRow(Number(id), String(team), 999))
    ],
    games
  };
}

async function readDach(tables = dachTables()) {
  mockTables(tables);
  // A game on the as-of date is upcoming. Freeze just after Nov 29 ET.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
  try {
    const result: any = await getServerSideProps({ query: { playerId: String(dachId), season: String(season) } } as any);
    return result.props;
  } finally {
    vi.useRealTimers();
  }
}

describe("traded player availability through the page reader", () => {
  afterEach(cleanup);

  it("counts Dach's eligible regular-season games by NHL game ID through Nov 29", async () => {
    const props = await readDach();
    const missed = props.missedGames.filter((g: any) => !g.isFuture && !g.isUnconfirmed);
    const ids = missed.map((g: any) => g.gameId).sort();
    renderPage(props);
    const overview = screen.getByText(/of .* possible games/).textContent;
    expect(screen.getByText("92.6%")).toBeTruthy();
    openTab("Calendar");
    const calendar = { played: valueBefore("Games Played"), missed: valueBefore("Missed Games") };

    expect({ overview, calendar, ids }).toEqual({
      overview: "25 of 27 possible games (2 missed)", calendar: { played: "25", missed: "2" },
      ids: [2026020223, 2026020237]
    });
    expect(props.gameLog.map((g: any) => g.game_id).sort()).toEqual([...dach.montrealAppearances, ...dach.detroitAppearances].sort());
    expect(props.gameLog.filter((g: any) => g.team_abbrev === "MTL")).toHaveLength(22);
    expect(props.gameLog.filter((g: any) => g.team_abbrev === "DET")).toHaveLength(3);
    expect(missed.every((g: any) => [g.homeTeamId, g.awayTeamId].includes(8))).toBe(true);
    const markers = screen.getAllByLabelText(/: Missed game$/);
    const tooltipIds = (cells: HTMLElement[]) => cells.map(cell => {
      fireEvent.focus(cell);
      const id = Number(valueAfter("Game ID:"));
      fireEvent.blur(cell);
      return id;
    });
    // Both the season activity graph and the monthly calendar expose the game ID.
    expect(tooltipIds(markers.filter(cell => cell.getAttribute("role") === "img")).sort()).toEqual(ids);
    expect(tooltipIds(markers.filter(cell => !cell.hasAttribute("role"))).sort()).toEqual(ids);
    for (const preTrade of [2026020218, 2026020238]) {
      expect(props.missedGames.map((g: any) => g.gameId)).not.toContain(preTrade);
    }
    const elapsed = [...props.gameLog.map((g: any) => g.game_id), ...ids];
    const eligible = dach.schedule.filter(([, date, home, away]) => {
      const team = String(date) < "2026-11-22" ? 8 : 17;
      return String(date) <= "2026-11-29" && (home === team || away === team);
    });
    expect(elapsed.sort()).toEqual(eligible.map(([id]) => id).sort());
    expect(eligible.filter(([, date]) => String(date) < "2026-11-22")).toHaveLength(24);
    expect(eligible).toHaveLength(27);
    expect(props.seasonTotals).toMatchObject([{ games_played: 25, goals: 6, assists: 8, points: 14 }]);
  });

  it("keeps an unresolved playoff ID and a preseason game out of regular-season availability", async () => {
    const tables = dachTables();
    const first = tables.wgo_skater_stats[0];
    tables.games.push({ id: 9010, date: first.date, homeTeamId: 8, awayTeamId: 17, type: 1, seasonId: season });
    tables.wgo_skater_stats_playoffs.push({ ...first, date: "2027-04-30", game_id: 9999, team_abbrev: null });
    const { missedGames } = await readDach(tables);
    expect(missedGames.filter((g: any) => !g.isFuture).map((g: any) => g.gameId)).toEqual([2026020223, 2026020237]);
  });

  it("preserves a single historical club and resolves legacy rows through a unique club/date game", async () => {
    const tables = dachTables();
    // The selected season is Montréal-only. The profile has since moved to Detroit.
    tables.seasons[0].endDate = "2026-11-21";
    tables.wgo_skater_stats = tables.wgo_skater_stats.filter(row => row.date <= "2026-11-21");
    const legacy = tables.wgo_skater_stats.find(row => row.player_id === dachId)!;
    delete legacy.game_id;
    const props = await readDach(tables);
    renderPage(props);
    expect(screen.getByText("22 of 24 possible games (2 missed)")).toBeTruthy();
    expect(props.missedGames.map((g: any) => g.gameId).sort()).toEqual([2026020223, 2026020237]);
  });

  it("keeps only the current club's future games even before its first appearance", async () => {
    const tables = dachTables();
    tables.wgo_skater_stats = tables.wgo_skater_stats.filter(row =>
      row.player_id !== dachId || row.team_abbrev === "MTL");
    const { missedGames } = await readDach(tables);
    const upcoming = missedGames.filter((g: any) => g.isFuture).map((g: any) => g.gameId);
    expect(upcoming).toEqual(tables.games.filter(g =>
      g.date >= "2026-11-30" && [g.homeTeamId, g.awayTeamId].includes(17)
    ).map(g => g.id));
    expect(upcoming.length).toBeGreaterThan(0);
    expect(missedGames.filter((g: any) => !g.isFuture).every((g: any) => g.date <= "2026-11-21")).toBe(true);
  });

  it("leaves availability unknown when an appearance ID belongs to the other same-day game", async () => {
    const tables = dachTables();
    const game = tables.wgo_skater_stats.find(g => g.player_id === dachId &&
      tables.games.some(other => other.date === g.date && other.id !== g.game_id &&
        [other.homeTeamId, other.awayTeamId].includes(17)))!;
    game.game_id = tables.games.find(other => other.date === game.date && other.id !== game.game_id)!.id;
    const props = await readDach(tables);
    expect(props.missedGames).toBeNull();
    renderPage(props);
    expect(screen.getByText("25 games played (schedule unavailable)")).toBeTruthy();
  });

  it("needs a box score for the same team and game ID to mark a miss", async () => {
    const tables = dachTables();
    const box = tables.wgo_skater_stats.find(r => r.game_id === 2026020237 && r.team_abbrev === "MTL")!;
    // Wrong game on the right date plus the right game for the opponent.
    tables.wgo_skater_stats.push({ ...box, team_abbrev: "WPG" }, { ...box, games_played: 0 });
    box.game_id = 2026020238;
    const props = await readDach(tables);
    expect(props.missedGames.find((g: any) => g.gameId === 2026020237)?.isUnconfirmed).toBe(true);
    renderPage(props);
    expect(screen.getByText("25 of 26 possible games (1 missed) · 1 awaiting box score")).toBeTruthy();
    openTab("Calendar");
    expect(valueBefore("Missed Games")).toBe("1");
    expect(screen.queryByLabelText(/Nov 3, 2026: Missed game/)).toBeNull();
  });

  it.each([true, false])("resolves an inter-stint game only with uncontested dated membership (overlap %s)", async overlap => {
    const tables = dachTables();
    const probe = 9001;
    tables.games.push({ id: probe, date: "2026-11-23", homeTeamId: 17, awayTeamId: 1, type: 2, seasonId: season });
    tables.wgo_skater_stats.push(skaterRow("2026-11-23", 0, 1, {
      player_id: 999, team_abbrev: "DET", game_id: probe, season_id: season
    }));
    tables.rosters = [
      { playerId: dachId, seasonId: season, teamId: 8, created_at: "2026-09-19", ended_at: overlap ? "2026-11-25" : "2026-11-22" },
      { playerId: dachId, seasonId: season, teamId: 17, created_at: "2026-11-21", ended_at: null }
    ];
    const { missedGames } = await readDach(tables);
    const misses = missedGames.filter((g: any) => !g.isFuture && !g.isUnconfirmed).map((g: any) => g.gameId);
    expect(misses.includes(probe)).toBe(!overlap);
    expect(misses).not.toContain(2026020379); // Montréal played on that same date.
  });
});
