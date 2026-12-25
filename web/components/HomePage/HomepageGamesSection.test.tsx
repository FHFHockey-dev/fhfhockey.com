import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import HomepageGamesSection from "./HomepageGamesSection";
import {
  attachHomepageGameAnalytics,
  mergePersistedGameMetrics,
} from "lib/homepageGameAnalytics";

vi.mock("next/link", () => ({
  default: ({ href, className, children, ...props }: any) => (
    <a href={href} className={className} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("next/image", () => ({
  default: ({ priority, fill: _fill, ...props }: any) =>
    createElement("img", {
      ...props,
      loading: props.loading ?? (priority ? "eager" : "lazy"),
    }),
}));

const makeGames = (count: number, states: string[] = []) =>
  Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    gameState: states[index] ?? "FUT",
    startTimeUTC: `2026-10-10T${String(20 + (index % 3)).padStart(2, "0")}:00:00Z`,
    homeTeam: { abbrev: "BOS", record: "45-20-5", score: 2 },
    awayTeam: { abbrev: "NYR", record: "43-22-6", score: 1 },
    tvBroadcasts: [{ network: "ESPN" }],
  }));

const makeMixedGames = (states: string[]) =>
  makeGames(states.length, states).map((game, index) => {
    const isScheduled = game.gameState === "FUT";
    const isLive = game.gameState === "LIVE";

    return {
      ...game,
      tvBroadcasts: [
        {
          network:
            index === states.length - 1
              ? "NATIONAL SPORTS NETWORK PLUS"
              : index % 2 === 0
                ? "ESPN+"
                : "TNT",
        },
      ],
      analytics: isScheduled
        ? {
            gameId: game.id,
            awayWinProbability: 0.43,
            homeWinProbability: 0.57,
            edgeTeamAbbreviation: "BOS",
            edgePercentagePoints: 5,
            awayProjectedGoals: 2.31,
            homeProjectedGoals: 2.79,
            awayStarter: { name: "Away Starter", confirmed: false },
            homeStarter: { name: "Home Starter", confirmed: true },
          }
        : {
            gameId: game.id,
            awayXg: 1.82,
            homeXg: 2.35,
            awayShotsOnGoal: 20,
            homeShotsOnGoal: 24,
            xgUpdatedAt: isLive ? new Date().toISOString() : undefined,
            shotsUpdatedAt: isLive ? new Date().toISOString() : undefined,
          },
    };
  });

const renderGames = (games: any[], currentDate = "2026-10-10") =>
  render(
    <HomepageGamesSection
      currentDate={currentDate}
      games={games}
      gamesHeaderText="Today's"
      onChangeDate={() => {}}
      loading={false}
      error={null}
      lastUpdatedAt="2026-10-10T12:00:00.000Z"
    />,
  );

describe("HomepageGamesSection", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("shows live period and time remaining instead of a scheduled start time", () => {
    const { container } = render(
      <HomepageGamesSection
        currentDate="2026-04-08"
        gamesHeaderText="Today's"
        onChangeDate={() => {}}
        loading={false}
        error={null}
        lastUpdatedAt="2026-04-08T12:00:00.000Z"
        heroMetrics={[
          { label: "Players", value: "3,555", caption: "indexed" },
          { label: "New", value: "92", caption: "updates" },
          { label: "Injuries", value: "54", caption: "current updates" },
        ]}
        games={[
          {
            id: 1,
            gameState: "LIVE",
            periodDescriptor: { number: 2, periodType: "REG" },
            clock: { timeRemaining: "12:34", inIntermission: false },
            homeTeam: { abbrev: "BOS", record: "45-20-5" },
            awayTeam: { abbrev: "NYR", record: "43-22-6" },
          },
        ]}
      />,
    );

    expect(screen.getByText("2nd Period")).toBeTruthy();
    expect(screen.getAllByText("12:34")).toHaveLength(2);
    const awayLogo = screen.getAllByRole("img", { name: "NYR logo" })[0];
    expect(awayLogo.getAttribute("src")).toBe(
      "https://assets.nhle.com/logos/nhl/svg/NYR_light.svg",
    );
    expect(awayLogo.getAttribute("width")).toBe("52");
    expect(awayLogo.getAttribute("height")).toBe("52");
    expect(awayLogo.getAttribute("loading")).toBe("lazy");

    fireEvent.error(awayLogo);
    expect(
      screen
        .getAllByRole("img", { name: "NYR logo" })[0]
        .getAttribute("src"),
    ).toBe("https://assets.nhle.com/logos/nhl/svg/NHL_light.svg");
    expect(screen.getByRole("heading", { name: "The Slate" })).toBeTruthy();
    const slateHeading = document.getElementById("slate-heading");
    const gamesHeading = document.getElementById("games-strip-heading");
    expect(
      Boolean(
        (slateHeading?.compareDocumentPosition(gamesHeading as Node) ?? 0) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(
      screen.getByText("Real-time analytics. Built for fantasy."),
    ).toBeTruthy();
    expect(screen.queryByText(/welcome to/i)).toBeNull();
    expect(screen.getByText("3,555")).toBeTruthy();
    expect(screen.getByText("92")).toBeTruthy();
    expect(screen.getByText("54")).toBeTruthy();
    expect(container.querySelectorAll('[data-slate-metric="true"]')).toHaveLength(3);
    expect(screen.queryByText(/data points/i)).toBeNull();

    const slateArtwork = container.querySelector('[data-slate-artwork="true"]');
    const slateShapes = Array.from(
      slateArtwork?.querySelectorAll("polygon") ?? [],
    ).map((shape) =>
      (shape.getAttribute("points") ?? "").split(" ").map((point) => {
        const [x, y] = point.split(",").map(Number);
        return { x, y };
      }),
    );
    expect(slateShapes).toHaveLength(4);

    const shapeWidths = slateShapes.map(
      ([bottomLeft, bottomRight]) => bottomRight.x - bottomLeft.x,
    );
    const shapeHeights = slateShapes.map(
      ([bottomLeft, , , topLeft]) => bottomLeft.y - topLeft.y,
    );
    const shapeGaps = slateShapes.slice(0, -1).map((shape, index) => {
      const nextShape = slateShapes[index + 1];
      return nextShape[0].x - shape[1].x;
    });
    const slantRatios = slateShapes.map(
      ([bottomLeft, , , topLeft]) =>
        (topLeft.x - bottomLeft.x) / (bottomLeft.y - topLeft.y),
    );

    expect(shapeWidths[0]).toBeCloseTo(shapeWidths[1], 2);
    expect(shapeWidths[0]).toBeCloseTo(shapeWidths[2], 2);
    expect(shapeWidths[3] / shapeWidths[0]).toBeCloseTo(1.62, 2);
    expect(shapeHeights[1] / shapeHeights[0]).toBeCloseTo(1, 2);
    expect(shapeHeights[2] / shapeHeights[0]).toBeCloseTo(1.1, 2);
    expect(shapeHeights[3] / shapeHeights[0]).toBeCloseTo(1.42, 2);
    shapeGaps.forEach((gap) =>
      expect(gap / shapeWidths[0]).toBeCloseTo(0.6, 2),
    );
    slantRatios.forEach((ratio) =>
      expect(ratio).toBeCloseTo(slantRatios[0], 2),
    );
    slateShapes.forEach(([bottomLeft, bottomRight, topRight, topLeft]) => {
      expect(topRight.x - topLeft.x).toBeCloseTo(
        bottomRight.x - bottomLeft.x,
        2,
      );
      expect(topRight.x - bottomRight.x).toBeCloseTo(
        topLeft.x - bottomLeft.x,
        2,
      );
      expect(bottomRight.y).toBeCloseTo(bottomLeft.y, 2);
      expect(topRight.y).toBeCloseTo(topLeft.y, 2);
    });
    expect(
      screen
        .getAllByRole("link", { name: /starter board/i })
        .some((link) => link.getAttribute("href") === "/start-chart"),
    ).toBe(true);
    expect(
      screen
        .getAllByRole("link", { name: /game grid/i })
        .some(
          (link) => link.getAttribute("href") === "/game-grid/7-Day-Forecast",
        ),
    ).toBe(true);
    expect(
      screen
        .getAllByRole("link", { name: /trends/i })
        .some((link) => link.getAttribute("href") === "/trends"),
    ).toBe(true);
    expect(
      screen
        .getAllByRole("link", { name: /underlying stats/i })
        .some((link) => link.getAttribute("href") === "/underlying-stats"),
    ).toBe(true);
  });

  it("shows a real-data opening night countdown when the offseason slate is empty", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T16:00:00.000Z"));

    render(
      <HomepageGamesSection
        currentDate="2026-07-15"
        games={[]}
        gamesHeaderText="Today's"
        onChangeDate={() => {}}
        loading={false}
        error={null}
        lastUpdatedAt="2026-07-15T16:00:00.000Z"
        openingNightDate="2026-09-29"
      />,
    );

    expect(
      screen.getByRole("heading", { name: /opening night countdown/i }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("region", { name: /today's games/i })
        .getAttribute("data-opening-night"),
    ).toBe("true");
    expect(screen.getByText("2026-27 season")).toBeTruthy();
    expect(screen.getByText(/The season opens on/i)).toBeTruthy();
    expect(screen.getByText(/Sep 29, 2026/)).toBeTruthy();
    expect(
      screen.queryByText(/No games scheduled for 07\/15\/2026/i),
    ).toBeNull();
    expect(
      screen.getByLabelText(/time remaining until nhl opening night/i),
    ).toBeTruthy();
    expect(screen.getByText("75")).toBeTruthy();
    expect(
      screen.getByText(/puck-drop time updates when the NHL schedule/i),
    ).toBeTruthy();
  });

  it("omits an incomplete upstream game without crashing the section", () => {
    expect(() =>
      render(
        <HomepageGamesSection
          currentDate="2026-04-08"
          gamesHeaderText="Today's"
          onChangeDate={() => {}}
          loading={false}
          error={null}
          lastUpdatedAt="2026-04-08T12:00:00.000Z"
          games={[
            {
              id: 2,
              gameState: "FUT",
              homeTeam: undefined,
              awayTeam: { abbrev: "NYR", record: "43-22-6" },
            },
          ]}
        />,
      ),
    ).not.toThrow();

    expect(screen.queryByRole("link", { name: /nyr logo/i })).toBeNull();
  });

  it("opens the date selector and navigates through the existing day-change callback", () => {
    const onChangeDate = vi.fn();

    render(
      <HomepageGamesSection
        currentDate="2026-07-15"
        games={[]}
        gamesHeaderText="Today's"
        onChangeDate={onChangeDate}
        loading={false}
        error={null}
        lastUpdatedAt="2026-07-15T16:00:00.000Z"
      />,
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: /choose game date, currently july 15, 2026/i,
      }),
    );

    expect(
      screen.getByRole("dialog", { name: /choose game date/i }),
    ).toBeTruthy();
    const selectedDate = screen.getByRole("gridcell", {
      name: "July 15, 2026",
    });
    expect(selectedDate.getAttribute("aria-selected")).toBe("true");

    selectedDate.focus();
    fireEvent.keyDown(selectedDate, { key: "ArrowRight" });
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "July 16, 2026",
    );

    fireEvent.click(
      screen.getByRole("gridcell", { name: "July 20, 2026" }),
    );

    expect(onChangeDate).toHaveBeenCalledWith(5);
    expect(
      screen.queryByRole("dialog", { name: /choose game date/i }),
    ).toBeNull();
  });

  it("portals the calendar and restores date-button focus after dismissal", async () => {
    render(
      <HomepageGamesSection
        currentDate="2026-07-15"
        games={[]}
        gamesHeaderText="Today's"
        onChangeDate={() => {}}
        loading={false}
        error={null}
        lastUpdatedAt="2026-07-15T16:00:00.000Z"
      />,
    );

    const dateButton = screen.getByRole("button", {
      name: /choose game date, currently july 15, 2026/i,
    });
    fireEvent.click(dateButton);
    expect(
      screen.getByRole("dialog", { name: /choose game date/i }).parentElement,
    ).toBe(document.body);
    fireEvent.click(screen.getByRole("button", { name: /next month/i }));

    expect(screen.getByText("August 2026")).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      screen.queryByRole("dialog", { name: /choose game date/i }),
    ).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(dateButton));
  });

  it("closes the portaled calendar on outside click and restores focus", async () => {
    render(
      <HomepageGamesSection
        currentDate="2026-07-15"
        games={[]}
        gamesHeaderText="Today's"
        onChangeDate={() => {}}
        loading={false}
        error={null}
        lastUpdatedAt="2026-07-15T16:00:00.000Z"
      />,
    );

    const dateButton = screen.getByRole("button", {
      name: /choose game date, currently july 15, 2026/i,
    });
    fireEvent.click(dateButton);
    fireEvent.mouseDown(document.body);

    expect(
      screen.queryByRole("dialog", { name: /choose game date/i }),
    ).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(dateButton));
  });

  it("gives the playoff snapshot precedence over a future opening date", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T16:00:00.000Z"));

    render(
      <HomepageGamesSection
        currentDate="2026-07-15"
        games={[]}
        gamesHeaderText="Today's"
        onChangeDate={() => {}}
        loading={false}
        error={null}
        lastUpdatedAt="2026-07-15T16:00:00.000Z"
        playoffsActive
        playoffSeasonYear={2026}
        openingNightDate="2026-09-29"
        playoffBracket={{
          series: [
            {
              seriesTitle: "Stanley Cup Final",
              seriesAbbrev: "SCF",
              seriesLetter: "O",
              playoffRound: 4,
              topSeedRank: 1,
              topSeedRankAbbrev: "W",
              topSeedWins: 4,
              bottomSeedRank: 1,
              bottomSeedRankAbbrev: "E",
              bottomSeedWins: 2,
              topSeedTeam: {
                id: 25,
                abbrev: "DAL",
                name: { default: "Dallas Stars" },
              },
              bottomSeedTeam: {
                id: 6,
                abbrev: "BOS",
                name: { default: "Boston Bruins" },
              },
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("Postseason 2026")).toBeTruthy();
    expect(screen.getByText("Western Conference")).toBeTruthy();
    expect(screen.getByText("Eastern Conference")).toBeTruthy();
    expect(screen.getByText("Stanley Cup Champions")).toBeTruthy();
    expect(screen.queryByText(/opening night countdown/i)).toBeNull();
    expect(screen.queryByText(/No games scheduled/i)).toBeNull();
  });

  it("shows a compact zero-game state without substituting postseason content", () => {
    render(
      <HomepageGamesSection
        currentDate="2026-10-12"
        games={[]}
        gamesHeaderText="Upcoming"
        onChangeDate={() => {}}
        loading={false}
        error={null}
        lastUpdatedAt="2026-10-12T12:00:00.000Z"
      />,
    );

    expect(screen.getByText(/No games scheduled for 10\/12\/2026/i)).toBeTruthy();
    expect(screen.queryByText(/opening night countdown/i)).toBeNull();
    expect(screen.queryByText(/Western Conference/i)).toBeNull();
    expect(
      screen
        .getByRole("region", { name: /upcoming games/i })
        .hasAttribute("data-opening-night"),
    ).toBe(false);
  });

  it.each([
    [1, "light"],
    [5, "light"],
    [6, "medium"],
    [11, "medium"],
    [12, "heavy"],
    [16, "heavy"],
  ])("uses %i games for the %s desktop and mobile slate modes", (gameCount, mode) => {
    const { container } = render(
      <HomepageGamesSection
        currentDate="2026-10-10"
        games={makeGames(gameCount)}
        gamesHeaderText="Today's"
        onChangeDate={() => {}}
        loading={false}
        error={null}
        lastUpdatedAt="2026-10-10T12:00:00.000Z"
      />,
    );

    const slates = [
      container.querySelector("[data-desktop-slate='true']"),
      container.querySelector("[data-mobile-slate='true']"),
    ];

    slates.forEach((slate) => {
      expect(slate?.getAttribute("data-slate-mode")).toBe(mode);
      const slateQueries = within(slate as HTMLElement);
      expect(
        slateQueries
          .getByRole("link", { name: `View all ${gameCount} ${gameCount === 1 ? "game" : "games"}` })
          .getAttribute("href"),
      ).toBe("/game-grid/7-Day-Forecast?startDate=2026-10-05&endDate=2026-10-11");
      const adaptiveGameLinks = Array.from(
        slate?.querySelectorAll('a[href^="/game/"]') ?? [],
      );
      expect(adaptiveGameLinks).toHaveLength(gameCount);
      expect(
        new Set(adaptiveGameLinks.map((link) => link.getAttribute("href"))).size,
      ).toBe(gameCount);
    });
  });

  it.each([
    ["2026-12-13", "2026-12-07", "2026-12-13"],
    ["2026-12-14", "2026-12-14", "2026-12-20"],
    ["2027-01-01", "2026-12-28", "2027-01-03"],
  ])("links both View all actions to the week containing %s", (date, start, end) => {
    renderGames(makeGames(5), date);
    const links = screen.getAllByRole("link", { name: "View all 5 games" });
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.getAttribute("href")).toBe(
        `/game-grid/7-Day-Forecast?startDate=${start}&endDate=${end}`,
      );
    }
  });

  it("preserves loading, error, and stale slate semantics", () => {
    const { rerender } = render(
      <HomepageGamesSection
        currentDate="2026-10-10"
        games={[]}
        gamesHeaderText="Today's"
        onChangeDate={() => {}}
        loading
        error={null}
        lastUpdatedAt={null}
      />,
    );

    expect(screen.getByText("Refreshing the slate...")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /view all/i })).toBeNull();

    rerender(
      <HomepageGamesSection
        currentDate="2026-10-10"
        games={[]}
        gamesHeaderText="Today's"
        onChangeDate={() => {}}
        loading={false}
        error="The schedule feed is unavailable."
        lastUpdatedAt={null}
      />,
    );

    expect(screen.getByText("The schedule feed is unavailable.")).toBeTruthy();
    expect(screen.queryByText(/No games scheduled/i)).toBeNull();

    rerender(
      <HomepageGamesSection
        currentDate="2026-10-10"
        games={makeGames(6)}
        gamesHeaderText="Today's"
        onChangeDate={() => {}}
        loading={false}
        error={null}
        lastUpdatedAt="2025-01-01T00:00:00.000Z"
      />,
    );

    expect(
      screen.getByText(
        "Slate data may be stale. Refresh before making lineup decisions.",
      ),
    ).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "View all 6 games" })).toHaveLength(2);
  });

  describe("the desktop Slate keeps its place", () => {
    const panel = () => document.querySelector<HTMLElement>('[class*="gamesContainer"]')!;
    const held = () => panel().style.getPropertyValue("--slate-held-height");
    const counts = () => [...document.querySelectorAll('[aria-label="Slate summary"] strong')].map((node) => node.textContent);
    const weekLink = () => screen.queryByRole("link", { name: "See the week of Dec 14" });
    const slate = (props: Record<string, unknown> = {}) => (
      <HomepageGamesSection currentDate="2026-12-14" games={makeGames(3)} gamesHeaderText="Today's" onChangeDate={() => {}}
        loading={false} error={null} lastUpdatedAt={new Date().toISOString()} {...props} />
    );
    const next = { currentDate: "2026-12-15", games: [], gamesHeaderText: "Tomorrow's" };
    let height = 240;
    beforeEach(() => {
      height = 240;
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
        return /gamesContainer/.test(this.className) ? height : 0;
      });
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it("leads with the date, then its controls, the count, the games and View all", () => {
      const { container } = render(slate());
      const strip = container.querySelector('section[aria-labelledby="games-strip-heading"]')!;
      const order = ['[aria-label="Previous day"]', '[aria-haspopup="dialog"]', '[aria-label="Next day"]', '[aria-label="Slate summary"]',
        '[data-desktop-slate] a[href^="/game/"]', '[data-desktop-slate] a[href^="/game-grid/"]'].map((selector) => strip.querySelector(selector)!);
      for (let index = 1; index < order.length; index++) {
        expect(order[index - 1].compareDocumentPosition(order[index]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
    });

    it("keeps room in the stylesheet for the longest titles the games hook can give", () => {
      const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");
      const titles = [...read("components/HomePage/useHomepageGames.ts").matchAll(/[?:] "([A-Z][a-z]+(?:'s)?)"/g)].map((match) => match[1]);
      expect(titles).toEqual(["Today's", "Yesterday's", "Tomorrow's", "Past", "Upcoming"]);
      const styles = read("styles/Home.module.scss");
      for (const title of ["Yesterday's", "Tomorrow's"]) expect(styles).toContain(`content: "${title} Games";`);
    });

    it("settles once a day turns out to be empty, and the next press starts from that height", () => {
      const { rerender } = render(slate());
      fireEvent.click(screen.getByRole("button", { name: "Next day" }));
      rerender(slate({ ...next, loading: true }));
      expect(held()).toBe("240px");
      rerender(slate(next));
      expect(held()).toBe("");
      expect(weekLink()).toBeTruthy();
      height = 90;
      fireEvent.click(screen.getByRole("button", { name: "Next day" }));
      rerender(slate({ ...next, currentDate: "2026-12-16", loading: true }));
      expect(held()).toBe("90px");
      rerender(slate({ currentDate: "2026-12-16" }));
      expect(held()).toBe("");
    });

    it.each([
      ["loading", { loading: true }, "Refreshing the slate...", ["—", "—"]],
      ["failed", { error: "The schedule feed is unavailable." }, "The schedule feed is unavailable.", ["—", "—"]],
    ])("holds the height it had when the next day is %s", (_name, state, message, tiles) => {
      const { rerender, container } = render(slate());
      expect(held()).toBe("");
      fireEvent.click(screen.getByRole("button", { name: "Next day" }));
      height = 40;
      rerender(slate({ ...next, ...state }));
      expect(held()).toBe("240px");
      expect(screen.getAllByText(message)).toHaveLength(1);
      expect(container.querySelector('a[href^="/game/"]')).toBeNull();
      expect(weekLink()!.getAttribute("href")).toBe("/game-grid/7-Day-Forecast?startDate=2026-12-14&endDate=2026-12-20");
      expect(counts()).toEqual(tiles);
      // A second press before the games arrive keeps the games' height, not the message's.
      fireEvent.click(screen.getByRole("button", { name: "Next day" }));
      rerender(slate({ ...next, currentDate: "2026-12-16", loading: true }));
      expect(held()).toBe("240px");
      rerender(slate({ currentDate: "2026-12-16" }));
      expect(held()).toBe("");
      expect(weekLink()).toBeNull();
      expect(counts()).toEqual(["3", "0"]);
    });

    it("also holds it when the day is picked in the calendar", () => {
      const { rerender } = render(slate());
      fireEvent.click(screen.getByRole("button", { name: /Choose game date/ }));
      fireEvent.click(screen.getByRole("gridcell", { name: "December 18, 2026" }));
      rerender(slate({ ...next, currentDate: "2026-12-18", loading: true }));
      expect(held()).toBe("240px");
      expect(weekLink()!.getAttribute("href")).toBe("/game-grid/7-Day-Forecast?startDate=2026-12-14&endDate=2026-12-20");
    });

    it("holds nothing on a page that never had games, and says when a count is not known", () => {
      const { rerender } = render(slate({ games: [], loading: true }));
      expect(held()).toBe("");
      expect(screen.getByLabelText("Slate summary").textContent).toContain("Not known yet");
      rerender(slate({ games: [] }));
      expect(held()).toBe("");
      expect(counts()).toEqual(["0", "0"]);
      expect(screen.getByLabelText("Slate summary").textContent).not.toContain("Not known yet");
    });

    it("adds nothing to the opening-night page", () => {
      render(slate({ games: [], openingNightDate: "2999-10-06" }));
      expect(screen.getByText(/opening night/i)).toBeTruthy();
      expect(weekLink()).toBeNull();
      expect(held()).toBe("");
    });

    it("keeps the games through a failed refresh of the same day, and the general Game Grid link undated", () => {
      const { container } = render(slate({ notUpdated: true }));
      expect(container.querySelectorAll('[data-desktop-slate] a[href^="/game/"]')).toHaveLength(3);
      expect(counts()[0]).toBe("3");
      const tools = within(screen.getByRole("navigation", { name: "Homepage tools" })).getAllByRole("link").map((link) => link.getAttribute("href"));
      expect(tools.some((href) => href?.startsWith("/game-grid"))).toBe(true);
      expect(tools.join()).not.toContain("Date=");
    });
  });

  it("groups medium and heavy slates with live games first", () => {
    const { container } = render(
      <HomepageGamesSection
        currentDate="2026-10-10"
        games={makeGames(6, ["FUT", "FINAL", "LIVE", "FUT", "FUT", "FUT"])}
        gamesHeaderText="Today's"
        onChangeDate={() => {}}
        loading={false}
        error={null}
        lastUpdatedAt="2026-10-10T12:00:00.000Z"
      />,
    );

    const desktopSlate = container.querySelector("[data-desktop-slate='true']");
    const groupOrder = Array.from(
      desktopSlate?.querySelectorAll("[data-game-group]") ?? [],
    ).map((group) => group.getAttribute("data-game-group"));

    expect(groupOrder).toEqual(["live", "scheduled", "final"]);
    expect(
      desktopSlate
        ?.querySelector("a[data-game-state]")
        ?.getAttribute("data-game-state"),
    ).toBe("live");
  });

  it("uses prominent live cards and shared scheduled and final tables for Medium", () => {
    const { container } = renderGames(
      makeMixedGames([
        "LIVE",
        "LIVE",
        "FUT",
        "FUT",
        "FUT",
        "FUT",
        "FUT",
        "FINAL",
        "FINAL",
      ]),
    );
    const desktopSlate = container.querySelector(
      "[data-desktop-slate='true']",
    ) as HTMLElement;
    const desktopQueries = within(desktopSlate);

    expect(desktopSlate.getAttribute("data-slate-mode")).toBe("medium");
    expect(
      desktopSlate.querySelectorAll("[data-card-variant='medium-live']"),
    ).toHaveLength(2);
    expect(
      desktopSlate.querySelectorAll("[data-table-surface='scheduled']"),
    ).toHaveLength(1);
    expect(
      desktopSlate.querySelectorAll("[data-table-surface='final']"),
    ).toHaveLength(1);
    expect(
      desktopSlate.querySelector(
        "[data-table-columns='medium-scheduled']",
      )?.textContent,
    ).toContain("TimeMatchupModelProjNetwork");
    expect(
      desktopSlate.querySelector("[data-table-columns='medium-final']")
        ?.textContent,
    ).toContain("FinalMatchupxGFSOGNetwork");
    expect(
      desktopSlate.querySelectorAll("a[data-game-state='scheduled']"),
    ).toHaveLength(5);
    expect(
      desktopSlate.querySelectorAll(
        "a[data-game-state='scheduled'] [data-team-score]",
      ),
    ).toHaveLength(0);
    expect(
      desktopSlate.querySelector("[data-table-group='scheduled']")
        ?.textContent,
    ).toContain("BOS +5.0pp");
    expect(
      desktopSlate.querySelector("[data-table-group='scheduled']")
        ?.textContent,
    ).toContain("2.31–2.79");
    expect(
      desktopSlate.querySelector("[data-table-group='final']")?.textContent,
    ).toContain("1.82–2.35");
    expect(
      desktopSlate.querySelector("[data-table-group='final']")?.textContent,
    ).toContain("20–24");
    expect(desktopQueries.getAllByRole("link")).toHaveLength(10);
  });

  it("uses stacked live scoreboards and analytics-free two-column routine tables for Heavy", () => {
    const { container } = renderGames(
      makeMixedGames([
        "LIVE",
        "LIVE",
        "LIVE",
        "LIVE",
        "FUT",
        "FUT",
        "FUT",
        "FUT",
        "FUT",
        "FUT",
        "FUT",
        "FUT",
        "FINAL",
        "FINAL",
        "FINAL",
        "FINAL",
      ]),
    );
    const desktopSlate = container.querySelector(
      "[data-desktop-slate='true']",
    ) as HTMLElement;

    expect(desktopSlate.getAttribute("data-slate-mode")).toBe("heavy");
    expect(
      desktopSlate.querySelectorAll("[data-card-variant='heavy-live']"),
    ).toHaveLength(4);
    expect(
      desktopSlate.querySelectorAll("[data-scoreboard-team-row]"),
    ).toHaveLength(8);
    expect(
      desktopSlate.querySelectorAll("[data-table-surface='scheduled']"),
    ).toHaveLength(2);
    expect(
      desktopSlate.querySelectorAll("[data-table-surface='final']"),
    ).toHaveLength(2);
    expect(desktopSlate.querySelectorAll("[data-table-metric]")).toHaveLength(
      0,
    );
    expect(
      desktopSlate.querySelectorAll("a[data-game-state='scheduled']"),
    ).toHaveLength(8);
    expect(
      desktopSlate.querySelectorAll("a[data-game-state='final']"),
    ).toHaveLength(4);
    const gameLinks = Array.from(
      desktopSlate.querySelectorAll('a[href^="/game/"]'),
    );
    expect(gameLinks).toHaveLength(16);
    expect(
      new Set(gameLinks.map((link) => link.getAttribute("href"))).size,
    ).toBe(16);
  });

  it.each([
    [6, "medium", 1],
    [12, "heavy", 2],
  ])(
    "omits an empty live group in a %i-game %s slate",
    (gameCount, mode, tableCount) => {
      const { container } = renderGames(
        makeMixedGames(Array.from({ length: gameCount }, () => "FUT")),
      );
      const desktopSlate = container.querySelector(
        "[data-desktop-slate='true']",
      ) as HTMLElement;

      expect(desktopSlate.getAttribute("data-slate-mode")).toBe(mode);
      expect(
        desktopSlate.querySelector("[data-game-group='live']"),
      ).toBeNull();
      expect(
        desktopSlate.querySelectorAll("[data-table-surface='scheduled']"),
      ).toHaveLength(tableCount);
    },
  );

  it("closes Light card gaps cleanly when optional analytics are unavailable", () => {
    const { container } = renderGames(makeGames(1));
    const desktopCard = container.querySelector(
      "[data-desktop-slate='true'] [data-card-variant='light']",
    ) as HTMLElement;

    expect(desktopCard.querySelector("[data-light-analytics]")).toBeNull();
    expect(desktopCard.querySelectorAll("[data-team-score]")).toHaveLength(0);
    expect(desktopCard.textContent).toContain("Records");
    expect(desktopCard.textContent).not.toMatch(/\bN\/A\b/i);
  });

  it("shows team-associated pregame probabilities, Edge, projection, and starters", () => {
    const { container } = renderGames([
      {
        ...makeGames(1)[0],
        analytics: {
          gameId: 1,
          awayWinProbability: 0.39,
          homeWinProbability: 0.61,
          edgeTeamAbbreviation: "BOS",
          edgePercentagePoints: 6,
          awayProjectedGoals: 2.41,
          homeProjectedGoals: 3.08,
          awayStarter: { name: "Igor Shesterkin", confirmed: false },
          homeStarter: { name: "Jeremy Swayman", confirmed: true },
        },
      },
    ]);
    const mobileSlate = container.querySelector(
      "[data-mobile-slate='true']",
    ) as HTMLElement;
    const mobileQueries = within(mobileSlate);

    const awayProbability = screen.getByTitle(
      "NYR pregame win probability",
    );
    const homeProbability = screen.getByTitle(
      "BOS pregame win probability",
    );
    expect(awayProbability.textContent).toBe("39%");
    expect(awayProbability.getAttribute("data-probability-tone")).toBe(
      "underdog",
    );
    expect(awayProbability.className).toMatch(/probabilityUnderdog/i);
    expect(homeProbability.textContent).toBe("61%");
    expect(homeProbability.getAttribute("data-probability-tone")).toBe(
      "favored",
    );
    expect(homeProbability.className).toMatch(/probabilityFavored/i);
    expect(
      container.querySelector("[data-game-state]")?.textContent,
    ).toContain("BOS +6.0pp");
    expect(mobileQueries.getByText("2.41–3.08")).toBeTruthy();
    expect(mobileQueries.getByText(/Igor Shesterkin \(NYR\)/i)).toBeTruthy();
    expect(mobileQueries.getByText(/✓ Jeremy Swayman \(BOS\)/i)).toBeTruthy();
    expect(screen.queryByText(/\bN\/A\b/i)).toBeNull();
  });

  it("associates an away favorite correctly and treats exact 50/50 as neutral", () => {
    const { rerender } = renderGames([
      {
        ...makeGames(1)[0],
        analytics: {
          gameId: 1,
          awayWinProbability: 0.58,
          homeWinProbability: 0.42,
        },
      },
    ]);

    expect(
      screen
        .getByTitle("NYR pregame win probability")
        .getAttribute("data-probability-tone"),
    ).toBe("favored");
    expect(
      screen
        .getByTitle("BOS pregame win probability")
        .getAttribute("data-probability-tone"),
    ).toBe("underdog");

    rerender(
      <HomepageGamesSection
        currentDate="2026-10-10"
        games={[
          {
            ...makeGames(1)[0],
            analytics: {
              gameId: 1,
              awayWinProbability: 0.5,
              homeWinProbability: 0.5,
            },
          },
        ]}
        gamesHeaderText="Today's"
        onChangeDate={() => {}}
        loading={false}
        error={null}
        lastUpdatedAt="2026-10-10T12:00:00.000Z"
      />,
    );

    expect(
      screen
        .getByTitle("NYR pregame win probability")
        .getAttribute("data-probability-tone"),
    ).toBe("even");
    expect(
      screen.getByTitle("NYR pregame win probability").className,
    ).toMatch(/probabilityEven/i);
    expect(
      screen
        .getByTitle("BOS pregame win probability")
        .getAttribute("data-probability-tone"),
    ).toBe("even");
  });

  it.each([
    [6, "medium"],
    [12, "heavy"],
  ])(
    "keeps both probabilities attached to the matchup in %s-game %s mode",
    (gameCount, mode) => {
      const games = makeGames(gameCount);
      games[0] = {
        ...games[0],
        analytics: {
          gameId: games[0].id,
          awayWinProbability: 0.42,
          homeWinProbability: 0.58,
          awayProjectedGoals: 2.31,
          homeProjectedGoals: 1.79,
        },
      } as any;
      const { container } = renderGames(games);
      const probabilityRow = container.querySelector(
        `[data-mobile-slate="true"][data-slate-mode="${mode}"] [data-has-probabilities="true"]`,
      );

      expect(probabilityRow).toBeTruthy();
      expect(
        probabilityRow?.querySelector(
          '[title="NYR pregame win probability"]',
        )?.textContent,
      ).toBe("42%");
      expect(
        probabilityRow?.querySelector(
          '[title="BOS pregame win probability"]',
        )?.textContent,
      ).toBe("58%");
      expect(probabilityRow?.textContent).toContain("2.31–1.79");
    },
  );

  it("omits stale pregame probabilities and projected scores", () => {
    const { container } = renderGames([
      {
        ...makeGames(1)[0],
        analytics: {
          gameId: 1,
          awayWinProbability: 0.39,
          homeWinProbability: 0.61,
          predictionFreshness: "stale",
          awayProjectedGoals: 2.41,
          homeProjectedGoals: 3.08,
          projectedGoalsFreshness: "stale",
        },
      },
    ]);

    expect(
      screen.queryByTitle("NYR pregame win probability"),
    ).toBeNull();
    expect(
      container.querySelector("[data-game-state]")?.textContent,
    ).not.toContain("2.41–3.08");
  });

  it("shows live actual xG and SOG instead of the pregame projection", () => {
    const { container } = renderGames([
      {
        ...makeGames(1, ["LIVE"])[0],
        analytics: {
          gameId: 1,
          awayWinProbability: 0.39,
          homeWinProbability: 0.61,
          edgeTeamAbbreviation: "BOS",
          edgePercentagePoints: 6,
          awayProjectedGoals: 2.41,
          homeProjectedGoals: 3.08,
          awayXg: 1.82,
          homeXg: 2.35,
          awayShotsOnGoal: 20,
          homeShotsOnGoal: 24,
          xgUpdatedAt: new Date().toISOString(),
          shotsUpdatedAt: new Date().toISOString(),
        },
      },
    ]);
    const mobileQueries = within(
      container.querySelector("[data-mobile-slate='true']") as HTMLElement,
    );

    expect(mobileQueries.getByText("1.82–2.35")).toBeTruthy();
    expect(mobileQueries.getByText("20–24")).toBeTruthy();
    expect(mobileQueries.queryByText("2.41–3.08")).toBeNull();
    expect(
      screen.queryByTitle("NYR pregame win probability"),
    ).toBeNull();
  });

  it.each([["light", 0], ["medium", 5], ["heavy", 11]])(
    "keeps the last scores after a failed refresh, under the time they are from (%s)", (_mode, extra) => {
    vi.useFakeTimers({ now: new Date("2026-10-10T21:30:00Z"), toFake: ["Date"] });
    const [live, started, ahead, final] = makeMixedGames(["LIVE", "FUT", "FUT", "FINAL"]);
    const games = [
      { ...live, startTimeUTC: "2026-10-10T20:00:00Z", clock: { timeRemaining: "07:42", inIntermission: false },
        periodDescriptor: { number: 2, periodType: "REG" }, homeTeam: { abbrev: "BOS", score: 83 }, awayTeam: { abbrev: "NYR", score: 81 } },
      // Still "scheduled" in the last good list, but its start time has passed.
      { ...started, startTimeUTC: "2026-10-10T21:00:00Z", homeTeam: { abbrev: "MTL" }, awayTeam: { abbrev: "TOR" } },
      { ...ahead, startTimeUTC: "2026-10-10T23:00:00Z", homeTeam: { abbrev: "SEA" }, awayTeam: { abbrev: "VAN" } },
      { ...final, analytics: undefined, homeTeam: { abbrev: "CHI", score: 74 }, awayTeam: { abbrev: "STL", score: 72 } },
      ...makeGames(extra).map((game) => ({ ...game, id: game.id + 100, startTimeUTC: "2026-10-10T23:30:00Z",
        homeTeam: { abbrev: "DAL" }, awayTeam: { abbrev: "COL" } })),
    ];
    const onRetry = vi.fn();
    const props = { currentDate: "2026-10-10", games, gamesHeaderText: "Today's", onChangeDate: () => {},
      loading: false, error: null, lastUpdatedAt: "2026-10-10T20:40:00.000Z" };
    const { container, rerender } = render(<HomepageGamesSection {...props} notUpdated onRetry={onRetry} />);
    const text = container.textContent!;
    expect(screen.getByRole("status").textContent).toMatch(/Not updated since \d+:40 [AP]M/);
    // The last known values stay, whatever their age, under their own time.
    for (const kept of ["83", "81", "07:42", "74", ...(extra ? ["Live now"] : [])]) expect.soft(text, kept).toContain(kept);
    const rows = (abbrevs: string) => screen.getAllByRole("link", { name: new RegExp(abbrevs) });
    for (const row of rows("NYR at BOS")) {
      expect(row.textContent).toMatch(/As of \d+:40 [AP]M/);
      expect(row.getAttribute("aria-label")).toMatch(/score not updated since \d+:40 [AP]M/);
    }
    // A game that should have started but was never seen live gets no score and no pregame odds.
    for (const row of rows("TOR at MTL")) {
      expect(row.getAttribute("aria-label")).toMatch(/Not updated$/);
      expect(row.textContent).toContain("Not updated");
      expect(row.textContent).not.toMatch(/%|As of/);
      expect(row.querySelector("[data-team-score]")).toBeNull();
    }
    for (const row of rows("VAN at SEA")) expect(row.getAttribute("aria-label")).toContain("Scheduled, pregame win probability");
    fireEvent.click(screen.getByRole("button", { name: "Try updating games again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(<HomepageGamesSection {...props} />);
    expect(screen.queryByText(/Not updated/)).toBeNull();
    expect(screen.queryByText(/As of/)).toBeNull();
    expect(container.textContent).toContain("83");
    expect(container.textContent).toContain("07:42");
  });

  it.each([3, 8, 13])("updates a card in place as its game starts and ends, in a %i-game slate", (count) => {
    const base = makeGames(count);
    const places = Object.fromEntries(base.map((game, index) => [game.id, index === 0 ? "live" : index === count - 1 ? "final" : "scheduled"]));
    const states = (first: string, second: string) => base.map((game, index) => ({
      ...game,
      gameState: index === 0 ? first : index === 1 ? second : index === count - 1 ? "OFF" : "FUT",
      ...(index < 2 ? { clock: { timeRemaining: "07:42", inIntermission: false }, periodDescriptor: { number: 2, periodType: "REG" } } : {}),
      ...(index === 1 ? { homeTeam: { abbrev: "MTL", score: 83 }, awayTeam: { abbrev: "TOR", score: 81 } } : {}),
    }));
    const props = { currentDate: "2026-10-10", gamesHeaderText: "Today's", onChangeDate: () => {}, loading: false, error: null, lastUpdatedAt: null, places } as any;
    const { container, rerender } = render(<HomepageGamesSection {...props} games={states("LIVE", "FUT")} />);
    const order = () => [...container.querySelectorAll('[data-desktop-slate] a[aria-label], [data-mobile-slate] a[aria-label]')]
      .map((card) => `${card.closest("[data-game-group]")?.getAttribute("data-game-group")} ${card.getAttribute("href")}`);
    const layout = () => [...container.querySelectorAll("[data-slate-place]")].map((card) => ["data-slate-place", "data-has-probabilities"].map((name) => card.getAttribute(name)).join());
    const before = [order(), layout()];
    const second = () => screen.getAllByRole("link", { name: /TOR at MTL/ });

    rerender(<HomepageGamesSection {...props} games={states("LIVE", "LIVE")} />);
    expect([order(), layout()]).toEqual(before);
    for (const card of second()) for (const shown of ["81", "83", "2nd", "07:42"]) expect.soft(card.textContent).toContain(shown);

    rerender(<HomepageGamesSection {...props} games={states("FINAL", "FINAL")} />);
    expect([order(), layout()]).toEqual(before);
    for (const card of [...second(), ...screen.getAllByRole("link", { name: /^NYR at BOS, Final$/ }).slice(0, 2)]) {
      expect(card.textContent).toContain("Final");
      expect(card.textContent).not.toContain("07:42");
    }
    if (count > 5) expect(container.textContent).toMatch(/Just finished/);
  });

  it("does not call fresh data stale when the viewer's clock is slow", () => {
    const { container } = render(<HomepageGamesSection currentDate="2026-10-10" games={makeGames(3, ["LIVE"])} gamesHeaderText="Today's"
      onChangeDate={() => {}} loading={false} error={null} lastUpdatedAt={new Date(Date.now() + 5 * 60_000).toISOString()} />);
    expect(container.textContent).not.toContain("may be stale");
  });

  it("keeps the pregame notice when the last scheduled game starts", () => {
    const game = { ...makeGames(1)[0], analytics: undefined };
    const props = { currentDate: "2026-10-10", gamesHeaderText: "Today's", onChangeDate: () => {}, loading: false, error: null, lastUpdatedAt: null, places: { 1: "scheduled" } } as any;
    const { container, rerender } = render(<HomepageGamesSection {...props} games={[game]} />);
    const notices = () => container.querySelectorAll("[data-prediction-notice]").length;
    const before = notices();
    expect(before).toBeGreaterThan(0);
    rerender(<HomepageGamesSection {...props} games={[{ ...game, gameState: "LIVE", periodDescriptor: { number: 1 } }]} />);
    expect(notices()).toBe(before);
  });

  it.each([3, 8, 13])("keeps a live card the refresh left out, with its last values marked, in a %i-game slate", (count) => {
    const since = "2026-10-10T20:40:00.000Z";
    const live = (game: any, over: object) => ({ ...game, gameState: "LIVE", clock: { timeRemaining: "07:42", inIntermission: false }, periodDescriptor: { number: 2, periodType: "REG" }, ...over });
    const games = makeGames(count).map((game, index) => index === 0
      ? live(game, { scoreNotUpdatedSince: since, awayTeam: { abbrev: "TOR", score: 81 }, homeTeam: { abbrev: "MTL", score: 83 } })
      : index === 1 ? live(game, {}) : game);
    const props = { currentDate: "2026-10-10", games, gamesHeaderText: "Today's", onChangeDate: () => {}, loading: false, error: null, lastUpdatedAt: since };
    const { container, rerender } = render(<HomepageGamesSection {...props} />);
    const check = () => {
      const cards = screen.getAllByRole("link", { name: /TOR at MTL/ });
      expect(cards).toHaveLength(2);
      for (const card of cards) {
        expect(card.getAttribute("aria-label")).toMatch(/^TOR at MTL, score not updated since \d+:40 [AP]M/);
        expect(card.getAttribute("data-score-not-updated")).toBe("true");
        expect(card.getAttribute("data-game-state")).toBe("live");
        expect(card.textContent).toMatch(/As of \d+:40 [AP]M/);
        for (const kept of ["81", "83", "2nd", "07:42"]) expect.soft(card.textContent).toContain(kept);
        expect(card.textContent).not.toMatch(/Final|Live/);
      }
    };
    check();
    expect(screen.queryByRole("status")).toBeNull();
    // Desktop card, phone card and the tablet card.
    expect(container.querySelectorAll('[data-score-not-updated="true"]')).toHaveLength(3);
    const tablet = container.querySelector('div[data-score-not-updated="true"]')!;
    expect(tablet.textContent).toMatch(/As of \d+:40 [AP]M/);
    for (const kept of ["2nd Period", "07:42", "81–83"]) expect(tablet.textContent).toContain(kept);

    // Every live game missing: the slate notice shows and the marked card still keeps its values.
    rerender(<HomepageGamesSection {...props} games={[games[0], ...games.slice(2)]} notUpdated onRetry={() => {}} />);
    check();
    expect(screen.getByRole("status").textContent).toContain("Not updated since");
  });

  it("does not show a started game as scheduled when the refresh left it out", () => {
    const games = [{ ...makeGames(1)[0], startTimeUTC: "2020-01-01T00:00:00Z", scoreNotUpdatedSince: "2026-10-10T20:40:00.000Z", analytics: { gameId: 1, awayWinProbability: 0.4, homeWinProbability: 0.6 } }];
    const { container } = renderGames(games);
    for (const card of screen.getAllByRole("link", { name: /NYR at BOS/ })) expect(card.getAttribute("aria-label")).toMatch(/Not updated$/);
    expect(container.textContent).not.toContain("60%");
  });

  it("omits stale live aggregates", () => {
    const { container } = renderGames([
      {
        ...makeGames(1, ["LIVE"])[0],
        analytics: {
          gameId: 1,
          awayXg: 1.82,
          homeXg: 2.35,
          awayShotsOnGoal: 20,
          homeShotsOnGoal: 24,
          xgUpdatedAt: "2020-01-01T00:00:00.000Z",
          shotsUpdatedAt: "2020-01-01T00:00:00.000Z",
        },
      },
    ]);

    const gameRow = container.querySelector("[data-game-state]");
    expect(gameRow?.textContent).not.toContain("1.82–2.35");
    expect(gameRow?.textContent).not.toContain("20–24");
  });

  it("omits unavailable analytics and removes starter context after a final", () => {
    const { container, rerender } = renderGames(makeGames(1));
    const gameRow = container.querySelector("[data-game-state]");

    expect(gameRow?.textContent).not.toMatch(/\bEdge\b/i);
    expect(gameRow?.textContent).not.toMatch(/\bProj\b/i);
    expect(gameRow?.textContent).not.toMatch(/\bSOG\b/i);
    expect(gameRow?.textContent).not.toMatch(/\bStarters\b/i);
    expect(
      screen.queryByTitle("NYR pregame win probability"),
    ).toBeNull();

    rerender(
      <HomepageGamesSection
        currentDate="2026-10-10"
        games={[
          {
            ...makeGames(1, ["FINAL"])[0],
            analytics: {
              gameId: 1,
              awayXg: 1.82,
              homeXg: 2.35,
              awayShotsOnGoal: 20,
              homeShotsOnGoal: 24,
              awayWinProbability: 0.39,
              homeWinProbability: 0.61,
              awayStarter: { name: "Away Starter", confirmed: true },
              homeStarter: { name: "Home Starter", confirmed: true },
            },
          },
        ]}
        gamesHeaderText="Today's"
        onChangeDate={() => {}}
        loading={false}
        error={null}
        lastUpdatedAt="2026-10-10T12:00:00.000Z"
      />,
    );

    const desktopQueries = within(
      container.querySelector("[data-desktop-slate='true']") as HTMLElement,
    );
    expect(desktopQueries.getByText("1.82–2.35")).toBeTruthy();
    expect(desktopQueries.getByText("20–24")).toBeTruthy();
    expect(screen.queryByText(/Away Starter/i)).toBeNull();
  });

  // W3-2 D2 / decisions 42 and 43, on rendered output.
  const scheduledWith = (analytics: Record<string, unknown> | undefined) => ({
    ...makeGames(1)[0],
    ...(analytics ? { analytics: { gameId: 1, ...analytics } } : {}),
  });

  it("shows a 0.504/0.496 pair as an even 50/50 on desktop, mobile and in the accessibility label", () => {
    const { container } = renderGames([
      scheduledWith({ awayWinProbability: 0.496, homeWinProbability: 0.504 }),
    ]);
    const away = screen.getByTitle("NYR pregame win probability");
    const home = screen.getByTitle("BOS pregame win probability");
    expect(away.textContent).toBe("50%");
    expect(home.textContent).toBe("50%");
    expect(away.getAttribute("data-probability-tone")).toBe("even");
    expect(home.getAttribute("data-probability-tone")).toBe("even");

    const desktopCard = container.querySelector(
      "[data-desktop-slate='true'] [data-card-variant='light']",
    ) as HTMLElement;
    expect(desktopCard.textContent).toContain("50 / 50");
    expect(desktopCard.textContent).not.toContain("BOS 50%");
    expect(desktopCard.getAttribute("aria-label")).toContain(
      "NYR 50 percent, BOS 50 percent, even",
    );
  });

  it("never prints a displayed pair that sums to 101", () => {
    renderGames([
      scheduledWith({ awayWinProbability: 0.495, homeWinProbability: 0.505 }),
    ]);
    expect(screen.getByTitle("NYR pregame win probability").textContent).toBe(
      "49%",
    );
    expect(screen.getByTitle("BOS pregame win probability").textContent).toBe(
      "51%",
    );
  });

  it("does not render an incoherent probability pair", () => {
    renderGames([
      scheduledWith({ awayWinProbability: 0.5, homeWinProbability: 0.7 }),
    ]);
    expect(screen.queryByTitle("NYR pregame win probability")).toBeNull();
    expect(screen.queryByTitle("BOS pregame win probability")).toBeNull();
  });

  it.each([
    [1, "light"],
    [6, "medium"],
  ])(
    "shows the decision-42 notice on the %s-game %s desktop and mobile slates when no prediction is qualified",
    (count) => {
      const { container } = renderGames(makeGames(count));
      for (const slate of ["[data-desktop-slate='true']", "[data-mobile-slate='true']"]) {
        const notice = container.querySelector(
          `${slate} [data-prediction-notice='true']`,
        );
        expect(notice?.textContent).toBe(
          "Win odds return once the model is validated.",
        );
      }
      const labels = Array.from(
        container.querySelectorAll("a[data-game-state='scheduled']"),
      ).map((link) => link.getAttribute("aria-label"));
      expect(labels.length).toBeGreaterThan(0);
      for (const label of labels) {
        expect(label).toContain("FHFH prediction unavailable");
      }
    },
  );

  it("counts the scheduled games without a prediction and drops the notice when all have one", () => {
    const { container, rerender } = renderGames([
      scheduledWith({ awayWinProbability: 0.42, homeWinProbability: 0.58 }),
      { ...makeGames(2)[1] },
    ]);
    expect(
      container.querySelector(
        "[data-mobile-slate='true'] [data-prediction-notice='true']",
      )?.textContent,
    ).toBe("FHFH predictions unavailable for 1 of 2 scheduled games.");

    rerender(
      <HomepageGamesSection
        currentDate="2026-10-10"
        games={[
          scheduledWith({ awayWinProbability: 0.42, homeWinProbability: 0.58 }),
        ]}
        gamesHeaderText="Today's"
        onChangeDate={() => {}}
        loading={false}
        error={null}
        lastUpdatedAt="2026-10-10T12:00:00.000Z"
      />,
    );
    expect(container.querySelector("[data-prediction-notice='true']")).toBeNull();
  });

  it("labels the edge Model vs market on cards and in the accessibility label", () => {
    const { container } = renderGames([
      scheduledWith({
        awayWinProbability: 0.39,
        homeWinProbability: 0.61,
        edgeTeamAbbreviation: "BOS",
        edgePercentagePoints: 6,
      }),
    ]);
    const desktopCard = container.querySelector(
      "[data-desktop-slate='true'] [data-card-variant='light']",
    ) as HTMLElement;
    const mobileCard = container.querySelector(
      "[data-mobile-slate='true'] a[data-game-state='scheduled']",
    ) as HTMLElement;
    for (const card of [desktopCard, mobileCard]) {
      expect(card.textContent).toContain("Model vs market");
      expect(card.textContent).toContain("BOS +6.0pp");
      expect(card.textContent).not.toMatch(/\bEdge\b/);
      expect(card.getAttribute("aria-label")).toContain(
        "model vs market edge BOS +6.0 percentage points",
      );
    }
  });

  // W3-2 A1 / W3-3 D5 on rendered output: stored rows -> merge -> slate.
  it.each([
    [
      "one missing strength bucket",
      [
        { team_id: 3, shots_es: 20, shots_pp: null, shots_pk: 1, updated_at: "2026-10-10T23:30:00.000Z" },
        { team_id: 6, shots_es: 20, shots_pp: 4, shots_pk: 0, updated_at: "2026-10-10T23:30:00.000Z" },
      ],
    ],
    [
      "one side written before the game",
      [
        { team_id: 3, shots_es: 18, shots_pp: 2, shots_pk: 1, updated_at: "2026-06-17T03:00:00.000Z" },
        { team_id: 6, shots_es: 20, shots_pp: 4, shots_pk: 0, updated_at: "2026-10-10T23:30:00.000Z" },
      ],
    ],
  ])("shows no SOG on a final game with %s", (_label, strengthRows) => {
    const [base] = makeGames(1, ["FINAL"]);
    const game = {
      ...base,
      startTimeUTC: "2026-10-10T20:00:00.000Z",
      awayTeam: { ...base.awayTeam, id: 3 },
      homeTeam: { ...base.homeTeam, id: 6 },
    };
    const analyticsByGameId = new Map();
    mergePersistedGameMetrics({
      games: [game],
      analyticsByGameId,
      xgModel: null,
      xgRows: [],
      strengthRows: strengthRows.map((row) => ({ game_id: 1, ...row })) as any,
    });
    const { container } = renderGames(
      attachHomepageGameAnalytics([game], analyticsByGameId),
    );
    for (const slate of ["[data-desktop-slate='true']", "[data-mobile-slate='true']"]) {
      const card = container.querySelector(`${slate} [data-game-state='final']`);
      expect(card?.textContent).not.toMatch(/\bSOG\b/);
      expect(card?.textContent).not.toContain("21–24");
    }
  });

  it.each([4, 8, 13])("says a postponed or suspended game is one on every card of a %i-game slate", (count) => {
    const games = makeGames(count, ["FUT", "LIVE"]).map((game, index) => index > 1 ? game : {
      ...game, gameScheduleState: ["PPD", "SUSP"][index], periodDescriptor: { number: 2, periodType: "REG" }, clock: { timeRemaining: "08:15", inIntermission: false },
    });
    const { container } = render(
      <HomepageGamesSection currentDate="2026-10-10" games={games} gamesHeaderText="Today's" onChangeDate={vi.fn()} loading={false} error={null} lastUpdatedAt={new Date().toISOString()} />,
    );
    for (const [id, word] of [[1, "Postponed"], [2, "Suspended"]] as const) {
      const cards = [...container.querySelectorAll(`a[href="/game/${id}"]`)];
      expect(cards.length).toBeGreaterThan(2);
      for (const card of cards) {
        expect(card.textContent).toContain(word);
        expect(card.textContent).not.toMatch(/Scheduled|Live/);
      }
    }
    // Busier phone slates show only the time column, so the word is there and the clock is not.
    const time = container.querySelector('a[href="/game/2"][class*="mobileGameLink"] [class*="mobileGameTime"]');
    expect(time?.textContent).toBe(count === 4 ? "2nd 08:15" : "Suspended");
  });

  it("counts neither suspended, postponed nor canceled games as live or still to play", () => {
    const states = [["LIVE", "OK"], ["LIVE", "SUSP"], ["FUT", "PPD"], ["FUT", "CNCL"], ["FUT", "OK"], ["OFF", "OK"]];
    const slate = (rows: string[][]) => makeGames(rows.length, rows.map(([state]) => state)).map((game, index) => ({ ...game, gameScheduleState: rows[index][1] }));
    const section = (rows: string[][]) => <HomepageGamesSection currentDate="2026-10-10" games={slate(rows)} gamesHeaderText="Today's" onChangeDate={vi.fn()} loading={false} error={null} lastUpdatedAt={new Date().toISOString()} />;
    const { container, rerender } = render(section(states));
    expect(container.textContent).toContain("1 of 6 games live now; 1 upcoming.");
    expect(container.querySelector('[data-game-group="live"] a[href="/game/2"]')).toBeNull();
    expect(container.querySelector('[data-game-group="scheduled"] a[href="/game/2"]')?.textContent).toContain("Suspended");
    // With nothing live, a suspended game still counts as started.
    rerender(section(states.slice(1)));
    expect(container.textContent).not.toMatch(/live now/i);
    expect(container.textContent).toContain("2Games started");
  });

  it.each([
    [["PPD", "PPD", "PPD"], "All 3 games are postponed."],
    [["PPD", "PPD"], "Both games are postponed."],
    [["CNCL"], "The only game is canceled."],
    [["PPD", "CNCL", "PPD", "SUSP"], "All 4 games are off: 2 postponed, 1 canceled, 1 suspended."],
  ])("says so in the headline when every game is off: %s", (states, line) => {
    const games = makeGames(states.length).map((game, index) => ({ ...game, gameScheduleState: states[index] }));
    const section = (playoffsActive: boolean) => <HomepageGamesSection currentDate="2026-10-10" games={games} gamesHeaderText="Today's" onChangeDate={vi.fn()} loading={false} error={null} lastUpdatedAt={new Date().toISOString()} playoffsActive={playoffsActive} />;
    const { container, rerender } = render(section(false));
    expect(container.textContent).toContain(line);
    expect(container.textContent).not.toContain("on the board");
    rerender(section(true));
    expect(container.textContent).toContain(line.replace("game", "playoff game"));
  });

  it.each([
    [["OK", "OK", "OK"], /3 games on the board, starting at [^;]+\./],
    [["PPD", "OK", "OK"], /2 games on the board, starting at [^;]+; 1 postponed\./],
    [["OK", "PPD"], /1 game on the board, starting at [^;]+; 1 postponed\./],
    [["PPD", "OK", "CNCL", "PPD", "SUSP"], /1 game on the board, starting at [^;]+; 2 postponed, 1 canceled, 1 suspended\./],
  ])("counts only the games being played as on the board: %s", (states, line) => {
    const games = makeGames(states.length).map((game, index) => ({ ...game, gameScheduleState: states[index] }));
    const section = (playoffsActive: boolean) => <HomepageGamesSection currentDate="2026-10-10" games={games} gamesHeaderText="Today's" onChangeDate={vi.fn()} loading={false} error={null} lastUpdatedAt={new Date().toISOString()} playoffsActive={playoffsActive} />;
    const { container, rerender } = render(section(false));
    const headline = () => container.querySelector('[class*="edgeCopy"] p')!.textContent;
    expect(headline()).toMatch(new RegExp(`^${line.source}$`));
    rerender(section(true));
    expect(headline()).toMatch(new RegExp(`^${line.source.replace("game", "playoff game")}$`));
  });

  it.each([[1, "1Game0Games started", "View all 1 game›", "1 game"], [2, "2Games0Games started", "View all 2 games›", "2 games"]] as const)("uses the singular for one game (%i)", (count, summary, link, spoken) => {
    const section = (state: string) => <HomepageGamesSection currentDate="2026-10-10" games={makeGames(count, [state])} gamesHeaderText="Today's" onChangeDate={vi.fn()} loading={false} error={null} lastUpdatedAt={new Date().toISOString()} />;
    const { container, rerender } = render(section("FUT"));
    const strip = () => container.querySelector('[aria-label="Slate summary"]')!.textContent;
    expect(strip()).toBe(summary);
    expect([...container.querySelectorAll("a")].map((a) => a.textContent).filter((text) => text?.startsWith("View all") && text.includes("game"))).toEqual([link, link]);
    expect(container.querySelector("[data-mobile-slate]")!.getAttribute("aria-label")).toBe(`light slate, ${spoken}`);
    expect(container.querySelector("[data-desktop-slate]")!.getAttribute("aria-label")).toBe(`light desktop slate, ${spoken}`);
    rerender(section("OFF"));
    expect(strip()).toContain("1Game started");
  });

  it("says it is loading a day's games, not that there are none", () => {
    const section = (loading: boolean) => <HomepageGamesSection currentDate="2026-12-24" games={[]} gamesHeaderText="Today's" onChangeDate={vi.fn()} loading={loading} error={null} lastUpdatedAt={null} />;
    const { container, rerender } = render(section(true));
    expect(container.textContent).toContain("Loading games for December 24.");
    expect(container.textContent).not.toContain("No games on December 24.");
    rerender(section(false));
    expect(container.textContent).toContain("No games on December 24.");
  });

  it.each([["phone", 4], ["desktop", 1]] as const)("keeps the %s card's shots line on a %i-game slate while its game is suspended and resumed", (view, count) => {
    const odds = { awayWinProbability: 0.43, homeWinProbability: 0.57, awayProjectedGoals: 2.3, homeProjectedGoals: 2.8 };
    const live = { gameState: "LIVE", periodDescriptor: { number: 2, periodType: "REG" }, clock: { timeRemaining: "08:15" }, analytics: { gameId: 1, ...odds, awayShotsOnGoal: 8, homeShotsOnGoal: 9, shotsUpdatedAt: new Date().toISOString() } };
    const [first, ...others] = makeGames(count).map((game) => ({ ...game, analytics: { gameId: game.id, ...odds } }));
    const section = (over: object) => <HomepageGamesSection currentDate="2026-10-10" games={[{ ...first, ...over }, ...others]} places={Object.fromEntries([first, ...others].map((game) => [game.id, "scheduled" as const]))} gamesHeaderText="Today's" onChangeDate={vi.fn()} loading={false} error={null} lastUpdatedAt={new Date().toISOString()} />;
    const { container, rerender } = render(section({}));
    const line = () => container.querySelector(view === "phone" ? 'a[href="/game/1"][class*="mobileGameLink"] [class*="mobileAnalytics"]' : 'a[href="/game/1"] [data-light-analytics]')?.textContent;
    expect(line()).toBeTruthy();
    for (const gameScheduleState of ["OK", "SUSP", "OK"]) {
      rerender(section({ ...live, gameScheduleState }));
      expect(line()).toMatch(/SOG\s*8–9/);
    }
  });
});
