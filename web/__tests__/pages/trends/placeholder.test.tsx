import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TEAM_TREND_CATEGORIES } from "lib/trends/teamMetricConfig";
import styles from "../../../pages/trends/index.module.scss";

vi.mock("next/router", () => ({
  useRouter: () => ({ push: vi.fn(), query: {} })
}));

vi.mock("next/image", () => ({
  default: ({ alt }: { alt: string }) => <img alt={alt} />
}));

vi.mock("recharts", () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  const Nothing = () => null;
  return {
    ResponsiveContainer: Pass,
    LineChart: Pass,
    Line: Nothing,
    XAxis: Nothing,
    YAxis: Nothing,
    CartesianGrid: Nothing,
    Brush: Nothing,
    Tooltip: Nothing
  };
});

vi.mock("lib/supabase", () => ({ default: {} }));
vi.mock("components/TopMovers/TopMovers", () => ({ default: () => null }));

import TrendsIndexPage from "../../../pages/trends/placeholder";

const series = [
  { gp: 10, percentile: 60 },
  { gp: 15, percentile: 70 }
];
const teamPower = {
  seasonId: 20252026,
  generatedAt: "2026-11-13T09:00:00.000Z",
  categories: Object.fromEntries(
    TEAM_TREND_CATEGORIES.map((category) => [
      category.id,
      { series: { TOR: series }, rankings: [] }
    ])
  )
};
const teamCtpi = {
  teams: [
    {
      team: "TOR",
      offense: 2.1,
      defense: 0.1,
      goaltending: 0,
      specialTeams: 0,
      luck: -1.8,
      ctpi_raw: 0.4,
      ctpi_0_to_100: 64,
      z: {},
      sparkSeries: []
    }
  ]
};
// Opponents' points% of 0.62 / 0.55 would read as a "good" tone on the old
// rating thresholds (>= 0.5).
const teamSos = {
  dateUsed: "2026-11-13",
  teams: [
    {
      team: "TOR",
      past: { winPct: 0.5, pointsPct: 0.62, fixtures: 15, pendingFixtures: 0 },
      future: { winPct: 0.5, pointsPct: 0.55, fixtures: 67 }
    }
  ]
};

const toneClasses = [
  styles.tierElite,
  styles.tierGood,
  styles.tierCaution,
  styles.tierPoor
];

describe("Trends power ladder SOS pills", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const body = url.startsWith("/api/v1/trends/team-power")
          ? teamPower
          : url.startsWith("/api/v1/trends/team-ctpi")
            ? teamCtpi
            : url.startsWith("/api/v1/trends/team-sos")
              ? teamSos
              : null;
        return body
          ? { ok: true, status: 200, json: async () => body }
          : { ok: false, status: 404, statusText: "Not mocked", json: async () => ({}) };
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders SOS values in the neutral pill with no good or bad tone; ratings keep theirs", async () => {
    render(<TrendsIndexPage />);

    const pastSos = await screen.findByText("62.0%");
    const futureSos = screen.getByText("55.0%");
    for (const pill of [pastSos, futureSos]) {
      expect(pill.classList.contains(styles.valuePill)).toBe(true);
      expect(pill.classList.contains(styles.tierNeutral)).toBe(true);
      toneClasses.forEach((tone) => expect(pill.classList.contains(tone)).toBe(false));
    }
    expect(pastSos.getAttribute("title")).toContain("as of Nov 13, 2026");
    expect(screen.getByText(/SOS = opp\. points %, as of Nov 13, 2026/)).toBeTruthy();

    // Other rating pills keep their tones.
    expect(screen.getByText("+2.10").classList.contains(styles.tierElite)).toBe(true);
    expect(screen.getByText("-1.80").classList.contains(styles.tierPoor)).toBe(true);
  });
});

describe("Skater trends with a short window", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("says how many games the window has", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ranking = { percentile: 60, delta: 0, previousRank: null, latestValue: 9 };
    const skaters = {
      windowSize: 5,
      categories: {
        shotsPer60: {
          series: {},
          rankings: [
            { ...ranking, playerId: 1, rank: 1, gp: 3, windowGames: 3 },
            { ...ranking, playerId: 2, rank: 2, gp: 8, windowGames: 5 }
          ]
        }
      },
      playerMetadata: {}
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("skater-power")
          ? { ok: true, status: 200, json: async () => skaters }
          : { ok: false, status: 404, statusText: "Not mocked", json: async () => ({}) }
      )
    );
    render(<TrendsIndexPage />);
    const tab = await screen.findByRole("tab", { name: /skater/i }).catch(() => screen.getByRole("button", { name: /^skaters?$/i }));
    fireEvent.click(tab);
    const short = (await screen.findByText("Player 1")).closest("li")!;
    expect(short.textContent).toContain("3 of 5 GP");
    expect(short.textContent).toContain("Only 3 of 5 games");
    expect(screen.getByText("Player 2").closest("li")!.textContent).not.toContain("of 5");
  });
});

describe("Skater trends that fail to load", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows a plain message and a retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let skaterRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("skater-power") && ++skaterRequests > 1) {
          return { ok: true, status: 200, json: async () => ({ categories: {}, playerMetadata: {} }) };
        }
        return { ok: false, status: 500, statusText: "Internal Server Error", json: async () => ({}) };
      })
    );
    render(<TrendsIndexPage />);
    const tab = await screen.findByRole("tab", { name: /skater/i }).catch(() => screen.getByRole("button", { name: /^skaters?$/i }));
    fireEvent.click(tab);

    const message = "Skater trends didn't load. Please try again.";
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByText(/Skater trend API failed/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(skaterRequests).toBe(2));
    await waitFor(() => expect(screen.queryByText(message)).toBeNull());
  });
});
